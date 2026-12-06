/**
 * Pure find/replace engine (M6, FR-search-01/02, design doc §4.5 + §7.3).
 *
 * Deliberately free of CodeMirror types: it works on a plain string (the
 * document text) and produces `{start,end}` spans plus replacement strings, so
 * every semantic is unit-testable here — this is the module the M6 gate's
 * 「matchAll/repl 单测 40 例」 targets. The editor layer maps spans onto
 * EditorChanges and decorations.
 *
 * Conventions (pinned by tests, and mirrored by the Rust scanner in
 * src-tauri/src/commands/search.rs so in-doc and global results agree):
 *  - spans are UTF-16 code-unit offsets, the same units CodeMirror uses;
 *  - whole-word is a Unicode boundary *post-filter* (letters/digits/underscore
 *    are word chars, so 「中」 inside 「中文」 has no whole-word match). It is
 *    not baked into the pattern: `\p{...}` lookarounds would force the `u`
 *    flag onto user regexes and reject patterns that are valid without it;
 *  - regex mode compiles with `gm` (+`i` unless case-sensitive) but not `s`:
 *    `.` never crosses a line, while `^`/`$` anchor to *line* boundaries —
 *    Sublime/VS Code find behavior (their find bars are line-based too);
 *  - zero-length matches are skipped (no infinite loop, and a zero-width
 *    replace would insert text at every position);
 *  - match lists are capped (`cap`, default 10_000) with a `truncated` flag;
 *  - replacement expansion follows `$&`, `$0`, `$1`..`$99`, `$<name>`, `$$`;
 *    group numbers that don't exist stay literal. In literal (non-regex) mode
 *    `$` is plain text.
 */

export interface FindFlags {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface Span {
  start: number;
  end: number;
}

export interface MatchResult {
  spans: Span[];
  total: number;
  truncated: boolean;
  /** set when regex mode failed to compile */
  error?: string;
}

export const DEFAULT_CAP = 10_000;

/** Word chars: Unicode alphanumerics + `_` (mirrors Rust `is_word_char`). */
export function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}_]/u.test(ch);
}

/** Unicode-aware whole-word boundary test around a matched span. */
export function boundaryOk(text: string, start: number, end: number): boolean {
  return !(isWordChar(text[start - 1]) || isWordChar(text[end]));
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build the global RegExp for a query; null when regex mode is on and the
 * pattern is invalid. No `u` flag on purpose (pattern compatibility parity
 * with Sublime/VS Code).
 */
export function buildRegExp(pattern: string, flags: FindFlags): RegExp | null {
  if (!pattern) return null;
  const source = flags.regex ? pattern : escapeRegExp(pattern);
  try {
    // `m` so ^/$ anchor per line (the Rust scanner is per-line too — see
    // search_text). No `s`: `.` stays line-local. No `u`: pattern-compat.
    return new RegExp(source, `gm${flags.caseSensitive ? "" : "i"}`);
  } catch {
    return null;
  }
}

/** All non-zero-length, boundary-filtered matches of `re`, capped at `cap`. */
export function scanSpans(
  text: string,
  re: RegExp,
  wholeWord: boolean,
  cap: number = DEFAULT_CAP,
): { spans: Span[]; total: number; truncated: boolean } {
  const spans: Span[] = [];
  let total = 0;
  let truncated = false;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex = m.index + 1; // skip zero-length, guarantee progress
      continue;
    }
    const end = m.index + m[0].length;
    if (wholeWord && !boundaryOk(text, m.index, end)) continue;
    total++;
    if (spans.length < cap) spans.push({ start: m.index, end });
    else truncated = true;
    if (truncated && total >= cap + 1) break; // one past the cap: flag only
  }
  return { spans, total, truncated };
}

/** One-shot compile + scan (the find bar calls it per query/doc change). */
export function matchAll(
  text: string,
  pattern: string,
  flags: FindFlags,
  cap: number = DEFAULT_CAP,
): MatchResult {
  if (!pattern) return { spans: [], total: 0, truncated: false };
  const re = buildRegExp(pattern, flags);
  if (!re) {
    return { spans: [], total: 0, truncated: false, error: `Invalid regular expression: ${pattern}` };
  }
  const { spans, total, truncated } = scanSpans(text, re, flags.wholeWord, cap);
  return { spans, total, truncated };
}

/** Index of the first span at/after `pos`, wrapping to 0 past the end. */
export function nextIndex(spans: Span[], pos: number): number {
  if (!spans.length) return -1;
  for (let i = 0; i < spans.length; i++) {
    if (spans[i]!.start >= pos) return i;
  }
  return 0;
}

