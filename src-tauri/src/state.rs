//! Shared application state injected into every command.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// How long a vetoed close request may wait for the page before a repeated
/// native close request is honoured. The page answers every request (its guard
/// ends in either "close" or "cancel"), so a claim that outlives this window
/// means the renderer is wedged — and the user must not be trapped in a window
/// that can no longer be closed.
pub const CLOSE_STALL_MS: u128 = 5_000;

/// Path-prefix test used by the sandbox (§7.2) — split out so the fs tests can
/// assert the exact predicate without constructing an AppState.
pub fn is_under(root: &Path, p: &Path) -> bool {
    p == root || p.starts_with(root)
}

/// Shared state: authorized roots (path sandbox, design doc §7.2).
#[derive(Default)]
pub struct AppState {
    pub roots: Mutex<HashSet<PathBuf>>,
    pub app_data: Mutex<Option<PathBuf>>,
    /// active FS watcher (FR-file-11); opaque handle owned here.
    pub watcher: Mutex<Option<crate::commands::watch::WatchHandle>>,
    /// running global searches (FR-search-04): searchId -> cancel flag.
    /// The `search` command registers the flag, `cancel_search` sets it, and
    /// the command removes it when the scan returns.
    pub searches: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// FR-file-08 window-close handshake, keyed by window label.
    /// * `pending` — a native close request was vetoed and the page has been
    ///   asked (with its timestamp, for the stall escape hatch below); a second
    ///   (✕) while the prompt is up must not re-prompt.
    /// * `allowed` — the page finished its own guard (dirty confirm + session
    ///   persist) and asked for the real close; the next `CloseRequested` is
    ///   honoured instead of vetoed.
    /// Without this handshake the native title-bar ✕ discards dirty buffers
    /// silently, which breaks FR-file-08 / appendix A 「关闭标签/窗口」.
    pending: Mutex<HashMap<String, Instant>>,
    allowed: Mutex<HashSet<String>>,
    /// FR-tab-04: file-open requests that arrived from a *second* launch while the
    /// page had no `app:file-open` listener yet. The emit is fire-and-forget, so a
    /// second launch racing window creation / session restore could otherwise drop
    /// the request outright. Deduped: the same path queued twice still means 「打开」
    /// once, and an unbounded queue across many launches is never wanted.
    pending_opens: Mutex<Vec<PathBuf>>,
}

impl AppState {
    /// Sandbox test: is `p` inside one of the authorized roots?
    pub fn authorize(&self, p: &Path) -> bool {
        self.roots.lock().unwrap().iter().any(|r| is_under(r, p))
    }

    /// Authorize an extra root (workspace folder, open-with path, app-data).
    pub fn add_root(&self, p: PathBuf) {
        self.roots.lock().unwrap().insert(p);
    }

    pub fn set_app_data(&self, p: PathBuf) {
        *self.app_data.lock().unwrap() = Some(p);
    }

    pub fn app_data_dir(&self) -> Option<PathBuf> {
        self.app_data.lock().unwrap().clone()
    }

    // --- FR-tab-04 single-instance file-open queue ------------------------

    /// Queue one open request; `false` when that exact path was already queued.
    pub fn queue_open(&self, p: PathBuf) -> bool {
        let mut q = self.pending_opens.lock().unwrap();
        if q.contains(&p) {
            return false;
        }
        q.push(p);
        true
    }

