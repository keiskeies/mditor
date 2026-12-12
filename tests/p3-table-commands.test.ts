/**
 * C-10 (design doc §5.6): table alignment + row/column editing commands.
 *
 * Pure-function floor over `mdFormat.ts`'s table commands, in the same
 * state→spec harness as `tests/m2-format.test.ts` (no view needed). Each
 * command is run through `EditorState.update(spec)` and the resulting doc /
 * selection asserted. The HTML acceptance (§7 「表格对齐命令改写后，导出的
 * HTML `<th align>`/CSS 方向正确」) is proven end-to-end: the aligned source
 * runs through the real renderer+sanitizer (`renderFullHtml`) and the
 * `mditor-al-*` classes (what markdown-it's `style="text-align:…"` becomes
 * after `sanitize`) are asserted — the same chain `m4-render.test.ts` pins.
 */
import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import type { PreviewOptions } from "../src/preview/renderer.js";
import {
  alignTableColumn,
  insertTableRow,
  insertTableColumn,
  deleteTableRow,
  deleteTableColumn,
} from "../src/editor/mdFormat.js";
import { renderFullHtml, clearPreviewCache } from "../src/preview/renderer.js";
// 裁决 41 checkable at its source: the keymap is the ONLY accelerator registry,
// so the table family must appear nowhere in it. Same `?raw` idiom
// `r2-insert-image.test.ts` uses to pin `edit.insertImage`.
import keymapSrc from "../src/app/keymap.ts?raw";
import keymapModelSrc from "../src/app/keymapModel.ts?raw";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };

function st(doc: string, anchor = 0, head = anchor): EditorState {
  return EditorState.create({ doc, selection: { anchor, head } });
}

type Spec = ReturnType<typeof alignTableColumn> &
  ReturnType<typeof insertTableRow> &
  ReturnType<typeof insertTableColumn> &
  ReturnType<typeof deleteTableRow> &
  ReturnType<typeof deleteTableColumn>;

/** apply a spec; throws when the command returned null (a change was expected) */
function apply(s: EditorState, spec: Spec | null): { doc: string; sel: { from: number; to: number } } {
  if (!spec) throw new Error("expected a spec, got null");
  const next = s.update(spec).state;
  const sel = next.selection.main;
  return { doc: next.doc.toString(), sel: { from: sel.from, to: sel.to } };
}

/** caret position inside cell (row, col) of a table in `doc` — content start */
function inCell(doc: string, row: number, col: number): number {
  const lines = doc.split("\n");
  let off = 0;
  for (let i = 0; i < row; i++) off += lines[i]!.length + 1;
  const line = lines[row]!;
  // the col-th unescaped `|` of this row — for `| a | b | c |`, col 0 is the
  // leading pipe, so cell (row, 1)'s content starts just after the second pipe.
  // (Splitting on `|` instead miscounts: the empty leading part shifts every
  // target by one cell — an earlier draft pointed every "col 1" caret at
  // col 0, which silently rewrote/removed the wrong column.)
  let pos = off;
  let pipes = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "|") {
      if (pipes === col) return pos + 1;
      pipes++;
    }
    pos++;
  }
  return off;
}

/** 3×3 template the way `insertTable` produces it */
const T3 = "| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |\n| d | e | f |";

describe("alignTableColumn", () => {
  it("rewrites only the delimiter cell of the caret column (left/center/right)", () => {
    const s = st(T3, inCell(T3, 2, 1)); // caret in body col 1
    expect(apply(s, alignTableColumn(s, "center")).doc).toBe(
      "| h1 | h2 | h3 |\n| --- | :---: | --- |\n| a | b | c |\n| d | e | f |",
    );
    const s2 = st(T3, inCell(T3, 0, 2)); // caret in the header
    expect(apply(s2, alignTableColumn(s2, "right")).doc).toBe(
      "| h1 | h2 | h3 |\n| --- | --- | ---: |\n| a | b | c |\n| d | e | f |",
    );
    const s3 = st("| a |\n| :---: |\n| 1 |", 0);
    expect(apply(s3, alignTableColumn(s3, "left")).doc).toBe("| a |\n| --- |\n| 1 |");
  });

  it("already aligned → null (no-op) so the palette press does no rewrite", () => {
    expect(alignTableColumn(st(T3, 0), "left")).toBeNull(); // template is already `---`
    expect(alignTableColumn(st("| a |\n| :---: |", 0), "center")).toBeNull();
    expect(alignTableColumn(st("| a |\n| ---: |", 0), "right")).toBeNull();
  });

  it("no-op off a table row and on a delimiter-less pipe run", () => {
    expect(alignTableColumn(st("plain text", 3), "center")).toBeNull();
    expect(alignTableColumn(st("| a | b |\nline", 0), "center")).toBeNull(); // no delim row
    expect(alignTableColumn(st("para\n| a | b |", 2), "center")).toBeNull(); // caret off the table
  });

  it("aligned source exports the alignment the §7 acceptance names", () => {
    clearPreviewCache();
    const s = st(T3, inCell(T3, 0, 0));
    const doc = apply(s, alignTableColumn(s, "center")).doc;
    const html = renderFullHtml(doc, BASE);
    expect(html).toContain('<th class="mditor-al-center">h1</th>');
    expect(html).toContain('<th>h2</th>'); // untouched column carries no align class
    clearPreviewCache();
    // and a right-aligned column maps to the right class
    const sr = st(T3, inCell(T3, 0, 2));
    const docR = apply(sr, alignTableColumn(sr, "right")).doc;
    expect(renderFullHtml(docR, BASE)).toContain('<th class="mditor-al-right">h3</th>');
    clearPreviewCache();
  });
});

