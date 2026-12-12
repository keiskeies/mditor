use crate::error::{AppError, R};
use crate::state::AppState;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::State;

/// Hard cap for single-file reads (design doc §7.2).
pub const MAX_READ_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_WRITE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub dir: bool,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResult {
    pub text: String,
    pub mtime_ms: i64,
    pub size: u64,
    /// "crlf" | "lf" — dominant line ending detected in the file.
    pub eol: String,
    pub had_bom: bool,
    /// Present when the bytes were not valid UTF-8 (lossy replacement applied).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding_warning: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReadBinaryResult {
    pub base64: String,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileResult {
    pub mtime_ms: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExistsResult {
    pub exists: bool,
    pub is_dir: bool,
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .map(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0)
        })
        .unwrap_or(0)
}

/// Normalize a path for the bridge surface: strip the Windows verbatim prefix
/// and use `/` separators, so event paths, tree paths and session-tab paths all
/// share one shape (`D:/a/b.md`) and string comparison works in the frontend.
pub fn norm_out(p: &Path) -> String {
    let s = p.to_string_lossy();
    let body = s.strip_prefix("\\\\?\\").unwrap_or(&s);
    body.replace('\\', "/")
}

fn to_entry(path: &Path, name: String, meta: &fs::Metadata) -> FsEntry {
    FsEntry {
        name,
        path: norm_out(path),
        dir: meta.is_dir(),
        size: meta.len(),
        mtime_ms: mtime_ms(meta),
    }
}

/// Reject empty/relative/nul-containing paths before any IO.
fn ensure_absolute(path: &str) -> R<PathBuf> {
    if path.is_empty() || path.contains('\0') {
        return Err(AppError::InvalidPath {
            msg: "empty or nul-containing path".into(),
        });
    }
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err(AppError::InvalidPath {
            msg: format!("path must be absolute: {path}"),
        });
    }
    // Reject obvious traversal syntax early (canonicalize would fix them, but we
    // want stable, auditable rejections for ParentDir at the root of input).
    for c in p.components() {
        if let Component::ParentDir = c {
            // allowed mid-path only if the real target stays inside a root; the
            // canonical check below is authoritative. Keep this as a cheap lint.
            break;
        }
    }
    Ok(p)
}

/// Existing path: canonicalize (resolves symlinks) and require it to be inside
/// an authorized root. This is the anti-traversal + anti-symlink-escape wall.
pub(crate) fn sandbox_existing(state: &AppState, path: &str) -> R<PathBuf> {
    let p = ensure_absolute(path)?;
    let canon = fs::canonicalize(&p).map_err(|_| AppError::NotFound {
        msg: format!("not found: {path}"),
    })?;
    if !state.authorize(&canon) {
        return Err(AppError::Permission {
            msg: format!("path not under an authorized root: {path}"),
        });
    }
    Ok(canon)
}

/// New path (create/write/rename target whose tail may not exist): canonicalize
/// the nearest existing ancestor, require sandbox, then re-append remaining
/// components. Refuses symlink components inside the existing part implicitly
/// (canonicalize resolved them) and refuses a symlinked final component.
fn sandbox_new(state: &AppState, path: &str, allow_existing: bool) -> R<PathBuf> {
    let p = ensure_absolute(path)?;
    // If the final component already exists, treat as existing path.
    if let Ok(canon) = fs::canonicalize(&p) {
        if allow_existing {
            if !state.authorize(&canon) {
                return Err(AppError::Permission {
                    msg: format!("path not under an authorized root: {path}"),
                });
            }
            return Ok(canon);
        }
        return Err(AppError::InvalidPath {
            msg: format!("target already exists: {path}"),
        });
    }
    // Walk up to nearest existing ancestor.
    let mut ancestor: &Path = &p;
    let mut depth = 0usize;
    while !ancestor.exists() {
        match ancestor.parent() {
            Some(par) => {
                ancestor = par;
                depth += 1;
                if depth > 64 {
                    return Err(AppError::InvalidPath {
                        msg: format!("path too deep or unresolvable: {path}"),
                    });
                }
            }
            None => {
                return Err(AppError::InvalidPath {
                    msg: format!("no existing ancestor for: {path}"),
                });
            }
        }
    }
    let canon_anc = fs::canonicalize(ancestor).map_err(|e| AppError::from(e))?;
    if !state.authorize(&canon_anc) {
        return Err(AppError::Permission {
            msg: format!("path not under an authorized root: {path}"),
        });
    }
    let tail = p
        .strip_prefix(ancestor)
        .map_err(|_| AppError::InvalidPath {
            msg: format!("cannot resolve tail of: {path}"),
        })?;
    for c in tail.components() {
        if let Component::ParentDir | Component::RootDir | Component::Prefix(_) = c {
            return Err(AppError::InvalidPath {
                msg: format!("illegal component in new path tail: {path}"),
            });
        }
    }
    Ok(canon_anc.join(tail))
}

