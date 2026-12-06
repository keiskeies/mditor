//! Windows-only WebView2 platform tweaks.
//!
//! WebView2 intercepts a list of "browser accelerator keys" BEFORE the page ever
//! sees them: F3 / Shift+F3 (browser find), F5 (reload), F1 (help), Ctrl+P
//! (print), Ctrl+W, Ctrl+N, Ctrl+R, Ctrl+Shift+T … (see
//! `ICoreWebView2Settings3::AreBrowserAcceleratorKeysEnabled`). Every one of
//! those collides with MDitor's own keymap (appendix A: F3/Shift+F3 find
//! next/prev, Mod+P quick-open, Mod+W close tab, Mod+R goto-heading …), so in
//! the exe the bindings silently never fired — they passed the jsdom tests and
//! worked in the dev server, but not in production (caught in the M6 smoke).
//!
//! The M6 exe triage proved that two independent measures are needed, and
//! measured the exact key event each one yields:
//!
//! 1. `AreBrowserAcceleratorKeysEnabled(false)` — the whole-class switch.
//!    MDitor owns the window; there is no browser UI to accelerate. The value
//!    only takes effect "after the next navigation", so the frontend performs
//!    exactly one self-reload when this command reports `true`. Verified live in
//!    the exe by read-back (`accelEnabled=0`), and it did hand F5 and Ctrl+F to
//!    the page — but **F3 still never arrived**, and no browser find bar
//!    appeared either. The flag is necessary, not sufficient.
//! 2. `ICoreWebView2Controller::add_AcceleratorKeyPressed` — the documented
//!    escape hatch and the only reliable route for F3. The settings docs are
//!    explicit: the switch "has no effect on the `AcceleratorKeyPressed` event.
//!    The event will be fired for all accelerator keys, whether they are enabled
//!    or not", and handling it "prevents the WebView from performing the default
//!    action for this accelerator key". So the host claims the key here and runs
//!    the MDitor command itself (`ExecuteScript` -> `window.__mditorHostAccel`),
//!    because the physical keydown demonstrably never reaches the page.
//!
//! Two runtime behaviours were measured in the packaged exe and are the reason
//! the handler looks the way it does:
//!
//! * WebView2 consumes the F3 **KEY_DOWN** internally; the only event delivered
//!   to the host for that press is the **KEY_UP**. Filtering on KEY_DOWN (the
//!   intuitive choice) silently dropped every press.
//! * By the time the F3 KEY_UP is handled, `GetAsyncKeyState` (real-time state)
//!   can already report Shift as released for a genuine Shift+F3 chord, which
//!   turns "find previous" into "find next". `GetKeyState` (the thread's
//!   message-relative view) is the correct read: Shift's KEYDOWN has been
//!   processed and its KEYUP has not.
//!
//! The host therefore reports the **key** plus its Shift reading and lets the
//! page resolve key+Shift to the bound command (`src/app/keymap.ts`), which
//! keeps this hook key-generic and lets the page-side modifier tracking confirm
//! or correct the direction.

/// Win32 VK_F3 — WebView2's "Find on Page" key. F3 and Shift+F3 share it, and
/// neither has any meaning inside a WebView surface while both are MDitor
/// commands, so no other VK code is needed here.
#[cfg(windows)]
const VK_F3: u32 = 0x72;

/// Guards against stacking a second handler if `configure_webview` ever runs
/// twice in one process (the frontend reloads once; the controller outlives it).
#[cfg(windows)]
static ACCEL_HOOKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Press-level guard: armed by a delivered KEY_DOWN so that the KEY_UP of the
/// same press is not delivered a second time. On runtimes that only surface the
/// KEY_UP (the measured WebView2 behaviour) the guard is never armed, so every
/// press still delivers exactly once.
#[cfg(windows)]
static ACCEL_F3_DOWN_DELIVERED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Controller captured for the accelerator callback, so the handler can reach
/// `CoreWebView2` + `ExecuteScript`. WebView2 calls the sink on the same UI
/// thread that owns the controller, and the free-threaded COM object is
/// apartment-agile, so handing the reference across is sound.
#[cfg(windows)]
struct AccelSink(webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller);
#[cfg(windows)]
unsafe impl Send for AccelSink {}
#[cfg(windows)]
unsafe impl Sync for AccelSink {}
#[cfg(windows)]
static ACCEL_CONTROLLER: std::sync::OnceLock<AccelSink> = std::sync::OnceLock::new();

