/**
 * Markdown formatting commands as PURE state→changes functions
 * (design doc §7.1 editor/mdFormat.ts). Unit-testable without DOM.
 */
import { EditorState, type TransactionSpec } from "@codemirror/state";

import { trimFlags, trimPlan } from "./frEd11Model.js";
import {
  tableAt,
  cellBorders,
  cellIndexAt,
  cellAlign,
  type TableModel,
} from "./mdTableModel.js";

/** toggle a symmetric inline marker (bold/italic/code) around selection */
export function toggleMarker(state: EditorState, marker: string): TransactionSpec | null {
  const sel = state.selection.main;
  const { from, to } = sel;

  // 1) selection itself is wrapped → unwrap inner content
  const inner = state.sliceDoc(from, to);
  if (
    to - from >= marker.length * 2 &&
    inner.startsWith(marker) &&
    inner.endsWith(marker)
  ) {
    const content = inner.slice(marker.length, inner.length - marker.length);
    return {
      changes: { from, to, insert: content },
      selection: { anchor: from, head: from + content.length },
    };
  }

  // 2) markers sit just outside an empty-ish selection → expand & unwrap
  const before = state.sliceDoc(Math.max(0, from - marker.length), from);
  const after = state.sliceDoc(to, Math.min(state.doc.length, to + marker.length));
  if (before === marker && after === marker) {
    return {
      changes: [
        { from: to, to: to + marker.length },
        { from: from - marker.length, to: from },
      ],
      selection: { anchor: from - marker.length, head: to - marker.length },
    };
  }

  // 3) nothing selected but cursor is right after a wrapped run → unwrap it
  if (from === to) {
    const wordRange = wordAround(state, from);
    const wText = state.sliceDoc(wordRange.from, wordRange.to);
    if (
      wText.length >= marker.length * 2 &&
      wText.startsWith(marker) &&
      wText.endsWith(marker)
    ) {
      const content = wText.slice(marker.length, wText.length - marker.length);
      return {
        changes: { from: wordRange.from, to: wordRange.to, insert: content },
        selection: { anchor: wordRange.from + content.length },
      };
    }
  }

  // 4) wrap (selection, or the word at the caret if the selection is empty)
  const target =
    from === to ? wordAround(state, from) : { from, to };
  const text = state.sliceDoc(target.from, target.to);
  return {
    changes: {
      from: target.from,
      to: target.to,
      insert: marker + text + marker,
    },
    selection: {
      anchor: target.from + marker.length,
      head: target.to + marker.length,
    },
  };
}

function wordAround(state: EditorState, pos: number): { from: number; to: number } {
  const line = state.doc.lineAt(pos);
  const rel = pos - line.from;
  const isWordChar = (ch: string | undefined): boolean => !!ch && /[\w\u4e00-\u9fff]/.test(ch);
  let a = rel;
  let b = rel;
  while (a > 0 && isWordChar(line.text[a - 1])) a--;
  while (b < line.text.length && isWordChar(line.text[b])) b++;
  return { from: line.from + a, to: line.from + b };
}

