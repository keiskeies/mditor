mod commands;
mod error;
mod platform_win;
mod state;

use tauri::{Emitter, Manager, WindowEvent};

/// FR-tab-04 single-instance channel: the window label from tauri.conf.json.
/// A constant next to the plugin wiring so the two cannot drift apart.
const MAIN_WINDOW_LABEL: &str = "main";

/// FR-tab-04: turn a second launch's argv into the files it asked to open.
///
/// Extracted from the plugin closure so the *filter* is unit-testable — that filter
/// is the whole protocol surface (argv[0] is the executable; a relative path, a
/// missing path, or a directory is not an openable file). Canonicalizing here also
/// matters for the sandbox: `AppState::authorize` compares against canonicalized
/// roots, so the paths we queue/authorize must be in the same space.
fn openable_paths(argv: &[String]) -> Vec<std::path::PathBuf> {
    argv.iter()
        .skip(1)
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .filter_map(|p| std::fs::canonicalize(&p).ok())
        .filter(|p| p.is_file())
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = state::AppState::default();

    // FR-tab-04, cold-start half: the process that *owns* the single-instance mutex
    // never runs the plugin callback, so `mditor some.md` from Explorer (file
    // association) or the CLI's first run would open nothing while a *second* launch
    // opened the same file — an asymmetry inside one FR. Seeded here rather than in
    // `setup`, because the webview's IPC is not gated on the event loop: a page that
    // asks for the queue can be answered before `setup` has run (B61-2, caught on the
    // exe checklist). Before `.manage()` there is provably no window and no IPC, so the
    // queue is non-empty for the page's startup drain by construction. Same filter,
    // same queue, no emit and no focus (nothing to focus yet).
    let cold_argv: Vec<String> = std::env::args().collect();
    for p in openable_paths(&cold_argv) {
        app_state.add_root(p.clone());
        app_state.queue_open(p);
    }

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(app_state);

    // FR-tab-04 单实例：a second launch must not open a second window. The plugin hands
    // us the *new* process's argv, and `mditor some.md` is the supported way to open
    // a file from Explorer / CLI on desktop, so argv *is* the file-open protocol: the
    // surviving instance focuses its window, and opens every argument that is an
    // absolute existing file. Best-effort by design (§13 FR-tab-04 verdict 「桌面手动
    // 清单」): an argument that is relative, missing, or a directory is simply not
    // opened — a launch that carries nothing openable must still focus, never lecture
    // the user. Registered unconditionally rather than behind `#[cfg(desktop)]` for two
    // reasons: an attributed *expression statement* is still unstable Rust
    // (`stmt_expr_attributes`, issue #15701), and the plugin itself has mobile
    // support (Android new-intent delivery), so one code path covers every target.
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        commands::deliver_file_open(app, MAIN_WINDOW_LABEL, openable_paths(&argv));
    }));

    builder = builder.setup(|app| {
        // Authorize the app-data dir as a root for read/write of settings & session.
        let data = app.path().app_data_dir()?;
        std::fs::create_dir_all(&data).ok();
        let st = app.state::<state::AppState>();
        let canon = data.canonicalize().unwrap_or_else(|_| data.clone());
        st.roots.lock().unwrap().insert(canon.clone());
        st.set_app_data(canon);
        Ok(())
    });

    // FR-file-08: the native title-bar (✕) must not discard dirty buffers.
    // tauri raises `CloseRequested` for *every* close path (including a
    // programmatic `window.close()`), so the veto lives here: the first request
    // is blocked and forwarded to the page, which owns the unsaved-changes
    // prompt, the session write (FR-file-10) and the final decision. A page
    // that never answers must not trap the user, so a *repeated* request whose
    // claim went stale is honoured (state::close_stalled).
    builder = builder.on_window_event(|window, event| {
        let st = window.state::<state::AppState>();
        let label = window.label();
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                if st.close_is_allowed(label) {
                    // the page already ran its guard; let the close through.
                    st.clear_close(label);
                    return;
                }
                if st.claim_close(label) {
                    api.prevent_close();
                    // fire-and-forget: the page answers through
                    // close_window / cancel_window_close, and keeps the claim
                    // fresh (`touch_close`) while its prompt is up.
                    if window.emit("mditor://close-request", ()).is_err() {
                        // nobody listening (detached webview): never wedge the
                        // window, so forget the claim and let the next ✕ close.
                        st.clear_close(label);
                    }
                } else if st.close_is_pending(label)
                    && state::close_stalled(st.close_pending_age_ms(label).unwrap_or(0))
                {
                    // the renderer stopped refreshing its claim — a window that
                    // can never be closed is worse than the risk, so this one
                    // goes through.
                    st.clear_close(label);
                } else {
                    // a prompt is already up (double-click on ✕, Alt+F4 twice):
                    // swallow the duplicate instead of closing unguarded.
                    api.prevent_close();
                }
            }
            WindowEvent::Destroyed => st.clear_close(label),
            _ => {}
        }
    });

    builder = builder.invoke_handler(tauri::generate_handler![
        commands::app_info,
        commands::close_window,
        commands::cancel_window_close,
        commands::touch_window_close,
        commands::list_dir,
        commands::read_file,
        commands::read_binary,
        commands::write_file,
    commands::write_binary,
        commands::create_file,
        commands::create_dir,
        commands::rename,
        commands::remove,
        commands::exists,
        commands::stat,
        commands::add_root,
        commands::list_tree,
        commands::watch::watch_start,
        commands::watch::watch_stop,
        commands::search::search,
        commands::search::cancel_search,
        commands::read_app_data,
        commands::write_app_data,
        commands::take_pending_opens,
        // F3/Mod+W/Mod+P ... belong to MDitor, not to the WebView2 browser
        // UI — the frontend calls this once at startup (window exists then)
        platform_win::configure_webview,
    ]);

    let _ = builder.run(tauri::generate_context!());
}