    /// Drain the queue. The page asks once right after installing its listener and
    /// again after every delivered request, so the queue stays bounded and nothing
    /// that arrived while no listener existed can be lost.
    pub fn take_opens(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *self.pending_opens.lock().unwrap())
    }

    /// Peek without draining. Test-only on purpose: production code only ever queues
    /// or drains, and a peek there would be a TOCTOU bug waiting to happen.
    #[cfg(test)]
    pub fn open_queue_len(&self) -> usize {
        self.pending_opens.lock().unwrap().len()
    }

    // --- FR-file-08 close handshake ---------------------------------------

    /// Start the close handshake for `label`. Returns `true` the first time
    /// only, so the page is asked exactly once per request.
    pub fn claim_close(&self, label: &str) -> bool {
        self.pending
            .lock()
            .unwrap()
            .insert(label.to_string(), Instant::now())
            .is_none()
    }

    /// Age of an outstanding claim in ms (`None` when nothing is pending).
    pub fn close_pending_age_ms(&self, label: &str) -> Option<u128> {
        self.pending
            .lock()
            .unwrap()
            .get(label)
            .map(|t| t.elapsed().as_millis())
    }

    /// Heartbeat: the page refreshes the claim while its prompt is up, so the
    /// stall hatch below only ever fires for a renderer that stopped answering.
    /// Returns false when nothing is pending (a stray touch must never create or
    /// extend a claim, and must never arm a close).
    pub fn touch_close(&self, label: &str) -> bool {
        let mut p = self.pending.lock().unwrap();
        if p.get(label).is_some() {
            p.insert(label.to_string(), Instant::now());
            true
        } else {
            false
        }
    }

    /// True once the page has run its guard and requested the real close.
    pub fn close_is_allowed(&self, label: &str) -> bool {
        self.allowed.lock().unwrap().contains(label)
    }

    /// Arm the window so the next `CloseRequested` is not vetoed.
    pub fn allow_close(&self, label: &str) {
        self.allowed.lock().unwrap().insert(label.to_string());
        self.pending.lock().unwrap().remove(label);
    }

    /// The user (or a failed guard) cancelled: drop the claim so the next (✕)
    /// asks again instead of leaving the window permanently uncloseable.
    pub fn abort_close(&self, label: &str) {
        self.pending.lock().unwrap().remove(label);
    }

    /// A close request is waiting on the page (diagnostics + tests).
    pub fn close_is_pending(&self, label: &str) -> bool {
        self.pending.lock().unwrap().contains_key(label)
    }

    /// Forget both flags when the window is gone, so a label can be reused.
    pub fn clear_close(&self, label: &str) {
        self.pending.lock().unwrap().remove(label);
        self.allowed.lock().unwrap().remove(label);
    }
}

/// True when a repeated close request must be honoured because the page never
/// answered. Pure (no locking) so it is trivially testable; the caller feeds the
/// observed age.
pub fn close_stalled(age_ms: u128) -> bool {
    age_ms >= CLOSE_STALL_MS
}

#[cfg(test)]
mod open_filter_tests {

    /// The argv filter is FR-tab-04's entire surface, so it is pinned here against
    /// real temp paths: the executable itself, a relative path, a missing absolute
    /// path, a directory, and one real file must produce exactly one open candidate.
    #[test]
    fn argv_filter_keeps_only_absolute_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        std::fs::write(&file, "# hi\n").unwrap();

        let argv: Vec<String> = vec![
            r"C:\Program Files\mditor.exe".to_string(), // argv[0]: the executable
            "relative.md".to_string(),                  // not absolute
            dir.path().join("gone.md").display().to_string(), // absolute, missing
            dir.path().display().to_string(),           // absolute, but a directory
            file.display().to_string(),                 // the one real file
        ];
        let got = crate::openable_paths(&argv);
        assert_eq!(got.len(), 1, "got {:?}", got);
        assert_eq!(got[0], std::fs::canonicalize(&file).unwrap());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `Path` comparison is component-wise against the **host** separator, so these
    /// paths are built with `/` (valid on both platforms) instead of literal
    /// backslashes: on Linux `C:\ws\notes` is a single component, which makes the
    /// descendant assertions below meaningless rather than merely Windows-shaped.
    #[test]
    fn is_under_covers_the_root_itself_and_refuses_siblings() {
        let root = Path::new("/ws/notes");
        assert!(is_under(root, root));
        assert!(is_under(root, Path::new("/ws/notes/a.md")));
        assert!(is_under(root, Path::new("/ws/notes/sub/b.md")));
        assert!(
            !is_under(root, Path::new("/ws/notesx/evil.md")),
            "a sibling sharing a prefix must not pass"
        );
        assert!(!is_under(root, Path::new("/ws")));
    }

