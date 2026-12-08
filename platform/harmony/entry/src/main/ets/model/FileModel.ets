// MDitor HarmonyOS - File Model
//
// Implements the "FileModel" interface used by the bridge layer
// to abstract file operations. All paths are file:// URIs
// granted by @ohos.file.picker (HarmonyOS SAF equivalent).
//
// This module is a convenience wrapper around @ohos.file.fs
// that normalizes paths and provides typed return shapes
// matching the MBridge TypeScript interface.

import { fileIo } from '@kit.FileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x8000;
const TAG = 'MDitorFM';

export interface FsEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

export interface ReadFileResult {
  text: string;
  mtimeMs: number;
  size: number;
  eol: 'lf' | 'crlf';
  hadBom: boolean;
}

/** List a single directory level. Sorted: dirs first, then by name. */
export function listDirSync(path: string): FsEntry[] {
  const entries: FsEntry[] = [];
  try {
    const fd = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
    try {
      let stat;
      while ((stat = fileIo.listFileSync(fd))) {
        if (stat.name === '.' || stat.name === '..') continue;
        const full = path.endsWith('/') ? path + stat.name : path + '/' + stat.name;
        entries.push({
          name: stat.name,
          path: full,
          dir: stat.isDirectory,
          size: stat.size ?? 0,
          mtimeMs: (stat.mtime ?? 0) * 1000,
        });
      }
    } finally {
      fileIo.closeSync(fd);
    }
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'listDirSync failed: %{public}s', JSON.stringify(e));
    throw new Error(`listDir: ${JSON.stringify(e)}`);
  }
  entries.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

/** Read a text file with BOM/EOL detection. */
export function readFileSync(path: string): ReadFileResult {
  try {
    const file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
    const stat = fileIo.fstatSync(file.fd);
    const size = stat.size;
    const mtimeMs = stat.mtime * 1000;

    const buf = new ArrayBuffer(size);
    fileIo.readSync(file.fd, buf);
    fileIo.closeSync(file);

    const bytes = new Uint8Array(buf);
    const decoder = new TextDecoder('utf-8');
    let text = decoder.decode(bytes);
    let hadBom = false;
    let eol: 'lf' | 'crlf' = 'lf';

    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      hadBom = true;
      text = text.slice(1);
    }
    // The dominance rule is `read_file_impl`'s (fs.rs:310-315), and it must stay that
    // way: the status bar's 编码 cell prints this number, so a mixed file that resolves
    // CRLF on the desktop and LF here would be a readout that changes with the OS.
    // `lfCount` therefore counts *all* newlines (CRs included), which is what makes the
    // comparison `crlf * 2 >= lfCount` rather than `crlf > loneLf` — the two differ
    // exactly on an even 50/50 mix, where Rust answers CRLF.
    const crlfCount = (text.match(/\r\n/g) || []).length;
    const lfCount = (text.match(/\n/g) || []).length;
    if (crlfCount > 0 && crlfCount * 2 >= lfCount) eol = 'crlf';

    // Hand the editor a canonical LF buffer, like the other two hosts: the page treats
    // `readFile().text` as LF everywhere (search, replace and the conflict diff all
    // assume it), and `writeFileSync` re-adds the CRs. Returning raw CRLF made a
    // save-and-reload on a CRLF document double every `\r`, because the write path
    // converted newlines that were already converted.
    return { text: text.replace(/\r\n/g, '\n'), mtimeMs, size, eol, hadBom };
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'readFileSync failed: %{public}s', JSON.stringify(e));
    throw new Error(`readFile: ${JSON.stringify(e)}`);
  }
}

/** Atomic write: write to .tmp then rename. */
export function writeFileSync(path: string, text: string, eol?: 'lf' | 'crlf', bom?: boolean): { mtimeMs: number } {
  try {
    let out = text;
    if (eol === 'crlf') out = out.replace(/\n/g, '\r\n');
    if (bom) out = '\uFEFF' + out;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(out);

    const tmpPath = path + '.tmp';
    const fd = fileIo.openSync(tmpPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    fileIo.writeSync(fd, bytes.buffer);
    fileIo.closeSync(fd);

    try {
      fileIo.renameSync(tmpPath, path);
    } catch (_) {
      try { fileIo.unlinkSync(path); } catch (_) { /* ignore */ }
      fileIo.renameSync(tmpPath, path);
    }

    const stat = fileIo.statSync(path);
    return { mtimeMs: stat.mtime * 1000 };
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'writeFileSync failed: %{public}s', JSON.stringify(e));
    throw new Error(`writeFile: ${JSON.stringify(e)}`);
  }
}