describe("insertTableRow", () => {
  it("inserts a row of matching column count below the caret row", () => {
    const s = st(T3, inCell(T3, 2, 0));
    const r = apply(s, insertTableRow(s, 1));
    expect(r.doc).toBe(
      "| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |\n|  |  |  |\n| d | e | f |",
    );
    // caret lands in the new row's first cell, `insertTable`'s own convention:
    // content starts two positions past the cell's opening pipe (`|  |`).
    expect(r.sel.from).toBe(r.doc.indexOf("|  |") + 2);
  });

  it("inserts above the caret row", () => {
    const s = st(T3, inCell(T3, 3, 2));
    const r = apply(s, insertTableRow(s, -1));
    expect(r.doc).toBe(
      "| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |\n|  |  |  |\n| d | e | f |",
    );
  });

  it("on the structural rows (header / delimiter) inserts the first body slot", () => {
    // "above the header" cannot exist in GFM; both directions give the first body row
    for (const anchor of [inCell(T3, 0, 1), inCell(T3, 1, 0)]) {
      for (const dir of [1, -1] as const) {
        const s = st(T3, anchor);
        expect(apply(s, insertTableRow(s, dir)).doc).toBe(
          "| h1 | h2 | h3 |\n| --- | --- | --- |\n|  |  |  |\n| a | b | c |\n| d | e | f |",
        );
      }
    }
  });

  it("below the last row of a table that ends the document", () => {
    const doc = T3 + "\n";
    const s = st(doc, inCell(doc, 2, 0));
    const r = apply(s, insertTableRow(s, 1));
    expect(r.doc).toBe(
      "| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |\n|  |  |  |\n| d | e | f |\n",
    );
    // `insertTable` convention: first cell's content starts at `|  |` + 2 —
    // anchored past the new row's opening pipe and its two-cell padding.
    expect(r.sel.from).toBe(r.doc.indexOf("|  |") + 2);
  });

  it("2-column table keeps 2 columns; no-op off a table / on a delimiter-less run", () => {
    // caret at 8 sits on the delimiter row (`| --- | --- |` starts at offset 8),
    // a structural row — so both insert directions give the first body slot,
    // i.e. the new row lands *before* the body row (裁决 in mdFormat).
    const s = st("| a | b |\n| --- | --- |\n| 1 | 2 |", 8);
    const r = apply(s, insertTableRow(s, 1));
    expect(r.doc).toBe("| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |");
    // caret in the new first-cell content
    expect(r.sel.from).toBe(r.doc.indexOf("|  |") + 2);
    // plain body-row insert on the same shape keeps the 2-column count
    const sb = st("| a | b |\n| --- | --- |\n| 1 | 2 |", inCell("| a | b |\n| --- | --- |\n| 1 | 2 |", 2, 0));
    expect(apply(sb, insertTableRow(sb, 1)).doc).toBe(
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n|  |  |",
    );
    expect(insertTableRow(st("plain", 0), 1)).toBeNull();
    expect(insertTableRow(st("| a | b |", 0), 1)).toBeNull(); // no delimiter
  });
});

describe("insertTableColumn", () => {
  it("inserts a column after the caret column in every row (delimiter included)", () => {
    const s = st("| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |", inCell("| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |", 2, 1));
    const r = apply(s, insertTableColumn(s, 1));
    expect(r.doc).toBe(
      "| h1 | h2 |  | h3 |\n| --- | --- | --- | --- |\n| a | b |  | c |",
    );
  });

  it("inserts a column before the caret column", () => {
    const doc = "| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |";
    const s = st(doc, inCell(doc, 2, 1));
    const r = apply(s, insertTableColumn(s, -1));
    expect(r.doc).toBe("| h1 |  | h2 | h3 |\n| --- | --- | --- | --- |\n| a |  | b | c |");
    // caret lands in the new column's cell of the caret row (`|  | b`),
    // at the cell content offset like `insertTable`: `|  |` + 2.
    expect(r.sel.from).toBe(r.doc.indexOf("|  | b") + 2);
  });

  it("the new delimiter cell copies the caret column's alignment", () => {
    const doc = "| a | b |\n| :---: | --- |\n| 1 | 2 |";
    const s = st(doc, inCell(doc, 1, 1)); // caret in delimiter col 1 = plain `---` (left)
    const r = apply(s, insertTableColumn(s, 1));
    // the new column (after col 1) copies the caret column's alignment: left → `---`
    expect(r.doc).toBe("| a | b |  |\n| :---: | --- | --- |\n| 1 | 2 |  |");
    // and inserting after a *centered* column copies `:---:`: caret in
    // delimiter col 0, insert after → the new col sits at slot 1 with a `:---:`
    const s2 = st(doc, inCell(doc, 1, 0)); // caret in delimiter col 0 = `:---:` (center)
    expect(apply(s2, insertTableColumn(s2, 1)).doc).toBe(
      "| a |  | b |\n| :---: | :---: | --- |\n| 1 |  | 2 |",
    );
  });

  it("caret lands in the new column; no-op off a table", () => {
    const doc = "| h1 | h2 |\n| --- | --- |\n| a | b |";
    const s = st(doc, inCell(doc, 2, 1)); // caret in body col 1
    const r = apply(s, insertTableColumn(s, 1));
    expect(r.doc).toBe("| h1 | h2 |  |\n| --- | --- | --- |\n| a | b |  |");
    // caret in the new last cell of the caret row, inside its content
    // (`|  |` + 2 — the empty-cell offset `insertTable` uses)
    expect(r.sel.from).toBe(r.doc.indexOf("| b |  |") + "| b | ".length);
    expect(insertTableColumn(st("plain", 0), 1)).toBeNull();
  });
});

