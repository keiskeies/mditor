//! FS watcher (FR-file-11). Events are coalesced into batches (<= COALESCE_MS)
//! and emitted as `fs:changed {root, paths}` so the tree refreshes without a
//! storm of IPC round-trips.

use crate::error::{AppError, R};
use crate::state::AppState;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

pub const COALESCE_MS: u64 = 200;
pub const MAX_BATCH_PATHS: usize = 500;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FsChanged {
    pub root: String,
    pub paths: Vec<String>,
}

/// Handle owning the native watcher + the coalescing pump thread.
pub struct WatchHandle {
    watcher: Option<RecommendedWatcher>,
    stop: Arc<AtomicBool>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl Drop for WatchHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // drop the watcher explicitly first: its inotify/ReadDirectoryChangesW
        // thread ends, then the pump drains its queue and exits via `stop`.
        drop(self.watcher.take());
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

/// Deduplicate & bound raw changed paths for one batch (pure, unit-tested).
pub fn coalesce(paths: impl IntoIterator<Item = String>) -> Vec<String> {
    let set: HashSet<String> = paths.into_iter().collect();
    let mut v: Vec<String> = set.into_iter().collect();
    v.sort();
    v.truncate(MAX_BATCH_PATHS);
    v
}

/// Normalize a notify path to the bridge-wide shape used by tabs and the tree
/// (`\\?\D:\a\b.md` -> `D:/a/b.md`), so event paths actually match tab paths.
pub fn normalize_event_path(p: &str) -> String {
    let body = match p.strip_prefix("\\\\?\\") {
        Some(rest) => rest,
        None => p,
    };
    body.replace('\\', "/")
}

#[tauri::command]
pub fn watch_start(app: AppHandle, state: State<'_, AppState>, path: String) -> R<()> {
    let canon = super::fs::sandbox_existing(&state, &path)?;
    watch_stop(state.clone()); // one watcher at a time (workspace switch)

    let queue: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let root_str = normalize_event_path(&canon.to_string_lossy());

    let mut watcher = notify::recommended_watcher({
        let q = queue.clone();
        move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                match ev.kind {
                    EventKind::Any
                    | EventKind::Create(_)
                    | EventKind::Modify(_)
                    | EventKind::Remove(_) => {}
                    _ => return,
                }
                let mut g = q.lock().unwrap();
                for p in ev.paths {
                    g.push(normalize_event_path(&p.to_string_lossy()));
                    if g.len() > 4 * MAX_BATCH_PATHS {
                        break; // backpressure guard
                    }
                }
            }
        }
    })
    .map_err(|e| AppError::Io {
        msg: format!("watcher init failed: {e}"),
    })?;
    watcher
        .watch(&canon, RecursiveMode::Recursive)
        .map_err(|e| AppError::Io {
            msg: format!("watch failed for {root_str}: {e}"),
        })?;

    let pump_stop = stop.clone();
    let pump_q = queue.clone();
    let pump_root = root_str.clone();
    let join = std::thread::spawn(move || {
        while !pump_stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(COALESCE_MS));
            let drained: Vec<String> = {
                let mut g = pump_q.lock().unwrap();
                std::mem::take(&mut *g)
            };
            if drained.is_empty() {
                continue;
            }
            let paths = coalesce(drained);
            let payload = FsChanged {
                root: pump_root.clone(),
                paths,
            };
            let _ = app.emit("fs:changed", &payload);
        }
    });

    let mut slot = state.watcher.lock().unwrap();
    *slot = Some(WatchHandle {
        watcher: Some(watcher),
        stop,
        join: Some(join),
    });
    Ok(())
}

#[tauri::command]
pub fn watch_stop(state: State<'_, AppState>) {
    // Dropping the handle stops the pump thread (Drop impl).
    let mut slot = state.watcher.lock().unwrap();
    *slot = None;
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesce_dedupes_sorts_and_caps() {
        let out = coalesce(vec![
            "b.md".into(),
            "a.md".into(),
            "b.md".into(),
            "c.tmp".into(),
            "a.md".into(),
        ]);
        assert_eq!(out, vec!["a.md", "b.md", "c.tmp"]);

        let many: Vec<String> = (0..(MAX_BATCH_PATHS + 100))
            .map(|i| format!("f{i}.md"))
            .collect();
        assert_eq!(coalesce(many).len(), MAX_BATCH_PATHS);
    }

    #[test]
    fn normalize_event_path_matches_bridge_shape() {
        // Windows verbatim canonical path -> bridge shape used by tabs/tree.
        assert_eq!(
            normalize_event_path(r"\\?\D:\item\smoke-m3\alpha.md"),
            "D:/item/smoke-m3/alpha.md"
        );
        assert_eq!(normalize_event_path(r"D:\a\b.md"), "D:/a/b.md");
        // POSIX paths pass through untouched.
        assert_eq!(normalize_event_path("/home/u/a.md"), "/home/u/a.md");
    }

    /// FR-file-11 integration: a real notify watcher reports a created file
    /// within a bounded wait (tempdir based, generous deadline for CI).
    #[test]
    fn watcher_reports_created_file() {
        use std::sync::mpsc;
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<String>>();
        let q = Arc::new(Mutex::new(Vec::<String>::new()));
        let mut watcher = notify::recommended_watcher({
            let q = q.clone();
            let tx2 = tx.clone();
            move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    let mut g = q.lock().unwrap();
                    for p in ev.paths {
                        g.push(p.to_string_lossy().to_string());
                    }
                    // emulate a batch window for the test
                    let drained = std::mem::take(&mut *g);
                    let _ = tx2.send(coalesce(drained));
                }
            }
        })
        .unwrap();
        watcher.watch(dir.path(), RecursiveMode::Recursive).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        std::fs::write(dir.path().join("new.md"), "hi").unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut saw_it = false;
        while std::time::Instant::now() < deadline {
            if let Ok(paths) = rx.recv_timeout(Duration::from_millis(500)) {
                if paths.iter().any(|p| p.ends_with("new.md")) {
                    saw_it = true;
                    break;
                }
            }
        }
        assert!(saw_it, "watcher must report new.md");
    }
}
