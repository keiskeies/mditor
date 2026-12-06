/**
 * Pure in-memory workspace search (FR-search-04).
 *
 * This is the *reference* implementation of the match/preview semantics; the
 * Rust scanner in src-tauri/src/commands/search.rs is its production twin over
 * a real filesystem. Both are pinned by the same assertions (tests/m6-search.
 * test.ts mirrors the Rust tests) so in-doc, web-dev and native results agree.
 *
 * Contract (Appendix C, frozen):
 *  - `line` is 1-based, `col` is the 0-based *character* column of the match
 *    within the line;
 *  - `preview` is a <= 240-char window centered on the match, and
 *    `matchStart`/`matchLen` address into that window;
 *  - CRLF is normalized to LF before matching (matches the editor buffer).
 */
import { matchAll, type FindFlags } from "./matchAll.js";
import { buildGlobSet, globAllows, type CompiledGlob } from "./glob.js";
import { charLength, sliceChars } from "./utf16.js";

export interface VFile {
  /** workspace-relative, '/' separated, no leading slash */
  rel: string;
  text: string;
}

export interface ScanHit {
  file: string;
  line: number;
  col: number;
  preview: string;
  matchStart: number;
  matchLen: number;
}

export const PREVIEW_MAX_CHARS = 240;
export const DEFAULT_MAX_HITS = 10_000;

/** Mirror of Rust `preview_window`: 240-*char* window centered on the match.
 *  `matchStart` is returned in char units — the same units the Rust side emits
 *  (see search.rs), so the panel can render either source identically. */
export function previewWindow(line: string, charStart: number, charLen: number): { preview: string; matchStart: number } {
  const totalChars = charLength(line);
  if (totalChars <= PREVIEW_MAX_CHARS) {
    return { preview: line, matchStart: charStart };
  }
  const half = Math.floor((PREVIEW_MAX_CHARS - charLen) / 2);
  let start = Math.max(0, charStart - half);
  const end = Math.min(totalChars, start + PREVIEW_MAX_CHARS);
  if (end - start < PREVIEW_MAX_CHARS) start = Math.max(0, end - PREVIEW_MAX_CHARS);
  return { preview: sliceChars(line, start, end), matchStart: charStart - start };
}

/**
 * Scan one file's text, LINE BY LINE — the exact structure of Rust
 * `search_text` (split('\n'), strip a trailing '\r', match each line
 * independently). Consequences, shared by both engines:
 *  - `^`/`$` anchor per line, `.` never crosses a line, and a literal `\n` in
 *    the pattern can never match (find-in-files is line-based, like Sublime);
 *  - `col` / `matchStart` / `matchLen` are CHAR units (Appendix C).
 */
export function scanText(
  file: string,
  text: string,
  pattern: string,
  flags: FindFlags,
  maxHits: number,
  already: number,
): { hits: ScanHit[]; truncated: boolean; error?: string } {
  const lines = text.split("\n");
  const hits: ScanHit[] = [];
  let truncated = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const lineText = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const r = matchAll(lineText, pattern, flags, DEFAULT_MAX_HITS);
    if (r.error) return { hits: [], truncated: false, error: r.error };
    for (const span of r.spans) {
      if (already + hits.length >= maxHits) {
        truncated = true;
        return { hits, truncated };
      }
      const col = utf16ToCharLocal(lineText, span.start);
      const len = utf16ToCharLocal(lineText, span.end) - col;
      const { preview, matchStart } = previewWindow(lineText, col, len);
      hits.push({ file, line: i + 1, col, preview, matchStart, matchLen: len });
    }
  }
  return { hits, truncated };
}

function utf16ToCharLocal(s: string, utf16Idx: number): number {
  return charLength(s, Math.min(utf16Idx, s.length));
}

export interface ScanOptions {
  query: string;
  flags: FindFlags;
  include?: string;
  exclude?: string;
  maxHits?: number;
  /** called per file; return false to stop early (cancel) */
  onFile?(rel: string): boolean;
}

export interface ScanResult {
  hits: ScanHit[];
  filesScanned: number;
  truncated: boolean;
  cancelled: boolean;
  error?: string;
}

/** Ignore dirs (Rust `IGNORE_DIRS` parity, minus VCS metadata handled by ignore). */
export const IGNORE_DIRS = new Set([
  ".git", ".svn", ".hg", "node_modules", "target", "dist", "build", "out", "__pycache__",
  ".venv", "venv", ".idea", ".vscode", ".next", ".nuxt", "vendor", "Library", "AppData",
]);

export function relIgnored(rel: string): boolean {
  return rel.split("/").some((seg) => IGNORE_DIRS.has(seg));
}

/**
 * Scan a set of virtual files. `relIgnored` is applied here (not by callers)
 * so web/dev results match the Rust walker's dir pruning.
 */
export function scanFiles(files: VFile[], opts: ScanOptions): ScanResult {
  const maxHits = opts.maxHits ?? DEFAULT_MAX_HITS;
  const inc: CompiledGlob[] = buildGlobSet(opts.include ?? "");
  const exc: CompiledGlob[] = buildGlobSet(opts.exclude ?? "");
  const hits: ScanHit[] = [];
  let filesScanned = 0;
  let truncated = false;
  let cancelled = false;
  for (const f of files) {
    if (relIgnored(f.rel)) continue;
    // Rust order: every candidate file counts, cancel is checked, THEN globs
    filesScanned++;
    if (opts.onFile && opts.onFile(f.rel) === false) {
      cancelled = true;
      break;
    }
    if (!globAllows(inc, exc, f.rel)) continue;
    const r = scanText(f.rel, f.text.replace(/\r\n/g, "\n"), opts.query, opts.flags, maxHits, hits.length);
    if (r.error) return { hits: [], filesScanned, truncated: false, cancelled: false, error: r.error };
    hits.push(...r.hits);
    if (r.truncated) {
      truncated = true;
      break;
    }
  }
  return { hits, filesScanned, truncated, cancelled };
}