describe("deleteTableRow", () => {
  it("deletes the caret body row only", () => {
    const s = st(T3, inCell(T3, 2, 0));
    expect(apply(s, deleteTableRow(s)).doc).toBe("| h1 | h2 | h3 |\n| --- | --- | --- |\n| d | e | f |");
    const s2 = st(T3, inCell(T3, 3, 2));
    expect(apply(s2, deleteTableRow(s2)).doc).toBe("| h1 | h2 | h3 |\n| --- | --- | --- |\n| a | b | c |");
  });

  it("deleting a structural row (header or delimiter) removes the whole table", () => {
    // 裁决 (C-10): without either structural row the run is not a table to any GFM
    // parser, so "delete this row" honestly means "delete this table".
    const header = st(T3, inCell(T3, 0, 0));
    expect(apply(header, deleteTableRow(header)).doc).toBe("");
    const delim = st(T3, inCell(T3, 1, 1));
    expect(apply(delim, deleteTableRow(delim)).doc).toBe("");
  });

  it("no-op off a table / on a delimiter-less run", () => {
    expect(deleteTableRow(st("plain", 0))).toBeNull();
    expect(deleteTableRow(st("| a | b |", 0))).toBeNull();
  });
});

describe("deleteTableColumn", () => {
  it("deletes the caret column everywhere, delimiter cell included", () => {
    const s = st(T3, inCell(T3, 2, 1));
    expect(apply(s, deleteTableColumn(s)).doc).toBe("| h1 | h3 |\n| --- | --- |\n| a | c |\n| d | f |");
  });

  it("keeps the 1-column floor: deleting from a single column is a no-op", () => {
    const one = "| a |\n| --- |\n| 1 |";
    expect(deleteTableColumn(st(one, 2))).toBeNull();
  });

  it("a deleted column does not disturb the surviving columns' alignment", () => {
    const doc = "| a | b | c |\n| :--- | --- | ---: |\n| 1 | 2 | 3 |";
    const s = st(doc, 8); // caret in header col 1 (b, plain)
    expect(apply(s, deleteTableColumn(s)).doc).toBe("| a | c |\n| :--- | ---: |\n| 1 | 3 |");
  });

  it("no-op off a table", () => {
    expect(deleteTableColumn(st("plain", 0))).toBeNull();
  });
});

describe("C-10 commands carry no accelerators (裁决 41)", () => {
  it("no `edit.table.*` id appears in the keymap registry", () => {
    for (const id of [
      "edit.table.alignLeft",
      "edit.table.alignCenter",
      "edit.table.alignRight",
      "edit.table.insertRowAbove",
      "edit.table.insertRowBelow",
      "edit.table.insertColBefore",
      "edit.table.insertColAfter",
      "edit.table.deleteRow",
      "edit.table.deleteCol",
    ]) {
      expect(keymapSrc).not.toContain(id);
      expect(keymapModelSrc).not.toContain(id);
    }
  });
});

describe("all six commands are inert outside tables (不误伤普通文本)", () => {
  it("a paragraph line yields null for every command", () => {
    const s = st("hello world\nsome text", 3);
    expect(alignTableColumn(s, "left")).toBeNull();
    expect(alignTableColumn(s, "center")).toBeNull();
    expect(alignTableColumn(s, "right")).toBeNull();
    expect(insertTableRow(s, 1)).toBeNull();
    expect(insertTableRow(s, -1)).toBeNull();
    expect(insertTableColumn(s, 1)).toBeNull();
    expect(insertTableColumn(s, -1)).toBeNull();
    expect(deleteTableRow(s)).toBeNull();
    expect(deleteTableColumn(s)).toBeNull();
  });

  it("a caret just outside the contiguous table run stays inert", () => {
    // second line is plain text; first line is a table without a delimiter row
    const s = st("| a | b |\nnext", 0);
    expect(alignTableColumn(s, "center")).toBeNull();
    expect(deleteTableRow(s)).toBeNull();
  });
});
