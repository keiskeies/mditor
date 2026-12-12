/**
 * Table shape model for the C-10 table commands (design doc §5.6).
 *
 * A GFM table is a run of consecutive pipe-leading lines (delimiter row
 * included) that *renders* as one table. This module answers the two questions
 * every C-10 command needs — 「where does the table start/end」 and 「how many
 * cells does each row have」 — with the SAME cell-boundary rule the existing
 * `mdFormat.cellBorders` uses (`\` escapes a pipe), so the new commands and the
 * Tab navigation cannot disagree about what a row is.
 *
 * The delimiter row is looked up by *shape* (a line whose cells are all dashes /
 * `:`-wrapped dashes — the `^-+:?$` GFM sanity rule), not by position: the spec
 * template puts it second, but a hand-typed table can place a delimited row
 * anywhere a table is still valid, and column count/alignment are read off
 * whichever row is the delimiter.
 */
import { EditorState } from "@codemirror/state";

export interface TableModel {
  /** 1-based first line of the table (caret line's contiguous pipe-run). */
  firstLine: number;
  /** 1-based last line of the table (inclusive). */
  lastLine: number;
  /** 1-based line of the delimiter row, or -1 when the run has none. */
  delimLine: number;
  /** 1-based line the caret sits on (starts the lookup). */
  caretLine: number;
  /** cell count of the caret row (via `cellBorders`); 0 off a table row. */
  caretRowCols: number;
  /** cell count of the delimiter row; 0 when there is no delimiter row. */
  delimCols: number;
}

/**
 * The one escaping rule both `mdFormat.cellBorders` and this module honor:
 * a `|` preceded by a backslash is content, not a separator. `cellBorders`
 * enforces it by skipping a character after each `\`; no regex is needed.
 */
export function cellBorders(state: EditorState, lineNo: number): number[] | null {
  const line = state.doc.line(lineNo);
  if (!/^\s*\|/.test(line.text)) return null; // a GFM table row starts with a pipe
  const out: number[] = [];
  for (let i = 0; i < line.text.length; i++) {
    const ch = line.text[i];
    if (ch === "\\") {
      i++; // escaped pipe inside a cell
    } else if (ch === "|") {
      out.push(line.from + i);
    }
  }
  return out.length >= 2 ? out : null;
}

/** A delimiter cell is dashes with optional `:` alignment markers. */
const DELIM_RE = /^:?-+:?$/;

/** Is this whole row a GFM delimiter row (`| --- |` / `|:---|---:|` / …)? */
export function isDelimiterRow(state: EditorState, lineNo: number): boolean {
  const borders = cellBorders(state, lineNo);
  if (!borders) return false;
  const line = state.doc.line(lineNo);
  // cells = text between the pipe positions
  for (let i = 0; i < borders.length - 1; i++) {
    const a = borders[i]! + 1;
    const b = borders[i + 1]!;
    const cell = line.text.slice(a - line.from, b - line.from).trim();
    if (!DELIM_RE.test(cell)) return false;
  }
  return true;
}

/** cell index (0-based) the caret is inside on this row — same rule `moveTableCell` uses */
export function cellIndexAt(borders: number[], head: number): number {
  let cell = 0;
  for (let i = 0; i < borders.length - 1; i++) {
    const end = borders[i + 1];
    if (end !== undefined && head > end) cell = i + 1;
    else break;
  }
  return cell;
}

/**
 * The table the caret's line belongs to.
 *
 * Boundaries: a table is the *contiguous* run of lines around the caret line,
 * every one of which `cellBorders` accepts, with a blank line or a non-table
 * line cutting the run. There is no "explicit table start" marker in GFM — the
 * header row is just the first such line — so the run itself is the table.
 */
export function tableAt(state: EditorState, lineNo: number): TableModel | null {
  if (!cellBorders(state, lineNo)) return null;
  let firstLine = lineNo;
  while (firstLine > 1 && cellBorders(state, firstLine - 1)) firstLine--;
  let lastLine = lineNo;
  while (lastLine < state.doc.lines && cellBorders(state, lastLine + 1)) lastLine++;
  let delimLine = -1;
  for (let n = firstLine; n <= lastLine; n++) {
    if (isDelimiterRow(state, n)) {
      delimLine = n;
      break;
    }
  }
  const caretRowCols = (cellBorders(state, lineNo)?.length ?? 1) - 1;
  const delimCols = delimLine >= 0 ? (cellBorders(state, delimLine)!.length) - 1 : 0;
  return { firstLine, lastLine, delimLine, caretLine: lineNo, caretRowCols, delimCols };
}

/** the alignment a delimiter cell declares (`---`/`:---`→left, `:---:`→center, `---:`→right) */
export function cellAlign(marker: string): "left" | "center" | "right" | null {
  const t = marker.trim();
  if (!/^:?-+:?$/.test(t)) return null;
  if (t.endsWith(":")) return t.startsWith(":") ? "center" : "right";
  // plain dashes are GFM default-left too (`:---` is the explicit spelling,
  // both render `text-align:left`; markdown-it treats them identically)
  return "left";
}