/// Register the accelerator hook (main thread — `with_webview` guarantees that).
/// The callback body is deliberately minimal: WebView2 blocks while the host
/// decides, so nothing slow or fallible may happen inside it.
#[cfg(windows)]
pub fn install_accelerator_hook(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2Controller,
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP,
    };
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, EventClosure, ExecuteScriptCompletedHandler,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_SHIFT};
    use windows_core::PCWSTR;

    if ACCEL_HOOKED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Ok(());
    }
    let Some(win) = app.get_webview_window("main") else {
        ACCEL_HOOKED.store(false, std::sync::atomic::Ordering::SeqCst);
        return Err("no main webview window".to_string());
    };
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let posted = win.with_webview(move |platform| {
        let controller: ICoreWebView2Controller = platform.controller();
        // remembered for the callback (which only needs the CoreWebView2)
        let _ = ACCEL_CONTROLLER.set(AccelSink(controller.clone()));
        let mut token: i64 = 0;
        let closure: EventClosure<
            Option<ICoreWebView2Controller>,
            Option<ICoreWebView2AcceleratorKeyPressedEventArgs>,
        > = Box::new(move |_controller, args| {
            let Some(args) = args else { return Ok(()) };
            unsafe {
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                let _ = args.KeyEventKind(&mut kind);
                let mut vk: u32 = 0;
                if args.VirtualKey(&mut vk).is_err() {
                    return Ok(());
                }
                if vk != VK_F3 {
                    return Ok(());
                }
                let is_down = kind.0 == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN.0;
                let is_up = kind.0 == COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP.0;
                if !is_down && !is_up {
                    return Ok(()); // SYSTEM_KEY_*: system chrome, leave alone
                }
                // exactly one delivery per physical press (see ACCEL_F3_DOWN_DELIVERED)
                let down_already_delivered =
                    ACCEL_F3_DOWN_DELIVERED.swap(is_down, std::sync::atomic::Ordering::SeqCst);
                if is_up && down_already_delivered {
                    return Ok(());
                }
                // suppress WebView2's own action (Find-on-Page, hidden or not)
                let _ = args.SetHandled(true);
                // Shift: GetKeyState, not GetAsyncKeyState — see the module doc.
                let shift = GetKeyState(VK_SHIFT.0 as i32) < 0;
                // Report the key; the page maps key+Shift to a command, so the
                // hook needs no command table of its own.
                let js = format!(
                    "window.__mditorHostAccel && window.__mditorHostAccel(\"F3\",{})",
                    if shift { "true" } else { "false" }
                );
                let wide: Vec<u16> = js.encode_utf16().chain(std::iter::once(0)).collect();
                if let Some(sink) = ACCEL_CONTROLLER.get() {
                    if let Ok(core) = sink.0.CoreWebView2() {
                        // Fire-and-forget: the completion handler must not block
                        // the UI thread, and the page action is best-effort — a
                        // dropped delivery is a missed find step, never corruption.
                        let _ = core.ExecuteScript(
                            PCWSTR(wide.as_ptr()),
                            &ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(()))),
                        );
                    }
                }
            }
            Ok(())
        });
        let handler = AcceleratorKeyPressedEventHandler::create(closure);
        let r = unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) }
            .map_err(|e| format!("add_AcceleratorKeyPressed: {e}"));
        // WebView2 holds its own reference to the sink and the window lives as
        // long as the process, so the token is never revoked (no dangling sink).
        let _ = token;
        let _ = tx.send(r);
    });
    match posted {
        Ok(()) => {
            let r = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .map_err(|e| format!("with_webview reply: {e}"))?;
            if r.is_err() {
                ACCEL_HOOKED.store(false, std::sync::atomic::Ordering::SeqCst);
            }
            r
        }
        Err(e) => {
            ACCEL_HOOKED.store(false, std::sync::atomic::Ordering::SeqCst);
            Err(format!("with_webview post: {e}"))
        }
    }
}

#[cfg(not(windows))]
pub fn install_accelerator_hook(_app: &tauri::AppHandle) -> Result<(), String> {
    // other platforms: no WebView2 accelerator table; the JS keymap owns the keys
    Ok(())
}

/// Measure (1): turn the browser-accelerator table off for the whole class.
#[cfg(windows)]
pub fn disable_browser_accelerator_keys(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "no main webview window".to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let sent = win.with_webview(move |platform| {
        unsafe {
            let controller = platform.controller();
            let core = match controller.CoreWebView2() {
                Ok(c) => c,
                Err(e) => {
                    let _ = tx.send(Err(format!("CoreWebView2: {e}")));
                    return;
                }
            };
            let settings = match core.Settings() {
                Ok(s) => s,
                Err(e) => {
                    let _ = tx.send(Err(format!("Settings: {e}")));
                    return;
                }
            };
            // ICoreWebView2Settings3 exists on every Evergreen runtime we support
            // (WebView2 >= 1.0.864.59; the shipped Edge 155 is far newer).
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
            use windows_core::Interface;
            match settings.cast::<ICoreWebView2Settings3>() {
                Ok(s3) => {
                    let _ = tx.send(
                        s3.SetAreBrowserAcceleratorKeysEnabled(false)
                            .map(|_| ())
                            .map_err(|e| format!("SetAreBrowserAcceleratorKeysEnabled: {e}")),
                    );
                }
                Err(e) => {
                    // older runtime without Settings3: the accelerator hook
                    // installed above still owns F3.
                    let _ = tx.send(Err(format!("cast Settings3: {e}")));
                }
            }
        }
    });
    match sent {
        Ok(()) => rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("with_webview reply: {e}"))?,
        Err(e) => return Err(format!("with_webview post: {e}")),
    }
}

#[cfg(not(windows))]
pub fn disable_browser_accelerator_keys(_app: &tauri::AppHandle) -> Result<(), String> {
    // other platforms: WKWebView / WebView / ArkWeb surfaces have no
    // browser-accelerator table to disable; the JS keymap owns the keys
    Ok(())
}

/// Frontend-facing startup hook (called once when the main window is live).
/// Returns true when the WebView2 setting was actually applied on this platform
/// (WebView2 with ICoreWebView2Settings3) — the frontend then performs one
/// self-navigation, because per the WebView2 docs the new value takes effect
/// only "after the next navigation".
///
/// MUST be async: `with_webview` posts its work to the main thread, and a *sync*
/// command body already runs there — waiting for the reply channel would
/// deadlock the message loop (that was the original silent failure).
#[tauri::command]
pub async fn configure_webview(app: tauri::AppHandle) -> Result<bool, String> {
    // the hook is the general mechanism, so it is installed even when the
    // settings switch is unavailable; a hook failure must not hide the switch
    let hook = install_accelerator_hook(&app);
    let flag = disable_browser_accelerator_keys(&app);
    match flag {
        Ok(()) => Ok(cfg!(windows)),
        Err(e) => match hook {
            Ok(()) => Err(e),
            Err(he) => Err(format!("{e}; hook: {he}")),
        },
    }
}
