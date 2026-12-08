/**
 * 《03》 §5.5 R-05 / 裁决 50: cross-file replace — the PURE planner.
 *
 * No IO, no Date.now, no store access. The adapter (`src/search/applyReplace.ts`)
 * reads the planned files, recomputes with this same module against the bytes on
 * disk, writes, and reports; this module only decides *who* gets touched and
 * with *what expectation*.
 *
 * 裁决 50 rule 1 — only files present in the current search-result set are ever
 * planned. Rule 2 — a file open with unsaved changes is skipped (its buffer, not
 * the disk file, holds the user's edits; replacing on disk would strand them).
 * Rule 3 — a file with a live FR-file-09 conflict is skipped.
 *
 * Counting: `planReplace` groups the hits (the panel preview count), but the
 * guarantee 「面板数字 == 实际写入数」 comes from `countFile` — the same
 * `computeReplaceAll` the in-doc replace-all dispatches (doc rule 5: regex
 * `$1/$&/$$` identical to in-doc replace). The adapter calls `countFile` on the
 * bytes it just read and treats a divergence as stale-on-disk (skip), so the
 * number confirmed is exactly the number written.
 */
import { computeReplaceAll, type FindFlags } from "./matchAll.js";
import type { SearchHit } from "../bridge/index.js";

/** Cap mirrored from matchAll's engine cap so plan / adapter / in-doc agree. */
export const REPLACE_CAP = 10_000;

export interface PlanInput {
  results: SearchHit[];
  pattern: string;
  replacement: string;
  flags: FindFlags;
  /** open tabs with unsaved edits (FR-file-09 sibling guard, 裁决 50 rule 2) */
  openDirtyPaths: ReadonlySet<string>;
  /** files with a live disk-change conflict banner (rule 3) */
  conflictedPaths: ReadonlySet<string>;
}

export interface PlanFile {
  path: string;
  count: number;
}

export type SkipReason = "dirty" | "conflict" | "unreachable";

export interface PlanSkip {
  path: string;
  reason: SkipReason;
}

export interface ReplacePlan {
  apply: PlanFile[];
  skipped: PlanSkip[];
  total: number;
  /** regex mode and the pattern does not compile — run nothing, say so */
  error?: string;
}

/**
 * Group current search results per file, in first-seen order (the panel's
 * display order), then drop the guarded files with an honest reason label.
 * `count` here is the hit-group size: a preview. The adapter verifies it with
 * `countFile` before writing (see header).
 */
export function planReplace(input: PlanInput): ReplacePlan {
  // The regex is compiled once, before anybody is asked to confirm. A pattern
  // that does not compile is a typo in the box, not a per-file outcome: running
  // it would produce a report that names an arbitrary file as the failure.
  // Counting an empty string is the cheapest way to compile it through the same
  // matcher the writes will use (`buildRegExp` is not exported on purpose).
  const probe = countFile("", input.pattern, input.replacement, input.flags);
  if (probe.error) return { apply: [], skipped: [], total: 0, error: probe.error };

  const order: string[] = [];
  const perFile = new Map<string, number>();
  for (const h of input.results) {
    const n = perFile.get(h.file);
    if (n === undefined) {
      order.push(h.file);
      perFile.set(h.file, 1);
    } else perFile.set(h.file, n + 1);
  }
  const apply: PlanFile[] = [];
  const skipped: PlanSkip[] = [];
  let total = 0;
  for (const path of order) {
    if (input.openDirtyPaths.has(path)) {
      skipped.push({ path, reason: "dirty" });
      continue;
    }
    if (input.conflictedPaths.has(path)) {
      skipped.push({ path, reason: "conflict" });
      continue;
    }
    const count = perFile.get(path)!;
    apply.push({ path, count });
    total += count;
  }
  return { apply, skipped, total };
}

export interface FileCount {
  count: number;
  truncated: boolean;
  error?: string;
}

/**
 * The authoritative per-file count: run the IN-DOC matcher (`computeReplaceAll`)
 * over the bridge's normalized LF text. Same regex, same whole-word filter, same
 * `$`-expansion — the doc rule-5 equality is by construction, not by test.
 *
 * Deliberate divergence, documented: the find-in-files scanner is line-based
 * (scanText/Rust split on '\n', `.` never crosses a line, `$` never sees the
 * next line), while in-doc replace runs over the whole text with `gm`
 * (matchAll.ts header). A pattern like `a$` at the true EOF therefore counts
 * identically (a lone trailing `\n` cannot complete `a$` before it), but for an
 * exotic multi-line-spanning pattern the counts can differ. The in-doc matcher
 * is the authority (裁决 50 rule 5), so the adapter reports *its* number — the
 * preview can only ever over-promise on patterns the editor itself would match
 * more widely, never under-report what got written.
 *
 * `text` must be the bridge's LF-normalized read (`readFile().text`); CRLF is
 * normalized before scanning by both search engines too (scanFiles.ts header),
 * so plan, verify and write all agree on the same text shape.
 */
export function countFile(
  text: string,
  pattern: string,
  replacement: string,
  flags: FindFlags,
): FileCount {
  const r = computeReplaceAll(text, pattern, replacement, flags, REPLACE_CAP);
  return r.error ? { count: 0, truncated: false, error: r.error } : { count: r.count, truncated: r.truncated };
}

/**
 * Apply the verified change list to the text (high-utf16 first, non-overlapping).
 *
 * `count` is `changes.length`, deliberately not `computeReplaceAll`'s tally: when
 * the cap bites, the engine has already counted the match it refused to queue, so
 * the tally is one larger than what gets written. This function reports *what it
 * wrote* — 「已在 12 个文件替换 N 处」 is a promise about bytes, and `countFile`
 * stays the place that reports matches-seen for the stale check.
 */
export function applyReplaceText(
  text: string,
  pattern: string,
  replacement: string,
  flags: FindFlags,
): { text: string; count: number; truncated: boolean; error?: string } {
  const r = computeReplaceAll(text, pattern, replacement, flags, REPLACE_CAP);
  if (r.error) return { text, count: 0, truncated: false, error: r.error };
  let out = text;
  for (let i = r.changes.length - 1; i >= 0; i--) {
    const c = r.changes[i]!;
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  }
  return { text: out, count: r.changes.length, truncated: r.truncated };
}