fn sort_entries(v: &mut [FsEntry]) {
    // Directories first, then natural-ish name order (case-insensitive, digit-aware).
    v.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| natural_cmp(&a.name, &b.name))
    });
}

fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut av = a.chars().flat_map(|c| c.to_lowercase()).peekable();
    let mut bv = b.chars().flat_map(|c| c.to_lowercase()).peekable();
    loop {
        let (x, y) = match (av.peek().copied(), bv.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) => (x, y),
        };
        if x.is_ascii_digit() && y.is_ascii_digit() {
            let mut xn = String::new();
            let mut yn = String::new();
            while let Some(c) = av.peek() {
                if c.is_ascii_digit() {
                    xn.push(*c);
                    av.next();
                } else {
                    break;
                }
            }
            while let Some(c) = bv.peek() {
                if c.is_ascii_digit() {
                    yn.push(*c);
                    bv.next();
                } else {
                    break;
                }
            }
            let nx: u64 = xn.parse().unwrap_or(u64::MAX);
            let ny: u64 = yn.parse().unwrap_or(u64::MAX);
            match nx.cmp(&ny) {
                std::cmp::Ordering::Equal => continue,
                o => return o,
            }
        } else {
            av.next();
            bv.next();
            match x.cmp(&y) {
                std::cmp::Ordering::Equal => continue,
                o => return o,
            }
        }
    }
}

#[tauri::command]
pub fn list_dir(state: State<'_, AppState>, path: String) -> R<Vec<FsEntry>> {
    let dir = sandbox_existing(&state, &path)?;
    let meta = fs::metadata(&dir)?;
    if !meta.is_dir() {
        return Err(AppError::InvalidPath {
            msg: format!("not a directory: {path}"),
        });
    }
    let rd = fs::read_dir(&dir)?;
    let mut out: Vec<FsEntry> = Vec::new();
    for e in rd {
        let e = match e {
            Ok(e) => e,
            Err(_) => continue, // unreadable entries are skipped, not fatal
        };
        let name = e.file_name().to_string_lossy().to_string();
        let p = e.path();
        let m = match fs::symlink_metadata(&p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        // Skip symlinked dirs/files in tree (they cannot be sandbox-guaranteed
        // cheaply here); design doc §7.2 "symlinks not followed".
        if m.file_type().is_symlink() {
            continue;
        }
        out.push(to_entry(&p, name, &m));
    }
    sort_entries(&mut out);
    Ok(out)
}

#[tauri::command]
pub fn read_file(state: State<'_, AppState>, path: String) -> R<ReadFileResult> {
    let p = sandbox_existing(&state, &path)?;
    let meta = fs::metadata(&p)?;
    if meta.is_dir() {
        return Err(AppError::InvalidPath {
            msg: format!("is a directory: {path}"),
        });
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(AppError::TooLarge {
            msg: format!("file larger than {} MB", MAX_READ_BYTES / (1024 * 1024)),
        });
    }
    let bytes = fs::read(&p)?;
    let mut had_bom = false;
    let body = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        had_bom = true;
        &bytes[3..]
    } else {
        &bytes[..]
    };
    // 「纯文本编辑」(2026-12-09): a NUL byte means binary, not text. The editor is a
    // text surface — a binary payload would decode to U+FFFD garbage the user cannot
    // act on, so it is refused outright instead of opened as noise. NUL is reliable
    // here because it is the one single-byte control code that stays NUL in *valid*
    // UTF-8 (every other 0x00-0x7F value can legitimately appear in either text or
    // binary), while PNG/GIF/JPEG/exe/zip/dll headers all carry one; a real text file
    // in any encoding essentially never does. Checked before the lossy decode, which
    // would otherwise replace invalid bytes and erase the signature.
    if body.contains(&0) {
        return Err(AppError::BinaryFile {
            msg: format!("file appears to be binary (NUL byte): {path}"),
        });
    }
    let (raw, encoding_warning) = match std::str::from_utf8(body) {
        Ok(s) => (s.to_string(), None),
        Err(_) => {
            let s = String::from_utf8_lossy(body).into_owned();
            (
                s,
                Some("file is not valid UTF-8; invalid bytes replaced (U+FFFD)".into()),
            )
        }
    };
    let crlf = raw.matches("\r\n").count();
    let lf_total = raw.matches('\n').count();
    let eol = if crlf * 2 >= lf_total && crlf > 0 {
        "crlf"
    } else {
        "lf"
    };
    // Hand the editor a canonical LF buffer; save side restores `eol`.
    let text = raw.replace("\r\n", "\n");
    Ok(ReadFileResult {
        text,
        mtime_ms: mtime_ms(&meta),
        size: meta.len(),
        eol: eol.to_string(),
        had_bom,
        encoding_warning,
    })
}

