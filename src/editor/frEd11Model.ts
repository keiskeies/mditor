/**
 * FR-ed-11 (M7 slice 6) — the pure half of the three sub-features:
 *
 *  1. **粘贴纯文本保持缩进**（P0 in the FR table）: `transformPastedText`.
 *  2. **行尾空格清理命令**（P2）: `trailingSpaceEdits` + its fence-aware scanner
 *     `scanFencedRanges`.
 *  3. **拖放选区**（P2）: `isExternalFileDrop` / `isInternalTextDrag` — the one
 *     classification that decides whether a drop inserts a markdown link
 *     (FR-file-13) or is handed to CodeMirror as a text / selection drag.
 *
 * Everything here is pure and runs under vitest/jsdom. The CodeMirror adapters
 * (`EditorView.clipboardInputFilter`, `EditorState.transactionFilter`,
 * `EditorView.domEventHandlers`) only feed these functions and apply their
 * output, because the real adapter never executes in jsdom (design doc §7.5
 * layering rule — same split as `outlineFollowModel`, `breadcrumbModel`,
 * `minimapModel`).
 *
 * Line endings: the Rust read path hands the editor a canonical **LF** buffer
 * and remembers the file's dominant ending to restore it on save
 * (`src-tauri/src/commands/fs.rs` L302–330), so a doc line never contains a
 * `\r`. Clipboard text does *not* get that treatment — CM6's `state.toText()`
 * splits on `\n` only, so pasting Windows text drops a literal `\r` at the end
 * of every pasted line (measured: `Text.of("a\r\nb")` produces a line whose text
 * is `"a"` and one whose text is `"\r"`). That `\r` then becomes *content*: the
 * cleanup command may delete it, search offsets disagree, and `fs.rs` L328
 * re-adds a real CRLF on save — i.e. one blank line per pasted line.
 * `normalizePastedText` is therefore part of this module's contract, not a
 * nicety.
 */

/**
 * A line break as it can appear inside clipboard text. Only these are treated
 * as breaks; anything else is content.
 *
 * `\u2028` / `\u2029` are handled (Windows apps do put them on the clipboard)
 * and are mapped to the doc's unit rather than kept, so the doc stays
 * single-unit.
 */
const RE_LINE_BREAK = /\r\n|\n\r|\r|\u0085|\u2028|\u2029/g;

/* ------------------------------------------------------------------ *
 * P2: 行尾空格清理命令
 * ------------------------------------------------------------------ */

/**
 * Trailing whitespace of one source line.
 *
 * Markdown has two incompatible meanings for spaces at the end of a line:
 *  - **hard line break** — 2+ spaces at the end of a *paragraph* line.
 *    CommonMark (and every renderer we reach through markdown-it) turns them
 *    into `<br>`, so deleting them silently changes the rendered document;
 *  - **nothing** — a 1-space run, or any run on a line that cannot produce a
 *    `<br>` (blank line, fence marker line, heading line, table row…).
 *
 * `keep` is what the command acts on: `reason` says *why* a run survives, so
 * the toast can tell the user "N protected" instead of pretending the document
 * was clean while visible spaces remain.
 */
export interface TrailingRun {
  /** offset of the first character of the run, relative to the line start */
  start: number;
  /** offset just past the run — always the line length; the run is line-final */
  end: number;
  /** the whitespace itself (spaces and/or tabs) */
  text: string;
  /** true when deleting the run would change rendering or the code's meaning */
  keep: boolean;
  /** why it survives: hard break, fenced code body, or "it is deletable" */
  reason: "hardBreak" | "fence" | "none";
}

/**
 * The CommonMark hard-line-break run of a line, or null when it has none:
 * at least two spaces, preceded by a non-space character. A backslash + newline
 * is the other hard break but carries no trailing whitespace, so it is out of
 * scope. A tab can be *part* of the run's tail but is not a hard break on its
 * own — the renderer asks for space characters — and a line that is only
 * whitespace has no content before the run, so it cannot be a break either.
 *
 * Note the run is the **whole** trailing space run, so 3+ spaces also count:
 * CommonMark consumes the last two and the rest are just spaces, therefore
 * deleting any of them removes the `<br>` all the same.
 */