/** Create an empty file. */
export function createFileSync(path: string): FsEntry {
  const fd = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
  fileIo.closeSync(fd);
  const stat = fileIo.statSync(path);
  return {
    name: path.split('/').pop() ?? '',
    path,
    dir: false,
    size: 0,
    mtimeMs: stat.mtime * 1000,
  };
}

/** Create a directory. */
export function createDirSync(path: string): FsEntry {
  fileIo.mkdirSync(path);
  const stat = fileIo.statSync(path);
  return {
    name: path.split('/').pop() ?? '',
    path,
    dir: true,
    size: 0,
    mtimeMs: stat.mtime * 1000,
  };
}

/** Rename / move a file. */
export function renameSync(path: string, newPath: string): FsEntry {
  fileIo.renameSync(path, newPath);
  const stat = fileIo.statSync(newPath);
  return {
    name: newPath.split('/').pop() ?? '',
    path: newPath,
    dir: stat.isDirectory,
    size: stat.size ?? 0,
    mtimeMs: stat.mtime * 1000,
  };
}

/** Delete a file or directory (no trash bin in HarmonyOS). */
export function removeSync(path: string, toTrash?: boolean): void {
  const stat = fileIo.statSync(path);
  if (stat.isDirectory) {
    fileIo.rmdirSync(path);
  } else {
    fileIo.unlinkSync(path);
  }
}

/** Stat a path. */
export function statSync(path: string): FsEntry {
  const stat = fileIo.statSync(path);
  return {
    name: path.split('/').pop() ?? '',
    path,
    dir: stat.isDirectory,
    size: stat.size ?? 0,
    mtimeMs: stat.mtime * 1000,
  };
}

/** Check if a path exists. */
export function existsSync(path: string): { exists: boolean; isDir: boolean } {
  try {
    const stat = fileIo.statSync(path);
    return { exists: true, isDir: stat.isDirectory };
  } catch (_) {
    return { exists: false, isDir: false };
  }
}

/** Write raw bytes (base64-decoded) to a path. */
export function writeBinarySync(path: string, base64: string): { mtimeMs: number } {
  try {
    const bytes = decodeBase64(base64);
    const fd = fileIo.openSync(path,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    fileIo.writeSync(fd, bytes.buffer);
    fileIo.closeSync(fd);
    const stat = fileIo.statSync(path);
    return { mtimeMs: stat.mtime * 1000 };
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'writeBinarySync failed: %{public}s', JSON.stringify(e));
    throw new Error(`writeBinary: ${JSON.stringify(e)}`);
  }
}

/** Decode base64 to Uint8Array (no external dependency). */
function decodeBase64(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i]);
    const b = chars.indexOf(clean[i + 1] ?? '=');
    const c = chars.indexOf(clean[i + 2] ?? '=');
    const d = chars.indexOf(clean[i + 3] ?? '=');
    if (o < out.length) out[o++] = (a << 2) | (b >> 4);
    if (o < out.length && c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (o < out.length && d >= 0) out[o++] = ((c & 3) << 6) | d;
  }
  return out;
}

export interface ReadBinaryResult {
  base64: string;
  size: number;
  mtimeMs: number;
}

/**
 * Read raw bytes as base64 (F-18: HTML export inlines local images).
 *
 * `maxBytes` is checked against the file's size before reading, so an oversized
 * file costs a stat rather than a multi-hundred-MB string. The page treats a
 * rejected image as "not embedded" and says so in the export report.
 */
export function readBinarySync(path: string, maxBytes?: number): ReadBinaryResult {
  try {
    const stat = fileIo.statSync(path);
    if (maxBytes !== undefined && stat.size > maxBytes) {
      throw new Error(`readBinary: ${path} is larger than ${maxBytes} bytes`);
    }
    const file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
    const buf = new ArrayBuffer(stat.size);
    fileIo.readSync(file.fd, buf);
    fileIo.closeSync(file);
    return {
      base64: encodeBase64(new Uint8Array(buf)),
      size: stat.size,
      mtimeMs: stat.mtime * 1000,
    };
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'readBinarySync failed: %{public}s', JSON.stringify(e));
    throw new Error(`readBinary: ${JSON.stringify(e)}`);
  }
}

/** Encode bytes to standard-alphabet base64 (the mirror of decodeBase64). */
function encodeBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63];
    out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? chars[n & 63] : '=';
  }
  return out;
}