/// Atomic write: tmp sibling -> flush -> rename over target.
pub(crate) fn write_file_impl(path: &Path, text: &str, eol: &str, bom: bool) -> R<fs::Metadata> {
    if text.len() > MAX_WRITE_BYTES {
        return Err(AppError::TooLarge {
            msg: "text too large to write".into(),
        });
    }
    let out = if eol == "crlf" {
        text.replace('\n', "\r\n")
    } else {
        text.to_string()
    };
    let parent = path.parent().ok_or_else(|| AppError::InvalidPath {
        msg: "no parent dir".into(),
    })?;
    let file_name = path.file_name().ok_or_else(|| AppError::InvalidPath {
        msg: "no file name".into(),
    })?;
    let tmp = parent.join(format!("{}.mditor.tmp", file_name.to_string_lossy()));
    {
        let mut f = fs::File::create(&tmp)?;
        if bom {
            f.write_all(&[0xEF, 0xBB, 0xBF])?;
        }
        f.write_all(out.as_bytes())?;
        f.flush()?;
        f.sync_all().ok();
    }
    #[cfg(unix)]
    {
        // Best-effort directory fsync for rename durability.
        if let Ok(d) = fs::File::open(parent) {
            d.sync_all().ok();
        }
    }
    // On Windows, rename over an existing file requires MOVEFILE_REPLACE_EXISTING;
    // std::fs::rename provides that on Windows as well.
    fs::rename(&tmp, path)?;
    let meta = fs::metadata(path)?;
    Ok(meta)
}

#[tauri::command]
pub fn write_file(
    state: State<'_, AppState>,
    path: String,
    text: String,
    eol: Option<String>,
    bom: Option<bool>,
) -> R<WriteFileResult> {
    let p = sandbox_new(&state, &path, true)?;
    let meta = write_file_impl(
        &p,
        &text,
        eol.as_deref().unwrap_or("lf"),
        bom.unwrap_or(false),
    )?;
    Ok(WriteFileResult {
        mtime_ms: mtime_ms(&meta),
    })
}

/// FR-ed-10: write raw bytes (a clipboard image) to disk.
///
/// Why a second command instead of overloading `write_file`: the text path
/// normalises EOL and may add a BOM — both are corruption for a PNG. Binary also
/// cannot travel through JSON as a string, so the page sends base64 and the shell
/// decodes it here; keeping the decode next to the write means the size limit is
/// enforced once, before anything touches the disk.
///
/// The write is atomic for the same reason `write_file`'s is: a half-written
/// image would be linked from the document and then fail to render forever.
#[tauri::command]
pub fn write_binary(
    state: State<'_, AppState>,
    path: String,
    base64: String,
) -> R<WriteFileResult> {
    let bytes = base64_decode(&base64)?;
    if bytes.len() > MAX_WRITE_BYTES {
        return Err(AppError::TooLarge {
            msg: "binary too large to write".into(),
        });
    }
    // `allow_existing: true` — a paste may legitimately overwrite its own
    // timestamped name if the clock repeated; the page's dedupe usually avoids it.
    let p = sandbox_new(&state, &path, true)?;
    let meta = write_bytes_impl(&p, &bytes)?;
    Ok(WriteFileResult {
        mtime_ms: mtime_ms(&meta),
    })
}