export function hardBreakRun(raw: string): string | null {
  const m = /([^\s])( {2,})$/.exec(raw);
  if (!m) return null;
  const run = m[2] ?? "";
  return run.length >= 2 ? run : null;
}

/** ATX heading line (`#`, up to 3 leading spaces). Trailing spaces never mean `<br>`. */
const RE_ATX_HEAD = /^ {0,3}#{1,6}([ \t]|$)/;
/** setext underline (`===` / `---`): a heading marker line, not a paragraph */
const RE_SETEXT_MARK = /^ {0,3}(=+|-+)[ \t]*$/;
/** thematic break (`***`, `---`, `___`, separators may be spaced) */
const RE_HR = /^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})[ \t]*$/;
/** a list marker with nothing after it — an empty item, so its spaces are inert */
const RE_MARKER_ONLY = /^ {0,3}([-+*]|\d{1,9}[.)])[ \t]*$/;
/**
 * GFM table delimiter row — the **same expression** the preview block splitter
 * uses (`preview/blocks.ts` L40), copied rather than imported so that the trim
 * plan cannot disagree with the preview when the preview's own module is not
 * loadable in a model-level unit test.
 */
const RE_TABLE_SEP = /^ {0,3}\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/;

/**
 * GFM table ranges over the doc: header line, delimiter row and body rows, as
 * `[startLine, endLine]` 1-based inclusive.
 *
 * The recognition rule is the preview's, line for line (`preview/blocks.ts`
 * L191–197): a line containing `|` whose **next** line is a delimiter row opens
 * a table, and the table runs while lines contain `|` and are not blank. That
 * agreement matters: inside a table those trailing spaces are cell padding, and
 * GFM gives a 2-space run there no `<br>` meaning at all — so they must be
 * trimmed, whereas the same run on a paragraph line must not be.
 */
export function scanTableRanges(lines: readonly string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.includes("|") || i + 1 >= lines.length || !RE_TABLE_SEP.test(lines[i + 1]!)) continue;
    let j = i + 1;
    while (j < lines.length && (lines[j] ?? "").includes("|") && (lines[j] ?? "").trim() !== "") j++;
    out.push([i + 1, j]); // header .. last row (1-based, inclusive)
    i = j - 1;
  }
  return out;
}

/** true when 1-based `line` falls inside one of `ranges` */
export function inRanges(line: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [a, b] of ranges) if (line >= a && line <= b) return true;
  return false;
}

/**
 * Whether a trailing 2+-space run on this line can mean a hard line break.
 * Headings, setext markers, thematic breaks, empty list items and table rows are
 * the cases where it cannot — everything else (paragraph, list item text,
 * blockquote line) keeps the run.
 */
export function lineAllowsHardBreak(lines: readonly string[], i: number): boolean {
  const raw = lines[i] ?? "";
  if (RE_ATX_HEAD.test(raw)) return false;
  if (RE_SETEXT_MARK.test(raw)) return false;
  if (RE_HR.test(raw)) return false;
  if (RE_MARKER_ONLY.test(raw)) return false;
  return true;
}

/**
 * The per-line decisions the trim plan needs, computed in one pass over the
 * whole document so the rule can be asserted directly and the planner stays
 * linear.
 *
 * `inTable` comes from `scanTableRanges` — the preview's table rule — and
 * overrides the per-line "could be a paragraph" test. `onFenceMarker` marks the
 * ``` / ~~~ lines themselves, which are neither code nor paragraphs.
 */
export interface TrimFlag {
  insideFence: boolean;
  onFenceMarker: boolean;
  inTable: boolean;
  hardBreakAllowed: boolean;
}

