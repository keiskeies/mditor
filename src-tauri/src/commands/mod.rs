mod fs;
pub mod search;
pub mod watch;

pub use fs::*;

use crate::error::R;
use crate::state::AppState;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub platform: String,
    pub ui_mode: String,
}

#[tauri::command]
pub fn app_info(app: tauri::AppHandle) -> AppInfo {
    let platform = std::env::consts::OS.to_string();
    let ui_mode = if platform == "android" || platform == "ios" {
        "mobile"
    } else {
        "desktop"
    };
    AppInfo {
        version: app.package_info().version.to_string(),
        platform,
        ui_mode: ui_mode.to_string(),
    }
}

/// FR-tab-04: deliver a file-open request raised by a *second* launch.
///
/// The **queue is the single authority**; the emit is only a wake-up signal, because
/// neither channel alone is sufficient:
/// * a Tauri `emit` to a window whose page has not installed its `app:file-open`
///   listener yet is *dropped* (no listener, no delivery) — that is exactly the
///   window-creation / session-restore race a second launch can hit;
/// * a queue alone would sit there unnoticed until the page happened to ask;
///
/// so the wake-up is a nudge and the queue is the record.
/// So: queue first, then nudge. The page's handler drains the queue (it does not
/// read the event payload), which makes delivery idempotent — `take_opens` empties
/// the queue, so a request can never be opened twice, whatever order the two
/// channels arrive in.
///
/// `add_root` here is not optional: a path arriving through argv never went through
/// a native dialog, so without it the §7.2 sandbox would refuse the read.
pub fn deliver_file_open(
    app: &tauri::AppHandle,
    window_label: &str,
    paths: Vec<std::path::PathBuf>,
) {
    use tauri::{Emitter, Manager};
    if let Some(st) = app.try_state::<crate::state::AppState>() {
        for p in &paths {
            st.add_root(p.clone());
            st.queue_open(p.clone());
        }
    }
    let Some(window) = app.get_webview_window(window_label) else {
        return; // nothing to focus or notify; the queue already holds the request
    };
    // FR-tab-04's observable half: the existing window must come back to the user.
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit("app:file-open", ());
}

/// FR-tab-04: the page drains requests queued before its listener existed (see
/// `deliver_file_open`). Returned paths are host-native; the bridge canonicalizes
/// them like every other path crossing this seam. Kept in the command list on every
/// target (a plugin/command list that differs per target is a maintenance trap, and
/// mobile simply never queues anything).
#[tauri::command]
pub fn take_pending_opens(state: tauri::State<'_, AppState>) -> Vec<String> {
    state
        .take_opens()
        .into_iter()
        .map(|p| p.display().to_string())
        .collect()
}

#[cfg(test)]
mod open_queue_tests {
    use crate::state::AppState;
    use std::path::PathBuf;

    #[test]
    fn queue_open_dedupes_and_drains_once() {
        let s = AppState::default();
        assert!(s.queue_open(PathBuf::from("/a.md")));
        assert!(s.queue_open(PathBuf::from("/b.md")));
        // the same path queued twice still means 「open it once」
        assert!(!s.queue_open(PathBuf::from("/a.md")));
        assert_eq!(s.open_queue_len(), 2);

        let got = s.take_opens();
        assert_eq!(got, vec![PathBuf::from("/a.md"), PathBuf::from("/b.md")]);
        // draining is single-shot: the queue is the authority, and a drained path
        // must not be openable a second time
        assert_eq!(s.open_queue_len(), 0);
        assert!(s.take_opens().is_empty());
    }

    #[test]
    fn a_re_queued_path_after_drain_is_new_again() {
        // FR-tab-04: two separate second-launches may legitimately ask for the same
        // file twice in time; dedup only ever applies to what is *pending*.
        let s = AppState::default();
        assert!(s.queue_open(PathBuf::from("/a.md")));
        s.take_opens();
        assert!(s.queue_open(PathBuf::from("/a.md")));
        assert_eq!(s.take_opens(), vec![PathBuf::from("/a.md")]);
    }
}

/// appendix A: `Ctrl+Shift+W` = 关闭窗口. The page runs the FR-file-08 dirty
/// confirm *before* calling this, so the window may be closed unconditionally —
/// but the guard must be armed first. `close()` re-raises `CloseRequested`
/// (tauri 2.12 documents it as "like a user-initiated close request so you can
/// intercept it"), and `on_window_event` would veto it again; `allow_close`
/// releases that veto for this label and `close()` then takes the normal path
/// (so the run loop still exits with the last window — no separate quit).
#[tauri::command]
pub fn close_window(window: tauri::Window, state: tauri::State<'_, AppState>) -> R<()> {
    state.allow_close(window.label());
    window
        .close()
        .map_err(|e| crate::error::AppError::Io { msg: e.to_string() })
}

/// The page decided *not* to close (the user cancelled the unsaved-changes
/// prompt, or a save failed). Drop the claim so the next (✕) prompts again
/// instead of leaving the window permanently uncloseable.
#[tauri::command]
pub fn cancel_window_close(window: tauri::Window, state: tauri::State<'_, AppState>) -> R<()> {
    state.abort_close(window.label());
    Ok(())
}

/// Heartbeat while the page's unsaved-changes prompt is up. Without it the shell
/// cannot tell "the user is still thinking" from "the renderer is wedged", and
/// the stall hatch in `on_window_event` would close the window out from under an
/// open prompt — silent data loss, the exact thing FR-file-08 exists to prevent.
#[tauri::command]
pub fn touch_window_close(window: tauri::Window, state: tauri::State<'_, AppState>) -> R<()> {
    state.touch_close(window.label());
    Ok(())
}
