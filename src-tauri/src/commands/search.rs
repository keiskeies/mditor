//! Global find-in-files (FR-search-04, design doc §7.2 / Appendix C).
//!
//! Contract (Appendix C, frozen):
//!   search {root,query,caseSensitive,wholeWord,regex,globInclude,globExclude,
//!          maxHits,searchId} -> SearchResponse
//!   cancel_search {searchId} -> {}
//!   SearchHit {file, line, col, preview, matchStart, matchLen}
//!   emits `search:progress {searchId, filesScanned, hits, done, cancelled}`
//!   and `search:batch {searchId, hits}` for incremental first-screen results.
//!
//! Field semantics (pinned by the contract tests): `line` is 1-based; `col` is
//! the absolute 0-based *char* column of the match inside the line (jump math:
//! doc.line(col->line).from + col); `matchStart`/`matchLen` address inside
//! `preview`, which is a window of at most PREVIEW_MAX_CHARS chars around the
//! match. Paths are bridge-normalized absolute (`/` separators, norm_out).
//!
//! Walk uses the `ignore` crate: .gitignore is respected even without a .git
//! dir (parents + require_git=false); hidden entries are pruned; the
//! IGNORE_DIRS set from commands/fs.rs is filtered per path component so the
//! scan sees the same tree as the sidebar. Pattern matching uses `regex`;
//! that crate has no look-around, so whole-word is a boundary post-filter
//! (which also gives sane CJK behavior).

use crate::error::{AppError, R};
use crate::state::AppState;
use globset::{GlobSet, GlobSetBuilder};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const DEFAULT_MAX_HITS: usize = 10_000; // FR-search-04 cap
pub const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024; // FR-file-04 ceiling
pub const CANCEL_CHECK_EVERY: usize = 200; // §7.2: cancel flag every 200 files
pub const PREVIEW_MAX_CHARS: usize = 240;
pub const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(120);
pub const BATCH_HITS: usize = 100;