export function trimFlags(lines: readonly string[], firstLine = 1): TrimFlag[] {
  const { bodies, markers } = scanFences(lines);
  const tables = scanTableRanges(lines);
  const markerSet = new Set(markers);
  const out: TrimFlag[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const n = firstLine + i;
    out[i] = {
      insideFence: inRanges(n, bodies),
      onFenceMarker: markerSet.has(n),
      inTable: inRanges(n, tables),
      hardBreakAllowed: lineAllowsHardBreak(lines, i),
    };
  }
  return out;
}

/**
 * The trailing whitespace run of one line, or null when the line has none.
 *
 * Precedence of the keep-reasons, in the order they are decided:
 *  1. `insideFence` — a **fenced code block body** line (never the marker lines;
 *     see `scanFencedRanges`). Its trailing spaces are program text: trimming
 *     changes the snippet a reader copies out, and the preview still shows them.
 *     This veto is absolute — no hard-break logic applies inside code.
 *  2. `hardBreak` — a 2+-space run that the renderer would turn into `<br>`
 *     (see `hardBreakRun` + `lineAllowsHardBreak` + `inTable`).
 *
 * VS Code's `files.trimTrailingWhitespace` keeps the same two exemptions, which
 * is the behaviour users of a Sublime-like editor expect.
 */
export function trailingRunOf(
  raw: string,
  opts: { insideFence?: boolean; onFenceMarker?: boolean; allowsHardBreak?: boolean; inTable?: boolean } = {},
): TrailingRun | null {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch !== " " && ch !== "\t") break;
    end--;
  }
  if (end === raw.length) return null;
  const text = raw.slice(end);
  if (opts.insideFence === true) {
    return { start: end, end: raw.length, text, keep: true, reason: "fence" };
  }
  if (opts.onFenceMarker === true) {
    // ```  / ~~~  with trailing spaces: dead markup, and the 2-space rule that
    // protects a paragraph's hard break must not protect a marker line.
    return { start: end, end: raw.length, text, keep: false, reason: "none" };
  }
  const hard = hardBreakRun(raw);
  // A line that is only whitespace is not a paragraph line: no `<br>` either way.
  const isHard =
    hard !== null &&
    hard === text &&
    raw.slice(0, end).trim() !== "" &&
    opts.allowsHardBreak !== false &&
    opts.inTable !== true;
  return { start: end, end: raw.length, text, keep: isHard, reason: isHard ? "hardBreak" : "none" };
}

/**
 * Fenced code block **body** ranges over the given lines, as `[startLine,
 * endLine]` 1-based inclusive, fence lines excluded.
 *
 * The open/close rule is copied from the preview block splitter
 * (`preview/blocks.ts` L87–108) so that "is this line inside a code block" has
 * exactly one meaning in the app — preview, minimap and this command must
 * agree, otherwise the editor would trim bytes the preview still shows. The
 * rules kept identical:
 *  - up to 3 leading spaces before the marker;
 *  - marker = a run of ≥3 backticks **or** ≥3 tildes;
 *  - a closing fence must use the same character, be at least as long, and carry
 *    nothing but spaces after it;
 *  - an unclosed fence runs to end-of-document;
 *  - the *opening* fence may carry an info string, hence the bare-marker check
 *    applies to the closing side only.
 *
 * `scanFences` is the same scan; this is the body-only view of it.
 */
export function scanFencedRanges(lines: readonly string[]): Array<[number, number]> {
  return scanFences(lines).bodies;
}

/**
 * Fence facts from one scan: body ranges (see `scanFencedRanges`) plus the
 * 1-based numbers of the **marker** lines themselves.
 *
 * Both are needed and they mean different things to the trim command: a body's
 * trailing whitespace is program text (never touched), while a marker line's
 * trailing whitespace is dead markup — but a 2-space run on a marker line is
 * *also* not a hard break, so it must not be protected by the hard-break rule
 * either. Keeping them as one scan is what makes the two views agree.
 */