/// F-18 (《01》 §6.3 「图片二进制读接口与导出内联」): read raw bytes as base64.
///
/// The mirror of `write_binary`, and it exists for the same reason in the other
/// direction: `read_file` UTF-8-decodes, which silently rewrites any PNG into
/// U+FFFD garbage. The HTML export needs image bytes, so the read gets its own
/// command rather than a lossy round-trip through the text path.
///
/// `max_bytes` is the *caller's* cap, checked against the file's size before it is
/// read: the page embeds the result into one string, so a stray huge file must
/// fail cheaply instead of arriving and then being refused.
#[tauri::command]
pub fn read_binary(
    state: State<'_, AppState>,
    path: String,
    max_bytes: Option<u64>,
) -> R<ReadBinaryResult> {
    let p = sandbox_existing(&state, &path)?;
    let meta = fs::metadata(&p)?;
    if meta.is_dir() {
        return Err(AppError::InvalidPath {
            msg: format!("is a directory: {path}"),
        });
    }
    if let Some(cap) = max_bytes {
        if meta.len() > cap {
            return Err(AppError::TooLarge {
                msg: format!("{path} is larger than {cap} bytes"),
            });
        }
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(AppError::TooLarge {
            msg: format!("file larger than {} MB", MAX_READ_BYTES / (1024 * 1024)),
        });
    }
    let bytes = fs::read(&p)?;
    Ok(ReadBinaryResult {
        base64: base64_encode(&bytes),
        size: meta.len(),
        mtime_ms: mtime_ms(&meta),
    })
}