/** Index of the last span at/before `pos`, wrapping to the last one before all. */
export function prevIndex(spans: Span[], pos: number): number {
  if (!spans.length) return -1;
  for (let i = spans.length - 1; i >= 0; i--) {
    if (spans[i]!.start <= pos) return i;
  }
  return spans.length - 1;
}

/** Span index containing/at `caret` (edges included), else -1. */
export function activeIndex(spans: Span[], caret: number): number {
  for (let i = 0; i < spans.length; i++) {
    if (spans[i]!.start <= caret && caret <= spans[i]!.end) return i;
  }
  return -1;
}

/**
 * Expand a replacement for one regex match: `$$`, `$&`, `$0`, `$1`..`$99`,
 * `$<name>`; missing groups expand to empty, group numbers beyond the pattern
 * stay literal (JS `String.replace` behavior). Literal mode returns the
 * replacement untouched (`$` is not special).
 */
export function expandReplacement(
  repl: string,
  match: RegExpExecArray,
  regexMode: boolean,
): string {
  if (!regexMode) return repl;
  const named = (match as RegExpExecArray & { groups?: Record<string, string> }).groups ?? null;
  let out = "";
  for (let i = 0; i < repl.length; i++) {
    if (repl[i] !== "$") {
      out += repl[i];
      continue;
    }
    const n = repl[i + 1];
    if (n === undefined) {
      out += "$";
      continue;
    }
    if (n === "$") {
      out += "$";
      i++;
      continue;
    }
    if (n === "&" || n === "0") {
      out += match[0];
      i++;
      continue;
    }
    if (n === "<") {
      const close = repl.indexOf(">", i + 2);
      if (close > i + 2) {
        const v = named ? named[repl.slice(i + 2, close)] : undefined;
        out += v ?? "";
        i = close;
        continue;
      }
      out += "$";
      continue;
    }
    if (n >= "1" && n <= "9") {
      let numStr = n;
      const nn = repl[i + 2];
      if (nn !== undefined && nn >= "0" && nn <= "9") numStr = n + nn; // $10 semantics
      const num = parseInt(numStr, 10);
      if (num < match.length) {
        out += match[num] ?? "";
      } else {
        out += `$${numStr}`;
      }
      i += numStr.length;
      continue;
    }
    out += "$"; // `$x` — not a reference form
  }
  return out;
}

/** Walk to the n-th (filtered) match of `re` in `text`. */
export function nthMatch(re: RegExp, text: string, n: number, wholeWord: boolean): RegExpExecArray | null {
  re.lastIndex = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex = m.index + 1;
      continue;
    }
    if (wholeWord && !boundaryOk(text, m.index, m.index + m[0].length)) continue;
    if (i === n) return m;
    i++;
  }
  return null;
}

export interface ReplaceChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * Change list for "replace all". The caller dispatches it as ONE transaction
 * (single undo step) and must clear/refresh the match list afterwards.
 */
export function computeReplaceAll(
  text: string,
  pattern: string,
  replacement: string,
  flags: FindFlags,
  cap: number = DEFAULT_CAP,
): { changes: ReplaceChange[]; count: number; truncated: boolean; error?: string } {
  if (!pattern) return { changes: [], count: 0, truncated: false };
  const re = buildRegExp(pattern, flags);
  if (!re) return { changes: [], count: 0, truncated: false, error: `Invalid regular expression: ${pattern}` };
  const changes: ReplaceChange[] = [];
  let count = 0;
  let truncated = false;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex = m.index + 1;
      continue;
    }
    const end = m.index + m[0].length;
    if (flags.wholeWord && !boundaryOk(text, m.index, end)) continue;
    count++;
    if (changes.length >= cap) {
      truncated = true;
      break;
    }
    changes.push({ from: m.index, to: end, insert: expandReplacement(replacement, m, flags.regex) });
  }
  return { changes, count, truncated };
}

/** The change for the match at `index` (replace-one), or null if out of range. */
export function computeReplaceOne(
  text: string,
  pattern: string,
  replacement: string,
  flags: FindFlags,
  index: number,
): ReplaceChange | null {
  if (!pattern || index < 0) return null;
  const re = buildRegExp(pattern, flags);
  if (!re) return null;
  const m = nthMatch(re, text, index, flags.wholeWord);
  if (!m) return null;
  return { from: m.index, to: m.index + m[0].length, insert: expandReplacement(replacement, m, flags.regex) };
}