// ---------------------------------------------------------------------------
// payloads
// ---------------------------------------------------------------------------

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub search_id: String,
    pub root: String,
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
    /// space/comma separated glob patterns; empty = everything (minus binary)
    #[serde(default)]
    pub glob_include: String,
    #[serde(default)]
    pub glob_exclude: String,
    #[serde(default)]
    pub max_hits: Option<usize>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub file: String,
    pub line: u32,
    pub col: usize,
    pub preview: String,
    pub match_start: usize,
    pub match_len: usize,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub search_id: String,
    pub hits: Vec<SearchHit>,
    pub files_scanned: usize,
    pub truncated: bool,
    pub cancelled: bool,
    /// set when the regex failed to compile; the command still returns Ok so
    /// the panel can render the error inline (never a toast storm)
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchProgress {
    pub search_id: String,
    pub files_scanned: usize,
    pub hits: usize,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BatchPayload {
    search_id: String,
    hits: Vec<SearchHit>,
}

// ---------------------------------------------------------------------------
// pure, unit-tested pieces
// ---------------------------------------------------------------------------

/// Word chars are Unicode alphanumeric + `_`, so 「中」 inside 「中文」 has no
/// boundary and a whole-word search for 「中」 correctly finds nothing.
pub fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Literal mode escapes the query. Whole-word is NOT baked into the pattern
/// (`\b` in the regex crate disagrees with our Unicode rules at some edges),
/// it is applied as a post-filter in `search_text`.
pub fn build_matcher(
    query: &str,
    case_sensitive: bool,
    regex_mode: bool,
) -> Result<regex::Regex, String> {
    let pattern = if regex_mode {
        query.to_string()
    } else {
        regex::escape(query)
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("{e}"))
}

pub fn boundary_ok(line: &str, byte_start: usize, byte_end: usize) -> bool {
    let before_word = line[..byte_start]
        .chars()
        .next_back()
        .is_some_and(is_word_char);
    let after_word = line[byte_end..].chars().next().is_some_and(is_word_char);
    !(before_word || after_word)
}

pub fn split_globs(s: &str) -> Vec<String> {
    // split on whitespace/commas, but NOT inside braces: `*.{md,txt}` is one
    // pattern (the UI's brace alternation must survive the split)
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut depth: usize = 0;
    for c in s.chars() {
        if c == '{' {
            depth += 1;
        } else if c == '}' {
            depth = depth.saturating_sub(1);
        }
        if depth == 0 && (c.is_whitespace() || c == ',') {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        cur.push(c);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out.iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect()
}

/// ripgrep-ish: a pattern without `/` is matched against the file name, one
/// with `/` against the workspace-relative path. `*` never crosses a separator
/// (`literal_separator`) and matching is case-insensitive — exactly the rule
/// the TS engine (src/search/glob.ts) pins in tests/m6-search.test.ts, so a
/// bare `*.md` still matches at any depth through the basename rule in
/// `glob_allows`, but `docs/*.md` stays inside one directory on both engines.
pub fn build_glob_set(pats: &[String]) -> Option<GlobSet> {
    if pats.is_empty() {
        return None;
    }
    let mut b = GlobSetBuilder::new();
    let mut added = false;
    for p in pats {
        if let Ok(pat) = globset::GlobBuilder::new(p)
            .literal_separator(true)
            .case_insensitive(true)
            .build()
        {
            b.add(pat);
            added = true;
        }
        // an invalid pattern is skipped, never made literal (TS parity)
    }
    if !added {
        return None;
    }
    b.build().ok()
}

fn base_of(rel: &str) -> &str {
    match rel.rfind('/') {
        Some(i) => &rel[i + 1..],
        None => rel,
    }
}

pub fn glob_allows(include: &Option<GlobSet>, exclude: &Option<GlobSet>, rel: &str) -> bool {
    let name = base_of(rel);
    let hit = |s: &GlobSet| s.is_match(rel) || s.is_match(name);
    if let Some(x) = exclude {
        if hit(x) {
            return false;
        }
    }
    match include {
        None => true,
        Some(s) => hit(s),
    }
}

/// Window `line` (char-based) around the match; returns (window, offset of the
/// match inside the window). `start` is a char offset in `line`.
pub fn preview_window(line: &str, start: usize) -> (String, usize) {
    let total = line.chars().count();
    if total <= PREVIEW_MAX_CHARS {
        return (line.to_string(), start);
    }
    let chars: Vec<char> = line.chars().collect();
    let target = PREVIEW_MAX_CHARS / 2;
    let win_start = if start > target { start - target } else { 0 };
    let win_end = (win_start + PREVIEW_MAX_CHARS).min(total);
    let win: String = chars[win_start..win_end].iter().collect();
    (win, start - win_start)
}

pub fn is_binary_head(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|&b| b == 0)
}

/// Scan one file's content (already in memory); appends to `out`.
/// Returns false when `max_hits` was reached.
pub fn search_text(
    file: String,
    content: &str,
    re: &regex::Regex,
    whole_word: bool,
    max_hits: usize,
    out: &mut Vec<SearchHit>,
) -> bool {
    for (idx, raw) in content.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        for m in re.find_iter(line) {
            if whole_word && !boundary_ok(line, m.start(), m.end()) {
                continue;
            }
            let start_chars = line[..m.start()].chars().count();
            let len_chars = line[m.start()..m.end()].chars().count();
            let (preview, win_start) = preview_window(line, start_chars);
            out.push(SearchHit {
                file: file.clone(),
                line: (idx + 1) as u32,
                col: start_chars,
                preview,
                match_start: win_start,
                match_len: len_chars,
            });
            if out.len() >= max_hits {
                return false;
            }
        }
    }
    true
}

// ---------------------------------------------------------------------------
// the scan (Tauri-free, unit tested against tempdirs)
// ---------------------------------------------------------------------------

/// `should_cancel` is polled every CANCEL_CHECK_EVERY files; `on_batch`
/// receives incremental hit batches (first-screen results while walking).
pub fn scan_workspace(
    root: &Path,
    req: &SearchRequest,
    should_cancel: &dyn Fn() -> bool,
    on_batch: &mut dyn FnMut(Vec<SearchHit>),
) -> SearchResponse {
    let max_hits = req.max_hits.unwrap_or(DEFAULT_MAX_HITS).max(1);
    let re = match build_matcher(&req.query, req.case_sensitive, req.regex) {
        Ok(re) => re,
        Err(msg) => {
            return SearchResponse {
                search_id: req.search_id.clone(),
                hits: vec![],
                files_scanned: 0,
                truncated: false,
                cancelled: false,
                error: Some(msg),
            }
        }
    };
    let include = build_glob_set(&split_globs(&req.glob_include));
    let exclude = build_glob_set(&split_globs(&req.glob_exclude));

    let mut builder = ignore::WalkBuilder::new(root);
    builder
        .hidden(true) // dot entries never show up in a markdown workspace scan
        .parents(true) // outer .gitignore files still respected
        .require_git(false) // no .git dir required
        .git_global(false) // do not reach into the user's global git config
        .max_depth(Some(24)); // parity with scan_tree (commands/fs.rs)

    let mut files_scanned = 0usize;
    let mut all: Vec<SearchHit> = Vec::new();
    let mut batch: Vec<SearchHit> = Vec::new();
    let mut truncated = false;
    let mut cancelled = false;
    let mut last_emit = Instant::now();

    for entry in builder.build() {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let rel = match path.strip_prefix(root) {
            Ok(r) => r.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        if rel.is_empty() {
            continue;
        }
        // IGNORE_DIRS parity with the tree view (walk cannot prune in sync mode)
        if rel
            .split('/')
            .any(|seg| crate::commands::fs::is_ignored_dir(seg))
        {
            continue;
        }
        files_scanned += 1;
        if files_scanned % CANCEL_CHECK_EVERY == 0 && should_cancel() {
            cancelled = true;
            break;
        }
        if !glob_allows(&include, &exclude, &rel) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.len() > MAX_FILE_BYTES {
            continue; // oversized files are skipped, not read (FR-file-04)
        }
        let bytes = match std::fs::read(path) {
            Ok(b) => b,
            Err(_) => continue, // raced-away / unreadable entries never abort
        };
        if is_binary_head(&bytes) {
            continue;
        }
        let content = match String::from_utf8(bytes) {
            Ok(s) => s,
            Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
        };
        let abs = crate::commands::fs::norm_out(path);
        let before = all.len();
        let keep_going = search_text(abs, &content, &re, req.whole_word, max_hits, &mut all);
        truncated = truncated || !keep_going;
        batch.extend(all[before..].iter().cloned());
        if batch.len() >= BATCH_HITS
            || (last_emit.elapsed() >= PROGRESS_MIN_INTERVAL && !batch.is_empty())
        {
            on_batch(std::mem::take(&mut batch));
            last_emit = Instant::now();
        }
        if truncated {
            break;
        }
    }
    if !batch.is_empty() {
        on_batch(std::mem::take(&mut batch));
    }
    SearchResponse {
        search_id: req.search_id.clone(),
        hits: all,
        files_scanned,
        truncated,
        cancelled,
        error: None,
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn search(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    req: SearchRequest,
) -> R<SearchResponse> {
    let canon = crate::commands::fs::sandbox_existing(&state, &req.root)?;
    if !canon.is_dir() {
        return Err(AppError::InvalidPath {
            msg: format!("search root is not a directory: {}", req.root),
        });
    }
    let flag = Arc::new(AtomicBool::new(false));
    state
        .searches
        .lock()
        .unwrap()
        .insert(req.search_id.clone(), flag.clone());

    let app2 = app.clone();
    let req2 = req.clone();
    let sid = req.search_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let resp = scan_workspace(
            &canon,
            &req2,
            &|| flag.load(Ordering::SeqCst),
            &mut |hits: Vec<SearchHit>| {
                let _ = app2.emit(
                    "search:batch",
                    BatchPayload {
                        search_id: sid.clone(),
                        hits,
                    },
                );
            },
        );
        let _ = app2.emit(
            "search:progress",
            SearchProgress {
                search_id: sid.clone(),
                files_scanned: resp.files_scanned,
                hits: resp.hits.len(),
                done: true,
                cancelled: resp.cancelled,
            },
        );
        resp
    })
    .await
    .map_err(|e| AppError::Io {
        msg: format!("search task failed: {e}"),
    })?;

    state.searches.lock().unwrap().remove(&req.search_id);
    Ok(res)
}

#[tauri::command]
pub fn cancel_search(state: tauri::State<'_, AppState>, search_id: String) {
    if let Some(f) = state.searches.lock().unwrap().get(&search_id) {
        f.store(true, Ordering::SeqCst);
    }
    // finished searches are silently ignored (entry already removed)
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn req(q: &str) -> SearchRequest {
        SearchRequest {
            search_id: "t1".into(),
            root: String::new(),
            query: q.into(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
            glob_include: String::new(),
            glob_exclude: String::new(),
            max_hits: None,
        }
    }

    fn w(dir: &Path, rel: &str, content: &str) {
        let p = dir.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, content).unwrap();
    }

    fn scan(dir: &Path, r: &SearchRequest) -> SearchResponse {
        scan_workspace(dir, r, &|| false, &mut |_| {})
    }

    #[test]
    fn literal_case_insensitive_basic() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "# Hello\nhello world\nbye Hello\n");
        let r = scan(d.path(), &req("hello"));
        assert_eq!(r.hits.len(), 3);
        assert_eq!(r.hits[0].line, 1);
        assert_eq!(r.hits[0].col, 2);
        assert_eq!(r.hits[0].match_start, 2);
        assert_eq!(r.hits[0].match_len, 5);
        assert_eq!(r.hits[1].line, 2);
        let mut cs = req("hello");
        cs.case_sensitive = true;
        assert_eq!(scan(d.path(), &cs).hits.len(), 1);
    }

    #[test]
    fn literal_escapes_metachars() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "a.c and abc\n");
        let r = scan(d.path(), &req("a.c"));
        assert_eq!(r.hits.len(), 1);
        assert_eq!(r.hits[0].col, 0);
    }

    #[test]
    fn whole_word_ascii_and_cjk() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "cat concat Cat-a\n中文中\n");
        let mut ww = req("cat");
        ww.whole_word = true;
        let r = scan(d.path(), &ww);
        // "cat" at start + "Cat" in "Cat-a" count; "concat" excluded
        assert_eq!(r.hits.len(), 2);

        let mut cjk = req("中");
        cjk.whole_word = true;
        assert_eq!(scan(d.path(), &cjk).hits.len(), 0); // no boundary inside 中文
        assert_eq!(scan(d.path(), &req("中")).hits.len(), 2); // plain finds both
    }

    #[test]
    fn regex_mode_and_invalid() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "foo bar\nbar baz foo\n");
        let mut r = req(r"(foo) (bar)");
        r.regex = true;
        let resp = scan(d.path(), &r);
        assert_eq!(resp.hits.len(), 1);
        assert_eq!(resp.hits[0].line, 1);

        let mut bad = req("([");
        bad.regex = true;
        let resp = scan(d.path(), &bad);
        assert!(resp.error.is_some());
        assert_eq!(resp.hits.len(), 0);
    }

    #[test]
    fn crlf_offsets_correct() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "line one\r\nhello there\r\n");
        let mut r = req("hello");
        r.case_sensitive = true;
        let resp = scan(d.path(), &r);
        assert_eq!(resp.hits.len(), 1);
        assert_eq!(resp.hits[0].line, 2);
        assert_eq!(resp.hits[0].col, 0);
        assert!(!resp.hits[0].preview.contains('\r'));
    }

    #[test]
    fn glob_include_exclude() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "needle\n");
        w(d.path(), "b.txt", "needle\n");
        w(d.path(), "sub/c.md", "needle\n");
        let mut r = req("needle");
        r.glob_include = "*.md".into();
        let resp = scan(d.path(), &r);
        assert_eq!(resp.hits.len(), 2, "*.md matches at any depth");

        let mut r2 = req("needle");
        r2.glob_include = "*.md".into();
        r2.glob_exclude = "sub/*".into();
        assert_eq!(scan(d.path(), &r2).hits.len(), 1);

        let mut r3 = req("needle");
        r3.glob_include = "*.txt".into();
        assert_eq!(scan(d.path(), &r3).hits.len(), 1);
    }

    #[test]
    fn max_hits_caps_and_truncates() {
        let d = tempfile::tempdir().unwrap();
        let mut content = String::new();
        for i in 0..500 {
            content.push_str(&format!("match number {i}\n"));
        }
        w(d.path(), "big.md", &content);
        let mut r = req("match");
        r.max_hits = Some(42);
        let resp = scan(d.path(), &r);
        assert_eq!(resp.hits.len(), 42);
        assert!(resp.truncated);
    }

    #[test]
    fn cancel_stops_scan_early() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..1000 {
            w(d.path(), &format!("f{i}.md"), &format!("needle {i}\n"));
        }
        let armed = std::cell::Cell::new(false);
        let resp = scan_workspace(
            d.path(),
            &req("needle"),
            // arm cancellation once the first batch has been delivered; the
            // flag is only consulted every CANCEL_CHECK_EVERY files, so the
            // walk stops shortly after arming — far short of 1000 files.
            &|| armed.get(),
            &mut |_hits: Vec<SearchHit>| {
                armed.set(true);
            },
        );
        assert!(resp.cancelled);
        assert!(
            resp.hits.len() <= 300,
            "must stop well before scanning everything: {}",
            resp.hits.len()
        );
    }

    #[test]
    fn binary_gitignore_and_ignored_dirs_skipped() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "ok.md", "needle\n");
        w(d.path(), "bin.md", "needle\u{0}not\n"); // NUL in first 8KB -> binary
        w(d.path(), "secret.md", "needle\n");
        w(d.path(), ".gitignore", "secret.md\n");
        w(d.path(), "node_modules/x.md", "needle\n");
        let resp = scan(d.path(), &req("needle"));
        let files: Vec<&str> = resp.hits.iter().map(|h| h.file.as_str()).collect();
        assert_eq!(files.len(), 1, "only ok.md: {files:?}");
    }

    #[test]
    fn files_are_absolute_normalized_paths() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "sub/deep/x.md", "needle\n");
        let resp = scan(d.path(), &req("needle"));
        assert_eq!(resp.hits.len(), 1);
        let f = &resp.hits[0].file;
        assert!(!f.contains('\\'), "normalized: {f}");
        assert!(f.contains("sub/deep/x.md"), "sits under the root: {f}");
    }

    #[test]
    fn preview_window_bounds_long_lines() {
        let line = "x".repeat(500) + "NEEDLE" + &"y".repeat(500);
        let (win, off) = preview_window(&line, 500);
        assert!(win.chars().count() <= PREVIEW_MAX_CHARS);
        assert!(off <= win.chars().count());
        let got: String = win.chars().skip(off).take(6).collect();
        assert_eq!(got, "NEEDLE");
    }

    #[test]
    fn unicode_columns_are_char_offsets() {
        let d = tempfile::tempdir().unwrap();
        w(d.path(), "a.md", "中文标题 needle\n");
        let resp = scan(d.path(), &req("needle"));
        assert_eq!(resp.hits[0].col, 5); // 4 CJK chars + 1 space
    }

    #[test]
    fn batches_are_streamed_not_only_at_end() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..300 {
            w(d.path(), &format!("f{i}.md"), "needle\n");
        }
        let mut batch_hits = 0;
        let resp = scan_workspace(d.path(), &req("needle"), &|| false, &mut |h: Vec<
            SearchHit,
        >| {
            batch_hits += h.len();
        });
        assert_eq!(resp.hits.len(), 300);
        assert!(batch_hits > 0, "hits must be streamed during the walk");
    }
}