export function scanFences(lines: readonly string[]): { bodies: Array<[number, number]>; markers: number[] } {
  const bodies: Array<[number, number]> = [];
  const markers: number[] = [];
  const RE = /^ {0,3}(```+|~~~+)/;
  let i = 0;
  while (i < lines.length) {
    const open = RE.exec(lines[i] ?? "");
    if (!open) {
      i++;
      continue;
    }
    const marker = open[1]!;
    const ch = marker[0]!;
    const minLen = marker.length;
    markers.push(i + 1);
    let j = i + 1;
    let closed = false;
    while (j < lines.length) {
      const m = RE.exec(lines[j] ?? "");
      const bare = (lines[j] ?? "").slice(m ? m[0].length : 0).trim() === "";
      if (m && m[1]![0] === ch && m[1]!.length >= minLen && bare) {
        closed = true;
        break;
      }
      j++;
    }
    const bodyEnd = closed ? j - 1 : lines.length - 1; // body excludes the closing fence
    if (bodyEnd >= i + 1) bodies.push([i + 2, bodyEnd + 1]);
    if (closed) markers.push(j + 1);
    i = j + 1;
  }
  return { bodies, markers };
}

/**
 * One deletion of trailing whitespace. `from`/`to` are absolute offsets within
 * the passed slice, matching the shape every other editor formatter in this app
 * produces (`mdFormat.ts`), so the adapter stays a one-liner.
 */
export interface TrailingEdit {
  from: number;
  to: number;
  /** characters removed — drives the toast text */
  removed: number;
  /** 1-based line number as reported through `firstLine` */
  line: number;
}

/**
 * Plan the trailing-whitespace cleanup over the given lines: which runs to
 * delete, and which runs to protect (with the count per reason, so the UI can
 * report honestly instead of claiming a document was cleaned).
 *
 * The four rules this encodes (design doc §7.2 / FR-ed-11):
 *  1. **markdown hard line breaks survive** — a 2+-space run on a paragraph line
 *     is kept, because deleting it would change what the preview renders;
 *  2. **fenced code block bodies survive** — program text is not ours to clean
 *     (the fence *marker* lines are still trimmed: they are not code);
 *  3. **table rows are trimmed** — inside a GFM table a 2-space run is cell
 *     padding with no `<br>` meaning (the preview's own table rule, L191–197);
 *  4. **a whitespace-only line is emptied entirely** — its spaces carry no
 *     meaning at all, and keeping them would leave exactly what the command
 *     exists to remove.
 *
 * Context: `firstLine` is the 1-based number of `lines[0]` in the real doc. When
 * it is not 1 (a selection-scoped call), the caller **must** supply doc-wide
 * `flags` — fence and table ranges cannot be reconstructed from a slice, and
 * guessing from a slice would let the editor trim bytes the preview still shows.
 */
export interface TrimPlan {
  edits: TrailingEdit[];
  keptHardBreaks: number;
  keptFenceRuns: number;
  removedChars: number;
}

export function trimPlan(
  lines: readonly string[],
  opts: {
    firstLine?: number;
    fenced?: ReadonlyArray<readonly [number, number]>;
    fenceMarkers?: readonly number[];
    tables?: ReadonlyArray<readonly [number, number]>;
    flags?: readonly TrimFlag[];
  } = {},
): TrimPlan {
  const firstLine = opts.firstLine ?? 1;
  const wholeDoc = firstLine === 1 || opts.flags !== undefined || opts.fenced !== undefined;
  const scanned = wholeDoc && opts.flags === undefined ? scanFences(lines) : null;
  const fences = opts.fenced ?? scanned?.bodies ?? [];
  const markerSet = new Set(opts.fenceMarkers ?? scanned?.markers ?? []);
  const tables = opts.tables ?? (wholeDoc ? scanTableRanges(lines) : []);
  const plan: TrimPlan = { edits: [], keptHardBreaks: 0, keptFenceRuns: 0, removedChars: 0 };
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const n = firstLine + i;
    const f = opts.flags?.[i];
    const run = trailingRunOf(raw, {
      insideFence: f ? f.insideFence : inRanges(n, fences),
      onFenceMarker: f ? f.onFenceMarker : markerSet.has(n),
      inTable: f ? f.inTable : inRanges(n, tables),
      allowsHardBreak: f ? f.hardBreakAllowed : lineAllowsHardBreak(lines, i),
    });
    if (run) {
      if (run.keep) {
        if (run.reason === "fence") plan.keptFenceRuns++;
        else plan.keptHardBreaks++;
      } else {
        plan.edits.push({
          from: offset + run.start,
          to: offset + run.end,
          removed: run.end - run.start,
          line: n,
        });
        plan.removedChars += run.end - run.start;
      }
    }
    offset += raw.length + 1; // the LF that joins lines in the doc
  }
  return plan;
}

/** shorthand for the adapter: only the deletions of a plan */
export function trailingSpaceEdits(
  lines: readonly string[],
  opts: Parameters<typeof trimPlan>[1] = {},
): TrailingEdit[] {
  return trimPlan(lines, opts).edits;
}

/**
 * Runs that exist but are protected (hard break / fenced code) — the reason the
 * command can report "nothing trimmed, N protected" instead of claiming a
 * document is clean while visible spaces remain.
 */
export function protectedTrailingRuns(
  lines: readonly string[],
  opts: Parameters<typeof trimPlan>[1] = {},
): number {
  const p = trimPlan(lines, opts);
  return p.keptHardBreaks + p.keptFenceRuns;
}

/** lines that *would* be trimmed — used to grey the command out when idle */
export function countTrimmableLines(lines: readonly string[], firstLine = 1): number {
  return trimPlan(lines, { firstLine }).edits.length;
}

/* ------------------------------------------------------------------ *
 * P0: 粘贴纯文本保持缩进
 * ------------------------------------------------------------------ */

/**
 * Normalize clipboard text to the doc's newline unit.
 *
 * Runs before CodeMirror's `state.toText()`, which splits on `\n` only. Without
 * it, Windows-origin text (`\r\n`) pastes a literal `\r` onto the end of each
 * line; `\n\r` (legacy Java writers), lone `\r` (classic Mac), `\u0085` and
 * `\u2028`/`\u2029` (Windows shell copies) do the same in their own way.
 */
export function normalizePastedText(text: string, lineBreak: string): string {
  const want = lineBreak === "\r\n" ? "\r\n" : "\n";
  if (
    text.indexOf("\r") < 0 &&
    text.indexOf("\u0085") < 0 &&
    text.indexOf("\u2028") < 0 &&
    text.indexOf("\u2029") < 0
  ) {
    return text; // already single-unit LF: the common case, no copy
  }
  return text.replace(RE_LINE_BREAK, want);
}

/** leading spaces/tabs of a line (the unit itself is returned, not a count) */
export function leadingWhitespaceOf(s: string): string {
  let n = 0;
  while (n < s.length && (s[n] === " " || s[n] === "\t")) n++;
  return s.slice(0, n);
}

/**
 * Column width of a tab in the paste-indent arithmetic.
 *
 * This is a **shared** constant, not a private one: `kernel.ts` pins
 * `EditorState.tabSize.of(TAB_COLUMNS)` (the facet `indentOnInput` indents by),
 * so a snippet re-indented on paste and the auto-indent that follows a newline
 * measure a tab identically. `minimapModel.indentCells` already assumes the same
 * width ("a tab is 4 cells, like the editor"), which the pinned facet is what
 * makes that assumption true rather than a coincidence.
 */
export const TAB_COLUMNS = 4;

/** column width of an indent run: a tab is one tab stop, spaces are one column */
function indentWidth(ws: string, tabSize: number = TAB_COLUMNS): number {
  let w = 0;
  for (const ch of ws) w += ch === "\t" ? tabSize : 1;
  return w;
}

/**
 * The indent to re-add to pasted continuation lines: the leading whitespace of
 * the line the insertion starts on. The line's prefix — not the caret column —
 * is the block depth the snippet should join, which is what every editor with a
 * paste-indentation feature uses (Sublime Text, VS Code).
 */
export function caretIndentOf(lineText: string): string {
  return leadingWhitespaceOf(lineText);
}

/**
 * Re-indent the continuation lines of pasted text so the block lines up with the
 * caret line's indentation, keeping the block's internal structure rigid.
 *
 * Without it, a snippet lifted out of an indented context keeps its *absolute*
 * indentation and lands too deep:
 *
 *     - item                     - item
 *         def foo():     ==>         def foo():        <- 12 columns deep in a
 *             return 1                   return 1         list that asked for 2
 *
 * The rule (Sublime Text / VS Code paste-indentation):
 *  - the **minimum** indent (in columns) over the block's non-blank lines is the
 *    snippet's baseline; subtract it so the block moves as a unit;
 *  - add the caret line's indent to every continuation line — the first pasted
 *    line is inserted *at* the caret, i.e. already after that indent, so it must
 *    not receive it twice;
 *  - a whitespace-only line becomes empty (its spaces are pure noise, and they
 *    are exactly what the cleanup half of this FR removes);
 *  - the snippet's own tab/space unit is preserved; if a tab overshoots the
 *    baseline, the overshoot comes back as spaces so the line keeps its relative
 *    column depth instead of losing alignment.
 *
 * Deliberately untouched: single-line pastes (no continuation lines exist) and a
 * block whose baseline is 0 with nothing to strip *and* no caret indent.
 */
export function indentContinuationLines(pasted: string, caretIndent: string, tabSize: number = TAB_COLUMNS): string {
  if (pasted.indexOf("\n") < 0) return pasted;
  const lines = pasted.split("\n");
  if (lines.length <= 1) return pasted;

  let min = Number.POSITIVE_INFINITY;
  for (const raw of lines) {
    if (raw.trim() === "") continue;
    const w = indentWidth(leadingWhitespaceOf(raw), tabSize);
    if (w < min) min = w;
  }
  if (!Number.isFinite(min)) min = 0; // every line blank / empty paste

  const out: string[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trim() === "") {
      out[i] = "";
      continue;
    }
    const ws = leadingWhitespaceOf(raw);
    let strip = 0;
    let used = 0;
    while (strip < ws.length && used < min) {
      const w = indentWidth(ws[strip]!, tabSize);
      strip++;
      used += w; // consume the char that reaches or overshoots the baseline
    }
    const fudge = used > min ? " ".repeat(used - min) : "";
    const rest = ws.slice(strip) + fudge + raw.slice(ws.length);
    out[i] = i === 0 ? rest : caretIndent + rest;
  }
  return out.join("\n");
}

/**
 * Cap on the clipboard payload this filter will re-indent. A 50 MB paste would
 * run two `split("\n")` passes synchronously on the paste path, which is not
 * allowed by the §7.5 input-latency budget.
 */
export const CLIPBOARD_FILTER_LIMIT = 4_000_000;

/** whether this much text may be re-indented synchronously on the paste path */
export function mayReindent(len: number): boolean {
  return len <= CLIPBOARD_FILTER_LIMIT;
}

/** what the adapter knows at filter time; kept flat so the rule is testable */
export interface PasteContext {
  /** text of the line the insertion starts on */
  lineText: string;
  /** the doc's lineBreak (`\n` for this app — see the file header) */
  lineBreak?: string;
  /** number of selections; >1 means CodeMirror needs a line-per-selection paste */
  selections?: number;
  /** column width of a tab — the adapter passes `state.tabSize`, see TAB_COLUMNS */
  tabSize?: number;
  /** override for the size cap, tests only */
  limit?: number;
}

/**
 * The whole paste/drop transform, in one pure function — this is what
 * `EditorView.clipboardInputFilter.of((text, state) => transformPastedText(text, ctxOf(state)))`
 * calls; the hook covers paste *and* text drop, so one seam serves both
 * (design doc §7.2, ruling 36).
 *
 * Two constraints the chain must respect:
 *  - **multi-selection paste**: CodeMirror splits the incoming text on newlines
 *    and needs one line per selection. `indentContinuationLines` is
 *    line-count-preserving by construction, but one caret indent cannot be
 *    correct for several caret lines at once, so with more than one selection
 *    only the line-ending normalization runs.
 *  - **size cap**: above `limit`, the formatting step is skipped; the
 *    correctness step (single-unit line endings) always runs, since it is one
 *    regex pass and a stray `\r` is a data bug, not a formatting preference.
 */
export function transformPastedText(text: string, ctx: PasteContext): string {
  const normalized = normalizePastedText(text, ctx.lineBreak ?? "\n");
  if ((ctx.selections ?? 1) > 1) return normalized;
  const limit = ctx.limit ?? CLIPBOARD_FILTER_LIMIT;
  if (normalized.length > limit) return normalized;
  return indentContinuationLines(normalized, caretIndentOf(ctx.lineText), ctx.tabSize ?? TAB_COLUMNS);
}

/* ------------------------------------------------------------------ *
 * P2: 拖放选区 — classification only; the drag itself is CodeMirror's
 * ------------------------------------------------------------------ */

/**
 * Private transfer type for a **tab** drag (FR-tab-01 拖拽换序, B63).
 *
 * The tab strip must not put `text/plain` on its transfer: the app's window-level
 * drop handler classifies a drop by its types, and a text payload would make a tab
 * drag look like an editor content drag (and CodeMirror would happily insert the
 * tab id into the document). A private type is also what lets the tab strip ignore
 * an *external* drag without inspecting any payload — `DataTransfer.types` is the
 * only part of a drag readable before the drop is actually performed.
 */
export const TAB_DRAG_TYPE = "application/x-mditor-tab";

/** true when the drag was started by the tab strip */
export function isTabDrag(types: Iterable<string>): boolean {
  for (const t of types) if (t === TAB_DRAG_TYPE) return true;
  return false;
}

/**
 * Whether a drop should be read as **external file(s)** (→ FR-file-13: insert a
 * markdown link / open a workspace) rather than as text.
 *
 * `DataTransfer.types` is the only part of a drop readable without user
 * activation, so it is the only honest input. `Files` (Tauri's native drag-drop
 * payload, and any OS file drag) wins over `text/plain`: on Windows a dragged
 * file also carries its path as text, and checking text first would paste a raw
 * path where a markdown link was asked for.
 */
export function isExternalFileDrop(types: Iterable<string>): boolean {
  for (const t of types) {
    if (t === "Files") return true;
    if (t === "application/x-tauri-file-drop") return true;
    if (t === "text/uri-list") return true;
  }
  return false;
}

/**
 * Whether CodeMirror may treat the drag as *its own* content drag — i.e. an
 * in-editor selection move/copy, which is the FR-ed-11 拖放选区 behaviour. An
 * external drag (files/uri-list) is never ours, and a drag with no `text/plain`
 * would drop nothing.
 */
export function isInternalTextDrag(types: Iterable<string>): boolean {
  let hasText = false;
  for (const t of types) {
    if (t === "text/plain") hasText = true;
    else if (t === "Files" || t === "application/x-tauri-file-drop" || t === "text/uri-list") return false;
  }
  return hasText;
}

/** image extensions that become `![](...)` rather than `[](...)` when dropped */
export const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"]);

/** true when `path` (any separator) should be inserted as an image link */
export function isImagePath(path: string): boolean {
  const base = path.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXT.has(base.slice(dot + 1).toLowerCase());
}

/**
 * Markdown link text for a dropped file, per FR-file-13 (「拖文件到编辑器插入
 * 链接」). Pure so the *shape* is testable even though the drop event is not.
 * `()` and spaces in a destination are escaped; the label drops the extension.
 */
export function dropLinkFor(name: string, relPath: string, isImage: boolean): string {
  const esc = (s: string) => s.replace(/[()\s]/g, (c) => (c === " " ? "%20" : "\\" + c));
  const label = name.replace(/\.[A-Za-z0-9]+$/, "");
  return isImage ? `![${label}](${esc(relPath)})` : `[${label}](${esc(relPath)})`;
}