/** set/clear ATX heading level on the caret line (FR-ed-02/FR-ed-06); level 0 = 转正文 */
export function setHeading(state: EditorState, level: number): TransactionSpec {
  const line = state.doc.lineAt(state.selection.main.head);
  const m = /^(#{1,6})(\s+)/.exec(line.text);
  if (m && m[0] && m[1] && m[1].length === level) {
    // FR-ed-06: 「Ctrl+1..6 设定光标行标题级别（再按取消为正文）」 — pressing the
    // same level again turns the line into a paragraph.
    if (level === 0) return { changes: [] };
    const body = line.text.slice(m[0].length);
    return {
      changes: { from: line.from, to: line.to, insert: body },
      selection: { anchor: Math.min(line.from + body.length, line.to) },
    };
  }
  if (level === 0) {
    // 转正文 (appendix A: Ctrl+0): strip any ATX prefix; a plain line is a no-op
    if (!m || !m[0]) return { changes: [] };
    const body = line.text.slice(m[0].length);
    return {
      changes: { from: line.from, to: line.to, insert: body },
      selection: { anchor: Math.min(line.from + body.length, line.to) },
    };
  }
  const body = m && m[0] ? line.text.slice(m[0].length) : line.text;
  const prefix = "#".repeat(level) + " ";
  return {
    changes: { from: line.from, to: line.to, insert: prefix + body },
    selection: { anchor: Math.min(line.from + prefix.length, line.from + (prefix + body).length) },
  };
}

/**
 * promote / demote the ATX level of the caret line — appendix A
 * 「标题升/降 — Ctrl+Shift+. / Ctrl+Shift+,」.
 * The ladder is 正文 ↔ H1..H6: promoting a paragraph starts it at H1, demoting
 * H1 turns it back into a paragraph. Already-at-limit is a no-op (H6 promoted,
 * paragraph demoted), so the chord can be tapped repeatedly without surprise.
 */
export function shiftHeading(state: EditorState, dir: 1 | -1): TransactionSpec {
  const line = state.doc.lineAt(state.selection.main.head);
  const m = /^(#{1,6})(\s+)/.exec(line.text);
  const level = m && m[1] ? m[1].length : 0;
  const next = dir > 0 ? (level === 0 ? 1 : Math.min(6, level + 1)) : Math.max(0, level - 1);
  if (next === level) return { changes: [] };
  return setHeading(state, next);
}

/** toggle GFM task checkbox on the caret line (FR-ed-05) */
export function toggleTask(state: EditorState): TransactionSpec {
  const line = state.doc.lineAt(state.selection.main.head);
  const text = line.text;
  // already a task? unchecked <-> checked
  const task = /^(\s*)([-*+]\s+)\[( |x|X)\]/.exec(text);
  if (task && task[0]) {
    const indent = task[1] ?? "";
    const bullet = task[2] ?? "";
    const mark = task[3] ?? " ";
    const rest = text.slice(task[0].length);
    const next = mark.trim() === "" ? "x" : " ";
    return { changes: { from: line.from, to: line.to, insert: `${indent}${bullet}[${next}]${rest}` } };
  }
  // a plain list item? add checkbox
  const li = /^(\s*)([-*+])(\s+)/.exec(text);
  if (li && li[0]) {
    const rest = text.slice(li[0].length);
    return { changes: { from: line.from, to: line.to, insert: `${li[1] ?? ""}${li[2] ?? "-"} [ ] ${rest}` } };
  }
  // plain text → make it a task item
  const trimmed = text.replace(/^\s+/, "");
  const indent = text.slice(0, text.length - trimmed.length);
  return { changes: { from: line.from, to: line.to, insert: `${indent}- [ ] ${trimmed}` } };
}

/** insert/expand a markdown link (FR-ed-04). url selection if selection looks like a url */
export function insertLink(state: EditorState): TransactionSpec {
  const sel = state.selection.main;
  const selText = state.sliceDoc(sel.from, sel.to);
  const isUrl = /^(https?:\/\/|www\.|\/|\.\.?\/|#)/i.test(selText);
  if (isUrl && selText) {
    const insert = `[${selText}](${selText})`;
    return {
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + 1, head: sel.from + 1 + selText.length },
    };
  }
  const label = selText || "text";
  const insert = `[${label}]()`;
  return {
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + insert.length - 1, head: sel.from + insert.length - 1 },
  };
}

/**
 * toggle a comment on the caret line(s) — FR-ed-02 `Ctrl+/`.
 * Markdown has no line comment, so the comment form is the HTML comment
 * `<!-- … -->` per line (appendix A's first alternative; `> ` would be visible
 * content, not a comment). VSCode-style all-or-nothing rule: if every non-empty
 * line in the range is already commented, uncomment, else comment all of them.
 */
const COMMENT_ON = /^(\s*)<!--\s?([\s\S]*?)\s?-->$/;

export function toggleComment(state: EditorState): TransactionSpec {
  const sel = state.selection.main;
  const fromLine = state.doc.lineAt(sel.from);
  const toLine = state.doc.lineAt(sel.to);
  const lines: string[] = [];
  for (let n = fromLine.number; n <= toLine.number; n++) lines.push(state.doc.line(n).text);

  const nonEmpty = lines.filter((l) => l.trim() !== "");
  const allCommented = nonEmpty.length > 0 && nonEmpty.every((l) => COMMENT_ON.test(l));

  let delta = 0;
  const changes = lines.map((text, i) => {
    const from = state.doc.line(fromLine.number + i).from;
    const to = from + text.length;
    let insert: string;
    if (allCommented) {
      const m = COMMENT_ON.exec(text);
      // untouched (empty or not a comment) lines keep their bytes
      insert = m ? `${m[1] ?? ""}${m[2] ?? ""}` : text;
    } else if (text.trim() === "") {
      insert = text; // never comment blank lines
    } else {
      const m = /^(\s*)(.*)$/.exec(text);
      const indent = m?.[1] ?? "";
      const body = m?.[2] ?? text;
      insert = `${indent}<!-- ${body} -->`;
    }
    delta += insert.length - text.length;
    return { from, to, insert };
  });

  // keep the touched block selected: nothing before fromLine changed, so the
  // anchor survives; the end moved by the total insert/delete delta.
  return {
    changes,
    selection: { anchor: fromLine.from, head: Math.max(fromLine.from, toLine.to + delta) },
  };
}

/** quote / unquote blockquote on caret line (FR-ed-03 helpers) */
export function toggleQuote(state: EditorState): TransactionSpec {
  const line = state.doc.lineAt(state.selection.main.head);
  if (line.text.startsWith("> ")) {
    return { changes: { from: line.from, to: line.to, insert: line.text.slice(2) } };
  }
  return { changes: { from: line.from, to: line.to, insert: "> " + line.text } };
}

/** toggle fenced code block around selection (FR-ed-03 helpers) */
export function toggleCodeBlock(state: EditorState): TransactionSpec {
  const sel = state.selection.main;
  const doc = state.doc;
  const fromLine = doc.lineAt(sel.from);
  const toLine = doc.lineAt(sel.to);
  // if the first line is exactly a fence marker, remove that line (crude un-fence)
  if (fromLine.text.trim() === "```" || fromLine.text.trim().startsWith("```")) {
    return { changes: { from: fromLine.from, to: fromLine.to + 1 } };
  }
  const body = doc.sliceString(fromLine.from, toLine.to);
  const fence = "```\n" + body + "\n```";
  return {
    changes: { from: fromLine.from, to: toLine.to, insert: fence },
  };
}

/**
 * FR-ed-07: `Ctrl+Alt+T` inserts a 3×3 GFM table template (3 columns, 3 body
 * rows, plus the mandatory header + delimiter rows). The caret lands in the
 * first header cell so the user can type the title straight away.
 * A blank caret line is filled in place; a non-blank one gets the table as a
 * separate block (GFM tables cannot interrupt a paragraph, hence the blank line).
 */
export function insertTable(state: EditorState): TransactionSpec {
  const line = state.doc.lineAt(state.selection.main.head);
  const tpl = "|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n|  |  |  |";
  if (line.text.trim() === "") {
    return {
      changes: { from: line.from, to: line.to, insert: tpl },
      selection: { anchor: line.from + 2 },
    };
  }
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const tail = next && next.text.trim() !== "" ? "\n" : "";
  return {
    changes: { from: line.to, insert: "\n\n" + tpl + tail },
    selection: { anchor: line.to + 4 },
  };
}

/**
 * FR-ed-07: `Tab` / `Shift+Tab` between table cells. Returns null outside a
 * table row so the normal Tab binding (indent) still applies.
 *
 * Cell addressing is by *cell index*, not by caret offset, so both directions
 * are symmetric: from anywhere inside cell *i*, Tab lands at the start of the
 * content of cell *i+1* and Shift+Tab at the start of cell *i-1*. At the end of
 * a row the caret wraps to the first cell of the next row of the same table; at
 * the edges of the table it clamps inside the table instead of escaping.
 */
export function moveTableCell(state: EditorState, dir: 1 | -1): TransactionSpec | null {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const borders = cellBorders(state, line.number);
  if (!borders) return null;
  // which cell is the caret in? cell i spans borders[i] .. borders[i+1] (pipes
  // inclusive); a caret left of the first pipe still counts as cell 0.
  let cell = 0;
  for (let i = 0; i < borders.length - 1; i++) {
    const end = borders[i + 1];
    if (end !== undefined && head > end) cell = i + 1;
    else break;
  }
  if (dir > 0) {
    if (cell < borders.length - 2) {
      const b = borders[cell + 1];
      if (b !== undefined) return { selection: { anchor: b + 1 } };
    }
    // last cell of the row → first cell of the next row of the same table
    const nb = line.number < state.doc.lines ? cellBorders(state, line.number + 1) : null;
    if (nb && nb[0] !== undefined) return { selection: { anchor: nb[0] + 1 } };
    // only row in the table: wrap back to its first cell instead of escaping
    const first = borders[0];
    return first === undefined ? null : { selection: { anchor: first + 1 } };
  }
  if (cell > 0) {
    const b = borders[cell - 1];
    if (b !== undefined) return { selection: { anchor: b + 1 } };
  }
  // first cell of the row → last cell of the previous row of the same table
  const pb = line.number > 1 ? cellBorders(state, line.number - 1) : null;
  const lastOfPrev = pb && pb.length >= 2 ? pb[pb.length - 2] : undefined;
  if (lastOfPrev !== undefined) return { selection: { anchor: lastOfPrev + 1 } };
  const first = borders[0];
  return first === undefined ? null : { selection: { anchor: first + 1 } };
}

/**
 * C-10 (design doc §5.6): table alignment and row/column editing commands.
 * All pure state→spec, sharing the table model in `mdTableModel.ts`.
 * No accelerators — 裁决 41 freezes appendix A; these register on the command
 * bus only and surface through menus / the command palette (precedent
 * `edit.insertImage` / `edit.trimTrailingWhitespace`).
 */

/** the table the caret's line belongs to, or null off a table row */
function tableContext(state: EditorState): TableModel | null {
  const head = state.selection.main.head;
  return tableAt(state, state.doc.lineAt(head).number);
}

/**
 * The C-10 gate: every table command requires a delimiter row.
 *
 * 裁决 (C-10): GFM defines a table BY its delimiter row — a pipe-run without
 * one renders as a paragraph to markdown-it, and the repo's own lezer parser
 * refuses it outright (`tests/r2-live-table.test.ts` pins that a single-row /
 * delimiter-less run is NOT a `Table` node). A "table command" acting on a
 * paragraph-shaped run is exactly the surprise the no-op contract exists to
 * prevent, so all six commands null out on a delimiter-less run. (The design
 * doc's 「没有显式分隔行对齐修饰」 means plain `---` markers, not a missing
 * delimiter row.)
 */
function editableTable(state: EditorState): TableModel | null {
  const model = tableContext(state);
  return model && model.delimLine >= 0 ? model : null;
}

/** the delimiter cell's content range for a column, or null when not addressable */
function delimCellRange(model: TableModel, state: EditorState, col: number): { from: number; to: number } | null {
  if (model.delimLine < 0) return null;
  const borders = cellBorders(state, model.delimLine);
  if (!borders || col < 0 || col >= borders.length - 1) return null;
  return { from: borders[col]! + 1, to: borders[col + 1]! };
}

/**
 * Rewrite the delimiter cell of the caret's column to the requested alignment.
 * Left/center/right map to `---` / `:---:` / `---:` (GFM markers; markdown-it
 * renders those as `text-align: left/center/right` and the sanitizer carries
 * them into `mditor-al-*` classes — see `tests/m4-render.test.ts`).
 * Null when: not on a table row, the table has no delimiter row, the column is
 * out of range, or the cell already carries the requested alignment (no-op).
 */
export function alignTableColumn(
  state: EditorState,
  align: "left" | "center" | "right",
): TransactionSpec | null {
  const model = editableTable(state);
  if (!model) return null;
  const borders = cellBorders(state, model.caretLine);
  if (!borders) return null;
  const col = cellIndexAt(borders, state.selection.main.head);
  const range = delimCellRange(model, state, col);
  if (!range) return null; // delimiter row missing → a column cannot be aligned
  const current = cellAlign(state.sliceDoc(range.from, range.to));
  const marker = align === "right" ? "---:" : align === "center" ? ":---:" : "---";
  if (current === align) return null; // already aligned: no-op
  return { changes: { from: range.from, to: range.to, insert: ` ${marker} ` } };
}

/** the delimiter marker of a column, for a newly inserted delimiter cell */
function delimMarkerFor(model: TableModel, state: EditorState, col: number): string {
  const range = delimCellRange(model, state, col);
  if (range) {
    const a = cellAlign(state.sliceDoc(range.from, range.to));
    if (a === "right") return "---:";
    if (a === "center") return ":---:";
  }
  return "---"; // no delimiter / left (default) → plain dashes
}

/**
 * Insert a row above (dir:-1) or below (dir:1) the caret row.
 *
 * `dir` follows `moveTableCell`'s convention (+1 = forward/down, -1 = backward/
 * up), so 'below' is +1 and 'above' is -1 — the same sign language the Tab walk
 * already uses.
 *
 * Column count 裁决 (C-10): the delimiter row's cell count is the count GFM
 * fixes the whole table to; the caret row's own count would only be consulted
 * for a delimiter-less run, which `editableTable` already refuses.
 *
 * Insertion anchor 裁决: while the caret is on the header or delimiter row
 * (the two structural rows), "above" and "below" both resolve to the first
 * body slot *after* the delimiter — a body row cannot legally sit above or
 * beside the delimiter, and inserting between header and delimiter would
 * produce a shape no GFM parser accepts (matches `tableTab`'s own clamps).
 * The caret lands in the new row's first cell, like `insertTable`.
 */
export function insertTableRow(state: EditorState, dir: 1 | -1): TransactionSpec | null {
  const model = editableTable(state);
  if (!model) return null;
  const cols = model.delimCols;
  const cells = `|  ${"|  ".repeat(cols - 1)}|`;
  const onStructural = model.caretLine === model.firstLine || model.caretLine === model.delimLine;
  let anchorLine: number;
  if (onStructural) anchorLine = model.delimLine + 1; // first body slot
  else anchorLine = dir > 0 ? model.caretLine + 1 : model.caretLine; // below / above
  const doc = state.doc;
  let from: number;
  let insert: string;
  if (anchorLine <= doc.lines) {
    // anchorLine exists: its `from` is right after the previous row's EOL, so
    // the new row sits directly against the table — no blank line breaks it.
    from = doc.line(anchorLine).from;
    insert = cells + "\n";
  } else {
    // anchorLine past the last line: the caret row is the document's last line.
    // Insert a line break + the row at the caret row's `to` (before its EOL if
    // one exists, at EOF otherwise) — either way the row lands adjacent.
    from = doc.line(model.caretLine).to;
    insert = "\n" + cells;
  }
  return { changes: { from, insert }, selection: { anchor: from + 2 } };
}

/**
 * One row's cells, split on unescaped pipes (escaped `\|` stays inside its
 * cell) with the leading margin and the trailing pipe preserved, so a rebuild
 * is byte-faithful for every row shape `cellBorders` admits.
 */
function rowCells(model: TableModel, state: EditorState, lineNo: number): string[] | null {
  const line = state.doc.line(lineNo);
  const borders = cellBorders(state, lineNo);
  if (!borders) return null;
  const text = line.text;
  const from = line.from;
  const cells: string[] = [];
  for (let i = 0; i < borders.length - 1; i++) {
    cells.push(text.slice(borders[i]! + 1 - from, borders[i + 1]! - from));
  }
  // content after the final pipe: for a standard `… |` row this is "" and the
  // closing pipe is re-added on rebuild; for a row without a trailing pipe the
  // tail IS the last cell (markdown-it's escapedSplit agrees).
  const tail = text.slice(borders[borders.length - 1]! + 1 - from);
  if (tail !== "") cells.push(tail);
  return cells;
}

/** rebuild a row from its cells, preserving the leading margin and trailing-pipe shape */
function rebuildRow(lineText: string, cells: string[], hasLeadingPipe: boolean, hasTrailingPipe: boolean): string {
  const lead = hasLeadingPipe ? lineText.slice(0, lineText.indexOf("|") + 1) : "";
  return lead + cells.join("|") + (hasTrailingPipe ? "|" : "");
}

/** index of the cell the caret sits on (same rule `moveTableCell` uses) */
function caretCol(model: TableModel, state: EditorState): number {
  const borders = cellBorders(state, model.caretLine);
  if (!borders) return 0;
  return cellIndexAt(borders, state.selection.main.head);
}

/** the caret's landing offset inside a rebuilt row: the first non-space of cell `ti` */
function cellContentOffset(cells: string[], ti: number): number {
  let off = 1; // after the leading pipe
  for (let j = 0; j < ti; j++) off += cells[j]!.length + 1;
  const cell = cells[ti];
  // A blank cell has no content character to land on. `insertTable` anchors at
  // opening-pipe + 2 for its empty `|  |` cells — mirror that so insertCol puts
  // the caret sensorially "inside" the new empty cell instead of on its closing
  // pipe (which the leading-space skip would otherwise do).
  if (cell === undefined || cell.trim() === "") return off + 1;
  const m = /^\s*/.exec(cell)?.[0].length ?? 0;
  return off + m;
}

/**
 * Insert a column before (dir:-1) or after (dir:1) the caret's column.
 * `dir` follows the same sign convention as `insertTableRow` / `moveTableCell`.
 * Every table row — header, delimiter, body — gains a cell at the same
 * position, so the table stays rectangular. 裁决 (C-10): the delimiter cell of
 * the new column copies the alignment of the *caret column* (the column the
 * insertion points at — the one before the new slot when inserting after, the
 * one after it when inserting before), and falls back to `---`
 * (left) when there is no delimiter row; body/header cells are inserted empty
 * (`| |`) so a subsequent align command can be applied without hand-deleting
 * placeholder text.
 */
export function insertTableColumn(state: EditorState, dir: 1 | -1): TransactionSpec | null {
  const model = editableTable(state);
  if (!model) return null;
  const col = caretCol(model, state);
  // slot the new column occupies: after (+) = col+1 (right of the caret's
  // column), before (-) = col (left of it) — sign convention shared with
  // insertTableRow / moveTableCell.
  const slot = col + (dir > 0 ? 1 : 0);
  // 裁决 (C-10): the new column's delimiter marker copies the caret column's
  // alignment — "the column I pointed at" is the unambiguous neighbour the
  // user expects the copy to follow (falls back to `---` / left, the GFM
  // default, for a non-aligned source). Body/header cells are inserted empty
  // (`| |`) so a subsequent align command can be applied without deleting
  // placeholder text. The table is rectangular (delimiter and caret row agree
  // on cell count), so `col` addresses the delimiter row too.
  const marker = delimMarkerFor(model, state, col);
  const changes: { from: number; to: number; insert: string }[] = [];
  // CM6 takes an explicit spec.selection in NEW-doc coordinates, so the caret
  // anchor must be the new-doc offset of the caret row: its old `from` plus the
  // cumulative length delta of the rows rewritten above it.
  let delta = 0;
  let caretAnchor: number | null = null;
  for (let n = model.firstLine; n <= model.lastLine; n++) {
    const line = state.doc.line(n);
    const cells = rowCells(model, state, n);
    if (!cells) continue;
    cells.splice(Math.min(slot, cells.length), 0, n === model.delimLine ? ` ${marker} ` : "  ");
    const leadText = line.text;
    const hasLeadingPipe = /^\s*\|/.test(leadText);
    const hasTrailingPipe = leadText.trimEnd().endsWith("|");
    const rebuilt = rebuildRow(leadText, cells, hasLeadingPipe, hasTrailingPipe);
    changes.push({ from: line.from, to: line.to, insert: rebuilt });
    if (n === model.caretLine) {
      const offset = cellContentOffset(cells, Math.min(slot, cells.length - 1));
      caretAnchor = line.from + delta + offset;
    }
    delta += rebuilt.length - leadText.length;
  }
  if (changes.length === 0) return null;
  return { changes, selection: { anchor: caretAnchor ?? 0 } };
}

/**
 * Delete the caret's row.
 *
 * 裁决 (C-10, GFM semantics): the header + delimiter rows are structural —
 * a table without either is not a table to any GFM parser. Deleting a body row
 * removes exactly that row; deleting the header or the delimiter row therefore
 * removes the *whole table* (there is no legal table left to name). A table
 * whose caret row is structural but that has body rows still loses the body
 * rows too — that is the honest reading of "I deleted the line that makes this
 * a table", and a no-op would tell the user nothing.
 */
export function deleteTableRow(state: EditorState): TransactionSpec | null {
  const model = editableTable(state);
  if (!model) return null;
  const doc = state.doc;
  const structural = model.caretLine === model.firstLine || model.caretLine === model.delimLine;
  if (structural) {
    const first = doc.line(model.firstLine);
    const last = doc.line(model.lastLine);
    const to = model.lastLine < doc.lines ? doc.line(model.lastLine + 1).from : last.to;
    return { changes: { from: first.from, to } };
  }
  const line = doc.line(model.caretLine);
  if (model.caretLine < doc.lines) {
    // mid-table body row: drop the row and its EOL, so no blank line is left
    return { changes: { from: line.from, to: doc.line(model.caretLine + 1).from } };
  }
  // the caret row is the document's last line. Without a trailing EOL the row
  // has none, so delete from the previous line's EOL to the row's end — leaving
  // `from = line.from - 1` would eat the previous line's EOL too when the row
  // IS the EOF (mid-table rows never reach here, so line.from > firstLine always).
  const from = line.from > model.firstLine ? line.from - 1 : line.from;
  return { changes: { from, to: line.to } };
}

/**
 * Delete the caret's column.
 *
 * 裁决 (C-10): a 1-column table (`| a |\n| --- |`) is legal GFM and stays
 * renderable, so the column floor is 1 — deleting the last column would leave
 * a bare `|` line that parses as nothing. At the floor deleteCol is a no-op.
 * Each row drops the same cell; the delimiter row's cell goes with it, so
 * alignment of the surviving columns is untouched.
 */
export function deleteTableColumn(state: EditorState): TransactionSpec | null {
  const model = editableTable(state);
  if (!model) return null;
  const maxCols = Math.max(model.caretRowCols, model.delimCols);
  if (maxCols <= 1) return null; // 1-column floor (see 裁决 above)
  const col = caretCol(model, state);
  const changes: { from: number; to: number; insert: string }[] = [];
  let delta = 0;
  let caretAnchor: number | null = null;
  for (let n = model.firstLine; n <= model.lastLine; n++) {
    const line = state.doc.line(n);
    const cells = rowCells(model, state, n);
    if (!cells || col >= cells.length) continue;
    cells.splice(col, 1);
    const leadText = line.text;
    const hasLeadingPipe = /^\s*\|/.test(leadText);
    const hasTrailingPipe = leadText.trimEnd().endsWith("|");
    const rebuilt = rebuildRow(leadText, cells, hasLeadingPipe, hasTrailingPipe);
    changes.push({ from: line.from, to: line.to, insert: rebuilt });
    if (n === model.caretLine) {
      // land in the cell that now occupies the deleted column's slot (the
      // neighbour), clamped to the row's new length
      const ti = Math.min(col, cells.length - 1);
      caretAnchor = line.from + delta + cellContentOffset(cells, ti);
    }
    delta += rebuilt.length - leadText.length;
  }
  if (changes.length === 0) return null;
  return { changes, selection: { anchor: caretAnchor ?? 0 } };
}

/** re-export so bus/test code types against one module surface */
export type { TableModel };

/**
 * FR-ed-11 (P2): 行尾空格清理命令 — a "state → changes" function like
 * everything else in this file, so it is unit-testable without a view. The
 * *policy* (which trailing runs are content and which are dirt) lives in the
 * pure model `frEd11Model.ts` and is cross-validated there against the
 * preview's own block splitter; this function only maps line numbers to
 * document offsets, picks the scope, and reports the counters.
 * ------------------------------------------------------------------ */

/** what the command needs: a dispatchable spec (or null) plus what was kept */
export interface TrimOutcome {
  /** null when the scope contained nothing deletable */
  spec: TransactionSpec | null;
  /** characters deleted */
  removedChars: number;
  /** runs kept because the 2 spaces *are* content (a markdown hard break) */
  keptHardBreaks: number;
  /** runs kept because they sit inside a fenced code body */
  keptFenceRuns: number;
  /** which scope was used, for the toast wording */
  scope: "document" | "selection";
  /** 1-based first/last line of the scope */
  firstLine: number;
  lastLine: number;
}

/** every line of the doc, as the model wants them. `Text.toJSON()` is exactly
 *  that array (state index.d.ts L96); the copy is fine here because the trim
 *  runs on a command, not per keystroke, so §7.5's input-latency budget is not
 *  involved. */
function docLines(doc: EditorState["doc"]): string[] {
  return doc.toJSON();
}

/**
 * Trim trailing whitespace over the selection when it spans more than one line,
 * otherwise over the whole document.
 *
 * Selection-scoped is the half Sublime lacks (its "Trailing Whitespace" is
 * buffer-wide), and it is the one people actually want while cleaning a region.
 * The empty / single-line selection falls back to the buffer, which is the
 * save-time-cleanup case where the command is pressed with the caret parked
 * somewhere in the file.
 *
 * Note the flag handling: `trimFlags` must run over the **whole document**
 * (fence and table ranges cannot be reconstructed from a slice — a slice that
 * starts inside a fence would look like ordinary prose), and only then sliced
 * to match the line array handed to `trimPlan`. Getting that alignment wrong is
 * a real bug, so `frEd11Model.ts` keeps the contract explicit and tested.
 */
export function trimTrailingWhitespace(state: EditorState): TrimOutcome {
  const doc = state.doc;
  const sel = state.selection.main;
  const fromLine = doc.lineAt(sel.from).number;
  const toLine = doc.lineAt(sel.to).number;
  const whole = sel.from === sel.to || fromLine === toLine;
  const firstLine = whole ? 1 : fromLine;
  const lastLine = whole ? doc.lines : toLine;

  const all = docLines(doc);
  const flags = trimFlags(all);
  const slice = whole ? all : all.slice(firstLine - 1, lastLine);
  const flagSlice = whole ? flags : flags.slice(firstLine - 1, lastLine);
  const plan = trimPlan(slice, { firstLine, flags: flagSlice });

  const outcome: TrimOutcome = {
    spec: null,
    removedChars: plan.removedChars,
    keptHardBreaks: plan.keptHardBreaks,
    keptFenceRuns: plan.keptFenceRuns,
    scope: whole ? "document" : "selection",
    firstLine,
    lastLine,
  };
  if (plan.edits.length === 0) return outcome;

  // A trailing run always ends at its line's `to` (the line break is not part of
  // the line), so re-anchoring from the plan's *line number* keeps this immune to
  // a CRLF document, where the plan's slice-relative offsets (+1 per line) would
  // be one character short per line break.
  outcome.spec = {
    changes: plan.edits.map((e) => {
      const line = doc.line(e.line);
      return { from: line.to - e.removed, to: line.to, insert: "" };
    }),
  };
  return outcome;
}