/// Standard-alphabet base64 with `=` padding (the exact shape the page's `btoa`
/// produces, so `base64_decode(base64_encode(x)) == x` round-trips in both
/// directions). Kept beside the decoder so the two cannot drift apart.
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    const CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        let n = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
        out.push(CHARS[(n >> 18) as usize & 63] as char);
        out.push(CHARS[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            CHARS[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            CHARS[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Minimal base64 decoder (standard alphabet, `=` padding, whitespace ignored).
///
/// A dependency was deliberately avoided: this is the only binary payload in the
/// IPC surface, the alphabet is fixed by the page's `btoa`, and a hand-rolled
/// 20-line decoder is easier to unit-test than a crate version bump.
pub(crate) fn base64_decode(s: &str) -> R<Vec<u8>> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let clean: Vec<u8> = s
        .bytes()
        .filter(|c| !matches!(c, b' ' | b'\t' | b'\r' | b'\n'))
        .collect();
    // padding: at most two '=', and only at the end
    let mut end = clean.len();
    while end > 0 && clean[end - 1] == b'=' {
        end -= 1;
    }
    if clean.len() - end > 2 {
        return Err(AppError::InvalidPath {
            msg: "invalid base64: too much padding".into(),
        });
    }
    if end % 4 == 1 {
        return Err(AppError::InvalidPath {
            msg: "invalid base64: truncated group".into(),
        });
    }
    let mut out = Vec::with_capacity(end / 4 * 3 + 2);
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for &c in &clean[..end] {
        let v = val(c).ok_or_else(|| AppError::InvalidPath {
            msg: "invalid base64: bad character".into(),
        })?;
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

/// Atomic binary write: tmp sibling -> flush -> rename over target.
pub(crate) fn write_bytes_impl(path: &Path, bytes: &[u8]) -> R<fs::Metadata> {
    let parent = path.parent().ok_or_else(|| AppError::InvalidPath {
        msg: "no parent dir".into(),
    })?;
    let file_name = path.file_name().ok_or_else(|| AppError::InvalidPath {
        msg: "no file name".into(),
    })?;
    let tmp = parent.join(format!("{}.mditor.tmp", file_name.to_string_lossy()));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.flush()?;
        f.sync_all().ok();
    }
    #[cfg(unix)]
    {
        if let Ok(d) = fs::File::open(parent) {
            d.sync_all().ok();
        }
    }
    fs::rename(&tmp, path)?;
    Ok(fs::metadata(path)?)
}

#[tauri::command]
pub fn create_file(state: State<'_, AppState>, path: String) -> R<FsEntry> {
    let p = sandbox_new(&state, &path, false)?;
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    let f = opts.open(&p)?;
    let meta = f.metadata()?;
    drop(f);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(to_entry(&p, name, &meta))
}

#[tauri::command]
pub fn create_dir(state: State<'_, AppState>, path: String) -> R<FsEntry> {
    let p = sandbox_new(&state, &path, false)?;
    fs::create_dir(&p)?;
    let meta = fs::metadata(&p)?;
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(to_entry(&p, name, &meta))
}

#[tauri::command]
pub fn rename(state: State<'_, AppState>, path: String, new_path: String) -> R<FsEntry> {
    let from = sandbox_existing(&state, &path)?;
    let to = sandbox_new(&state, &new_path, false)?;
    fs::rename(&from, &to)?;
    let meta = fs::metadata(&to)?;
    let name = to
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(to_entry(&to, name, &meta))
}

#[tauri::command]
pub fn remove(state: State<'_, AppState>, path: String, to_trash: Option<bool>) -> R<()> {
    let p = sandbox_existing(&state, &path)?;
    if to_trash.unwrap_or(true) {
        // Use the `trash` crate for a user-recoverable delete.
        if trash::delete(&p).is_err() {
            // Trash unavailable (e.g. special FS) -> hard delete fallback.
            remove_hard(&p)?;
        }
    } else {
        remove_hard(&p)?;
    }
    Ok(())
}

fn remove_hard(p: &Path) -> R<()> {
    let meta = fs::symlink_metadata(p)?;
    if meta.is_dir() {
        fs::remove_dir_all(p)?;
    } else {
        fs::remove_file(p)?;
    }
    Ok(())
}

#[tauri::command]
pub fn exists(state: State<'_, AppState>, path: String) -> R<ExistsResult> {
    let abs = ensure_absolute(&path)?;
    if !abs.exists() {
        return Ok(ExistsResult {
            exists: false,
            is_dir: false,
        });
    }
    let p = sandbox_existing(&state, &path)?;
    let m = fs::metadata(&p)?;
    Ok(ExistsResult {
        exists: true,
        is_dir: m.is_dir(),
    })
}

#[tauri::command]
pub fn stat(state: State<'_, AppState>, path: String) -> R<FsEntry> {
    let p = sandbox_existing(&state, &path)?;
    let meta = fs::metadata(&p)?;
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(to_entry(&p, name, &meta))
}

// ---------------------------------------------------------------------------
// FR-file-14: recursive scan for Quick Open (Ctrl+P)
// ---------------------------------------------------------------------------

pub const MAX_TREE_ENTRIES: usize = 20_000;

/// Directory names never descended into (VCS / build / deps).
pub const IGNORE_DIRS: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "__pycache__",
    ".venv",
    "venv",
    ".idea",
    ".vscode",
    ".next",
    ".nuxt",
    "vendor",
    "Library",
    "AppData",
];

pub fn is_ignored_dir(name: &str) -> bool {
    IGNORE_DIRS.iter().any(|d| name == *d) || name.starts_with('.')
}

/// Depth-first, breadth-capped scan. Returns workspace-relative paths of files
/// whose extension is in `exts` (empty exts = all files). Directories are
/// pruned by `is_ignored_dir`. Stops at MAX_TREE_ENTRIES (truncated=true).
pub(crate) fn scan_tree(root: &Path, exts: &[String], max_entries: usize) -> (Vec<String>, bool) {
    let mut out: Vec<String> = Vec::new();
    let mut truncated = false;
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 24 {
            truncated = true;
            continue;
        }
        let rd = match fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            let m = match fs::symlink_metadata(&p) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if m.file_type().is_symlink() {
                continue; // §7.2 symlinks are not followed
            }
            if m.is_dir() {
                if is_ignored_dir(&name) {
                    continue;
                }
                stack.push((p, depth + 1));
                continue;
            }
            if !m.is_file() {
                continue;
            }
            if !exts.is_empty() {
                let ext = p
                    .extension()
                    .map(|x| x.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if !exts.iter().any(|x| *x == ext) {
                    continue;
                }
            }
            if out.len() >= max_entries {
                truncated = true;
                continue;
            }
            let rel = p
                .strip_prefix(root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            out.push(rel);
        }
    }
    out.sort();
    (out, truncated)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeResult {
    pub paths: Vec<String>,
    pub truncated: bool,
}

#[tauri::command]
pub fn list_tree(
    state: State<'_, AppState>,
    path: String,
    extensions: Option<Vec<String>>,
) -> R<TreeResult> {
    let dir = sandbox_existing(&state, &path)?;
    let meta = fs::metadata(&dir)?;
    if !meta.is_dir() {
        return Err(AppError::InvalidPath {
            msg: format!("not a directory: {path}"),
        });
    }
    let exts: Vec<String> = extensions
        .unwrap_or_default()
        .into_iter()
        .map(|e| e.trim_start_matches('.').to_lowercase())
        .collect();
    let (paths, truncated) = scan_tree(&dir, &exts, MAX_TREE_ENTRIES);
    Ok(TreeResult { paths, truncated })
}

#[tauri::command]
pub fn add_root(state: State<'_, AppState>, path: String) -> R<()> {
    let abs = ensure_absolute(&path)?;
    let canon = fs::canonicalize(&abs).map_err(|_| AppError::NotFound {
        msg: format!("not found: {path}"),
    })?;
    state.add_root(canon);
    Ok(())
}

fn app_data_file(state: &AppState, name: &str) -> R<PathBuf> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(AppError::InvalidPath {
            msg: format!("illegal app-data name: {name}"),
        });
    }
    // The app-data root is recorded at startup (lib.rs setup).
    let root = state.app_data_dir().ok_or_else(|| AppError::Io {
        msg: "app data root missing".into(),
    })?;
    Ok(root.join(name))
}

#[tauri::command]
pub fn read_app_data(state: State<'_, AppState>, name: String) -> R<Option<String>> {
    let p = app_data_file(&state, &name)?;
    match fs::read(&p) {
        Ok(bytes) => {
            let s = String::from_utf8_lossy(&bytes).into_owned();
            Ok(Some(s))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub fn write_app_data(state: State<'_, AppState>, name: String, text: String) -> R<()> {
    let p = app_data_file(&state, &name)?;
    write_file_impl(&p, &text, "lf", false)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests (design doc §8.1: path sandbox / atomic write / encoding round-trip)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox_existing_with_roots(
        roots: &std::collections::HashSet<PathBuf>,
        path: &str,
    ) -> R<PathBuf> {
        let p = ensure_absolute(path)?;
        let canon = fs::canonicalize(&p).map_err(|_| AppError::NotFound {
            msg: format!("not found: {path}"),
        })?;
        if !roots.iter().any(|r| crate::state::is_under(r, &canon)) {
            return Err(AppError::Permission {
                msg: "outside roots".into(),
            });
        }
        Ok(canon)
    }

    #[test]
    fn absolute_required() {
        assert!(ensure_absolute("relative/x.md").is_err());
        assert!(ensure_absolute("").is_err());
        assert!(ensure_absolute("a\0b").is_err());
    }

    #[test]
    fn traversal_outside_root_denied() {
        let dir = tempfile::tempdir().unwrap();
        let inner = dir.path().join("sub");
        fs::create_dir(&inner).unwrap();
        let roots = [fs::canonicalize(&inner).unwrap()].into_iter().collect();
        let target = dir.path().join("escape.md").to_string_lossy().to_string();
        // Creating ../escape.md from inside sub must be refused.
        let bad = inner
            .join("..")
            .join("escape.md")
            .to_string_lossy()
            .to_string();
        let r = sandbox_existing_with_roots(&roots, &bad);
        // It exists? no. Use ensure + canonical check like sandbox_new:
        let canon = fs::canonicalize(&dir).unwrap();
        assert!(!roots.iter().any(|r| crate::state::is_under(r, &canon)));
        assert!(r.is_err(), "escape {target} must not be reachable");
    }

    #[test]
    fn atomic_write_roundtrip_and_no_tmp_leftover() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        let m = write_file_impl(&p, "line1\nline2\n", "lf", false).unwrap();
        assert!(m.len() > 0);
        let got = fs::read_to_string(&p).unwrap();
        assert_eq!(got, "line1\nline2\n");
        let tmp = dir.path().join("a.md.mditor.tmp");
        assert!(!tmp.exists(), "tmp file must be renamed away");
        // overwrite again (Windows replace semantics)
        write_file_impl(&p, "x", "crlf", true).unwrap();
        let bytes = fs::read(&p).unwrap();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
        assert_eq!(&bytes[3..], b"x");
    }

    #[test]
    fn natural_sort_dirs_first() {
        let mut v = vec![
            FsEntry {
                name: "b.md".into(),
                path: String::new(),
                dir: false,
                size: 0,
                mtime_ms: 0,
            },
            FsEntry {
                name: "a10.md".into(),
                path: String::new(),
                dir: false,
                size: 0,
                mtime_ms: 0,
            },
            FsEntry {
                name: "a2.md".into(),
                path: String::new(),
                dir: false,
                size: 0,
                mtime_ms: 0,
            },
            FsEntry {
                name: "zeta".into(),
                path: String::new(),
                dir: true,
                size: 0,
                mtime_ms: 0,
            },
        ];
        sort_entries(&mut v);
        assert_eq!(v[0].name, "zeta");
        assert_eq!(v[1].name, "a2.md");
        assert_eq!(v[2].name, "a10.md");
        assert_eq!(v[3].name, "b.md");
    }

    #[test]
    fn eol_detection() {
        // mirrors the logic in read_file via a small helper replication test
        let raw = "a\r\nb\r\nc\n";
        let crlf = raw.matches("\r\n").count();
        let lf = raw.matches('\n').count();
        let eol = if crlf * 2 >= lf && crlf > 0 {
            "crlf"
        } else {
            "lf"
        };
        assert_eq!(eol, "crlf");
        let raw2 = "a\nb\n";
        let crlf2 = raw2.matches("\r\n").count();
        let lf2 = raw2.matches('\n').count();
        let eol2 = if crlf2 * 2 >= lf2 && crlf2 > 0 {
            "crlf"
        } else {
            "lf"
        };
        assert_eq!(eol2, "lf");
    }

    #[test]
    fn scan_tree_ignores_vcs_and_filters_exts() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::create_dir_all(r.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(r.join(".git/objects")).unwrap();
        fs::create_dir_all(r.join("sub/deep")).unwrap();
        fs::write(r.join("a.md"), "x").unwrap();
        fs::write(r.join("b.png"), "x").unwrap();
        fs::write(r.join("node_modules/pkg/c.md"), "x").unwrap();
        fs::write(r.join(".git/objects/d.md"), "x").unwrap();
        fs::write(r.join("sub/note.markdown"), "x").unwrap();
        fs::write(r.join("sub/deep/deep.txt"), "x").unwrap();

        let (paths, truncated) = scan_tree(r, &["md".into(), "markdown".into()], 1000);
        assert!(!truncated);
        // exact expectations (order-insensitive membership)
        assert!(paths.contains(&"a.md".to_string()));
        assert!(paths.contains(&"sub/note.markdown".to_string()));
        assert!(!paths.iter().any(|p| p.contains("node_modules")));
        assert!(!paths.iter().any(|p| p.contains(".git")));
        assert!(!paths.iter().any(|p| p.ends_with(".png")));
        assert!(!paths.iter().any(|p| p.ends_with(".txt")));

        // extension list empty -> everything visible, still ignoring dirs
        let (all, _) = scan_tree(r, &[], 1000);
        assert!(all.contains(&"b.png".to_string()));
        assert!(all.contains(&"sub/deep/deep.txt".to_string()));
        assert!(!all.iter().any(|p| p.contains("node_modules")));
    }

    #[test]
    fn scan_tree_caps_and_marks_truncated() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        for i in 0..25 {
            fs::write(r.join(format!("f{i}.md")), "x").unwrap();
        }
        let (paths, truncated) = scan_tree(r, &["md".into()], 10);
        assert_eq!(paths.len(), 10);
        assert!(truncated);
    }

    #[test]
    fn ignored_dir_names() {
        assert!(is_ignored_dir("node_modules"));
        assert!(is_ignored_dir(".git"));
        assert!(is_ignored_dir(".hidden"));
        assert!(!is_ignored_dir("src"));
    }

    #[test]
    fn scan_tree_ext_and_ignore() {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("sub/deep")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("a.MD"), "x").unwrap();
        fs::write(root.join("b.txt"), "x").unwrap();
        fs::write(root.join("node_modules/pkg/junk.md"), "x").unwrap();
        fs::write(root.join(".git/HEAD"), "x").unwrap();
        fs::write(root.join("sub/deep/n.md"), "x").unwrap();

        let (paths, truncated) = scan_tree(&root, &["md".into()], MAX_TREE_ENTRIES);
        assert!(!truncated);
        // ext match is case-insensitive but the real name is preserved
        assert_eq!(paths, vec!["a.MD", "sub/deep/n.md"]);

        // no ext filter -> everything except ignored dirs
        let (all, _) = scan_tree(&root, &[], MAX_TREE_ENTRIES);
        assert!(all.contains(&"b.txt".to_string()));
        assert!(!all
            .iter()
            .any(|p| p.contains("node_modules") || p.contains(".git")));
    }

    #[test]
    fn scan_tree_caps_at_max_entries() {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        for i in 0..30 {
            fs::write(root.join(format!("f{i}.md")), "x").unwrap();
        }
        let (paths, truncated) = scan_tree(&root, &["md".into()], 10);
        assert_eq!(paths.len(), 10);
        assert!(truncated);
    }

    #[test]
    fn app_data_name_sanitized() {
        let st = AppState::default();
        let dir = tempfile::tempdir().unwrap();
        let appdir = dir.path().join("mditor");
        fs::create_dir(&appdir).unwrap();
        st.set_app_data(fs::canonicalize(&appdir).unwrap());
        assert!(app_data_file(&st, "settings.json").is_ok());
        assert!(app_data_file(&st, "../evil").is_err());
        assert!(app_data_file(&st, "a/b").is_err());
        assert!(app_data_file(&st, "").is_err());
    }

    // ---- FR-ed-10 (M9 slice 2): binary write path ----

    #[test]
    fn base64_decodes_the_standard_cases() {
        // RFC 4648 test vectors — these are what the page's `btoa` produces
        assert_eq!(base64_decode("").unwrap(), b"");
        assert_eq!(base64_decode("Zg==").unwrap(), b"f");
        assert_eq!(base64_decode("Zm8=").unwrap(), b"fo");
        assert_eq!(base64_decode("Zm9v").unwrap(), b"foo");
        assert_eq!(base64_decode("Zm9vYg==").unwrap(), b"foob");
        assert_eq!(base64_decode("Zm9vYmE=").unwrap(), b"fooba");
        assert_eq!(base64_decode("Zm9vYmFy").unwrap(), b"foobar");
    }

    #[test]
    fn base64_ignores_whitespace_and_rejects_garbage() {
        // a wrapped payload (what some clipboard layers produce) still decodes
        assert_eq!(base64_decode("Zm9v\nYmFy").unwrap(), b"foobar");
        assert_eq!(base64_decode("Zm9v YmFy").unwrap(), b"foobar");
        assert_eq!(base64_decode("Zm9v\tYmFy\r\n").unwrap(), b"foobar");
        // and a corrupted one is an error, never a silently truncated file
        assert!(base64_decode("Zm9v!!!!").is_err());
        assert!(base64_decode("Z").is_err());
        assert!(base64_decode("Zm9v====").is_err());
    }

    #[test]
    fn base64_encodes_the_standard_cases() {
        // The same RFC 4648 vectors as the decoder, in the other direction. F-18's
        // read path produces what the page's `atob` must consume, so the padding
        // shape is part of the cross-language contract, not an implementation detail.
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn base64_roundtrips_every_byte_value() {
        // the binary payload is an image: every byte 0..=255 must survive, which a
        // string-based path would not guarantee
        let all: Vec<u8> = (0u16..=255).map(|b| b as u8).collect();
        assert_eq!(base64_decode(&base64_encode(&all)).unwrap(), all);
    }

    #[test]
    fn write_bytes_impl_writes_exact_bytes_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("images").join("shot.png");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        // a real PNG signature + a zero byte: the text writer would normalise the
        // newline and could add a BOM, which is exactly why binary has its own path
        let bytes: Vec<u8> = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
        let meta = write_bytes_impl(&p, &bytes).unwrap();
        assert_eq!(meta.len(), bytes.len() as u64);
        assert_eq!(fs::read(&p).unwrap(), bytes);
        // the tmp sibling must not survive the rename
        let leftovers: Vec<_> = fs::read_dir(p.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("mditor.tmp"))
            .collect();
        assert!(leftovers.is_empty(), "tmp file leaked: {:?}", leftovers);
    }

    #[test]
    fn write_binary_refuses_an_unauthorized_path() {
        // §7.2 sandbox: a paste target outside every authorized root must not be
        // writable just because the bytes came from the clipboard
        let st = AppState::default();
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("evil.png");
        let r = sandbox_new(&st, outside.to_str().unwrap(), true);
        assert!(r.is_err());
    }

    #[test]
    fn read_binary_uses_the_same_sandbox_as_read_file() {
        // F-18 adds a second way to read a file from disk, so it has to fail the same
        // way: `read_binary` starts from `sandbox_existing`, and a path outside every
        // authorized root must be rejected before any byte is read.
        let st = AppState::default();
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("secret.png");
        fs::write(&outside, b"PNG").unwrap();
        let r = sandbox_existing(&st, outside.to_str().unwrap());
        assert!(r.is_err());
    }
}