    #[test]
    fn authorize_follows_added_roots() {
        let s = AppState::default();
        assert!(!s.authorize(Path::new("/ws/a.md")));
        s.add_root(PathBuf::from("/ws"));
        assert!(s.authorize(Path::new("/ws/a.md")));
        assert!(s.authorize(Path::new("/ws")), "the root itself is readable");
        assert!(!s.authorize(Path::new("/other/a.md")));
    }

    #[test]
    fn app_data_dir_roundtrips() {
        let s = AppState::default();
        assert_eq!(s.app_data_dir(), None);
        s.set_app_data(PathBuf::from(r"C:\Users\x\AppData\Roaming\app.mditor"));
        assert_eq!(
            s.app_data_dir(),
            Some(PathBuf::from(r"C:\Users\x\AppData\Roaming\app.mditor"))
        );
    }

    #[test]
    fn close_handshake_is_claimed_once_and_only_the_page_can_release_it() {
        let s = AppState::default();
        assert!(!s.close_is_allowed("main"));
        assert!(!s.close_is_pending("main"));
        // first native ✕ claims the handshake ...
        assert!(s.claim_close("main"));
        assert!(s.close_is_pending("main"));
        // ... a second ✕ while the page prompt is up must not re-prompt
        assert!(!s.claim_close("main"));
        // the page answered: the next CloseRequested must go through
        s.allow_close("main");
        assert!(s.close_is_allowed("main"));
        assert!(!s.close_is_pending("main"));
        assert!(s.claim_close("other"), "labels are independent");
    }

    #[test]
    fn cancelling_the_guard_reopens_the_prompt_and_clear_forgets_both_flags() {
        let s = AppState::default();
        assert!(s.claim_close("main"));
        s.abort_close("main");
        assert!(!s.close_is_pending("main"));
        assert!(
            !s.close_is_allowed("main"),
            "abort must never arm the close"
        );
        assert!(s.claim_close("main"), "the next ✕ prompts again");
        s.allow_close("main");
        s.allow_close("main"); // idempotent
        s.clear_close("main");
        assert!(!s.close_is_allowed("main"));
        assert!(!s.close_is_pending("main"));
    }

    #[test]
    fn pending_claim_has_an_age_for_the_stall_hatch() {
        let s = AppState::default();
        assert_eq!(s.close_pending_age_ms("main"), None);
        s.claim_close("main");
        let age = s
            .close_pending_age_ms("main")
            .expect("claim has a timestamp");
        assert!(age < 2_000, "a fresh claim is young (got {age} ms)");
        assert!(!close_stalled(age), "a fresh claim must keep the veto");
    }

    #[test]
    fn a_live_page_refreshes_the_claim_so_the_hatch_cannot_fire_early() {
        let s = AppState::default();
        // a stray heartbeat must never invent a claim ...
        assert!(!s.touch_close("main"));
        assert!(!s.close_is_pending("main"));
        // ... but the prompt's heartbeat does reset the age
        assert!(s.claim_close("main"));
        s.abort_close("main");
        assert!(
            !s.touch_close("main"),
            "abort clears the claim; no resurrection"
        );
        assert!(s.claim_close("main"));
        std::thread::sleep(std::time::Duration::from_millis(30));
        assert!(s.touch_close("main"), "a pending claim is refreshed");
        let age = s.close_pending_age_ms("main").expect("still pending");
        assert!(age < 20, "the heartbeat reset the clock (got {age} ms)");
        // a heartbeat must never arm a close, either
        assert!(!s.close_is_allowed("main"));
    }

    #[test]
    fn only_an_overdue_claim_counts_as_stalled() {
        assert!(!close_stalled(0));
        assert!(!close_stalled(CLOSE_STALL_MS - 1));
        assert!(close_stalled(CLOSE_STALL_MS));
        assert!(close_stalled(CLOSE_STALL_MS * 10));
    }
}
