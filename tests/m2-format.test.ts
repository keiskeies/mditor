/**
 * M2 — markdown formatting commands (pure state→spec functions, design §7.1).
 */
import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import {
  toggleMarker,
  setHeading,
  shiftHeading,
  toggleTask,
  insertLink,
  toggleQuote,
  toggleCodeBlock,
  toggleComment,
  insertTable,
  moveTableCell,
} from "../src/editor/mdFormat.js";

function st(doc: string, anchor = 0, head = anchor): EditorState {
  return EditorState.create({ doc, selection: { anchor, head } });
}

function apply(state: EditorState, spec: ReturnType<typeof toggleMarker>): string {
  if (!spec) throw new Error("no spec");
  return state.update(spec).state.doc.toString();
}

function selOf(state: EditorState, spec: ReturnType<typeof toggleMarker>) {
  if (!spec) throw new Error("no spec");
  const sel = state.update(spec).state.selection.main;
  return { from: sel.from, to: sel.to };
}

describe("toggleMarker", () => {
  it("wraps a selection and keeps the inner text selected", () => {
    const s = st("hello world", 0, 5);
    expect(apply(s, toggleMarker(s, "**"))).toBe("**hello** world");
    expect(selOf(s, toggleMarker(s, "**"))).toEqual({ from: 2, to: 7 });
  });

  it("unwraps when the selection is already wrapped", () => {
    const s = st("**hello** world", 0, 9);
    const tr = s.update(toggleMarker(s, "**")!);
    expect(tr.newDoc.toString()).toBe("hello world");
  });

  it("unwraps when markers sit just outside the selection", () => {
    const s = st("**hello** world", 2, 7);
    const tr = s.update(toggleMarker(s, "**")!);
    expect(tr.newDoc.toString()).toBe("hello world");
  });

  it("wraps the word at the caret when nothing is selected", () => {
    const s = st("say hi now", 5); // inside "hi"
    const tr = s.update(toggleMarker(s, "*")!);
    expect(tr.newDoc.toString()).toBe("say *hi* now");
  });

  it("handles CJK word boundaries", () => {
    const s = st("这是 测试 文本", 4); // inside 测试
    const tr = s.update(toggleMarker(s, "**")!);
    expect(tr.newDoc.toString()).toBe("这是 **测试** 文本");
  });
});

describe("setHeading", () => {
  it("adds a heading prefix", () => {
    const s = st("Title", 0);
    expect(apply(s, setHeading(s, 2))).toBe("## Title");
  });

  it("replaces an existing level", () => {
    const s = st("# Title", 2);
    expect(apply(s, setHeading(s, 3))).toBe("### Title");
  });

  it("pressing the same level again cancels to a paragraph (FR-ed-06)", () => {
    const s = st("### Title", 2);
    expect(apply(s, setHeading(s, 3))).toBe("Title");
  });

  it("the cancel branch keeps the caret inside the remaining text", () => {
    const s = st("### Title", 6); // caret on "T" of "Title"
    const sel = selOf(s, setHeading(s, 3));
    // same clamp the Ctrl+0 branch uses (exe-verified in M6): the caret never
    // runs past the end of the body once the prefix is gone
    expect(sel.from).toBeLessThanOrEqual(5);
    expect(sel.to).toBe(sel.from);
  });

  it("only touches the caret line", () => {
    const s = st("a\nb\nc", 3);
    expect(apply(s, setHeading(s, 1))).toBe("a\n# b\nc");
  });

  it("level 0 strips the heading prefix (appendix A: Ctrl+0 = 转正文)", () => {
    const s = st("### Title", 2);
    expect(apply(s, setHeading(s, 0))).toBe("Title");
  });

  it("level 0 on a plain line is a no-op", () => {
    const s = st("Title", 0);
    expect(apply(s, setHeading(s, 0))).toBe("Title");
  });

  it("level 0 keeps the caret inside the remaining text", () => {
    const s = st("## Title", 7); // caret on "i" of "Title"
    expect(apply(s, setHeading(s, 0))).toBe("Title");
    const sel = selOf(s, setHeading(s, 0));
    expect(sel.from).toBeLessThanOrEqual(5);
    expect(sel.to).toBe(sel.from);
  });
});

describe("shiftHeading (appendix A: 标题升/降, Ctrl+Shift+. / Ctrl+Shift+,)", () => {
  it("promotes a paragraph to H1", () => {
    const s = st("Title", 0);
    expect(apply(s, shiftHeading(s, 1))).toBe("# Title");
  });

  it("promotes within the ladder", () => {
    const s = st("## Title", 2);
    expect(apply(s, shiftHeading(s, 1))).toBe("### Title");
  });

  it("stops at H6", () => {
    const s = st("###### Title", 2);
    expect(apply(s, shiftHeading(s, 1))).toBe("###### Title");
  });

  it("demotes to a paragraph, and a paragraph stays a paragraph", () => {
    expect(apply(st("# Title", 2), shiftHeading(st("# Title", 2), -1))).toBe("Title");
    expect(apply(st("plain", 0), shiftHeading(st("plain", 0), -1))).toBe("plain");
  });

  it("treats # followed by no space as body text, not a level", () => {
    // "#hashtag" is not an ATX heading, so it counts as a paragraph and
    // promoting it starts a real H1 in front of it
    const s = st("#hashtag", 0);
    expect(apply(s, shiftHeading(s, 1))).toBe("# #hashtag");
  });

  it("full ladder round trip", () => {
    let s = st("x", 0);
    let doc = "x";
    for (let i = 0; i < 6; i++) {
      s = EditorState.create({ doc, selection: { anchor: 0 } });
      doc = apply(s, shiftHeading(s, 1));
    }
    expect(doc).toBe("###### x");
    for (let i = 0; i < 6; i++) {
      s = EditorState.create({ doc, selection: { anchor: 0 } });
      doc = apply(s, shiftHeading(s, -1));
    }
    expect(doc).toBe("x");
  });
});

describe("toggleTask", () => {
  it("turns plain text into a task item", () => {
    const s = st("buy milk", 0);
    expect(apply(s, toggleTask(s))).toBe("- [ ] buy milk");
  });

  it("adds a checkbox to a list item", () => {
    const s = st("- buy milk", 0);
    expect(apply(s, toggleTask(s))).toBe("- [ ] buy milk");
  });

  it("checks an unchecked task", () => {
    const s = st("- [ ] buy milk", 0);
    expect(apply(s, toggleTask(s))).toBe("- [x] buy milk");
  });

  it("unchecks a checked task", () => {
    const s = st("- [x] buy milk", 0);
    expect(apply(s, toggleTask(s))).toBe("- [ ] buy milk");
  });

  it("preserves the text after the checkbox exactly", () => {
    const s = st("- [ ] spaced  double", 0);
    expect(apply(s, toggleTask(s))).toBe("- [x] spaced  double");
  });

  it("keeps indentation", () => {
    const s = st("  - sub item", 2);
    expect(apply(s, toggleTask(s))).toBe("  - [ ] sub item");
  });
});

describe("insertLink", () => {
  it("inserts a link template with the url caret active", () => {
    const s = st("text", 0, 4);
    const next = s.update(insertLink(s)).state;
    expect(next.doc.toString()).toBe("[text]()");
    expect(next.selection.main.head).toBe("[text](".length);
  });

  it("expands a selected URL into a link", () => {
    const s = st("https://example.com", 0, 19);
    const tr = s.update(insertLink(s));
    expect(tr.newDoc.toString()).toBe("[https://example.com](https://example.com)");
  });

  it("uses a placeholder label on an empty selection", () => {
    const s = st("", 0);
    expect(apply(s, insertLink(s))).toBe("[text]()");
  });
});

describe("toggleQuote", () => {
  it("adds and removes the prefix", () => {
    const s = st("quote me", 0);
    expect(apply(s, toggleQuote(s))).toBe("> quote me");
    const s2 = st("> quote me", 0);
    expect(apply(s2, toggleQuote(s2))).toBe("quote me");
  });
});

describe("toggleCodeBlock", () => {
  it("fences the selection", () => {
    const s = st("line1\nline2", 0, 11);
    expect(apply(s, toggleCodeBlock(s))).toBe("```\nline1\nline2\n```");
  });

  it("removes a fence line", () => {
    const s = st("```\ncode\n```", 0);
    expect(apply(s, toggleCodeBlock(s))).toBe("code\n```");
  });
});

describe("toggleComment (FR-ed-02, Ctrl+/)", () => {
  it("wraps the caret line in an HTML comment", () => {
    const s = st("plain text", 3);
    expect(apply(s, toggleComment(s))).toBe("<!-- plain text -->");
  });

  it("is idempotent: commenting twice restores the line", () => {
    const once = st("keep me", 0);
    const text1 = apply(once, toggleComment(once));
    const twice = st(text1, 0);
    expect(apply(twice, toggleComment(twice))).toBe("keep me");
  });

  it("keeps the indentation outside the markers", () => {
    const s = st("  - item", 4);
    expect(apply(s, toggleComment(s))).toBe("  <!-- - item -->");
  });

  it("wraps a multi-line range as one comment per line", () => {
    const s = st("a\nb\nc", 0, 5);
    expect(apply(s, toggleComment(s))).toBe("<!-- a -->\n<!-- b -->\n<!-- c -->");
  });

  it("never comments blank lines", () => {
    const s = st("x\n\ny", 0, 4);
    expect(apply(s, toggleComment(s))).toBe("<!-- x -->\n\n<!-- y -->");
  });

  it("uncomments when every non-empty line is already commented", () => {
    const doc = "<!-- a -->\n\n<!-- b -->";
    const s = st(doc, 0, doc.length);
    expect(apply(s, toggleComment(s))).toBe("a\n\nb");
  });

  it("comments the whole range when only some lines are comments (all-or-nothing)", () => {
    const doc = "<!-- a -->\nb";
    const s = st(doc, 0, doc.length);
    expect(apply(s, toggleComment(s))).toBe("<!-- <!-- a --> -->\n<!-- b -->");
  });

  it("supports CJK content", () => {
    const s = st("引用第一行", 3);
    expect(apply(s, toggleComment(s))).toBe("<!-- 引用第一行 -->");
    const back = st("<!-- 引用第一行 -->", 0);
    expect(apply(back, toggleComment(back))).toBe("引用第一行");
  });

  it("selects the commented range afterwards", () => {
    const s = st("one\ntwo", 0, 7);
    const sel = selOf(s, toggleComment(s));
    const after = st("one\ntwo", 0, 7).update(toggleComment(s)).state;
    expect(after.sliceDoc(sel.from, sel.to)).toBe("<!-- one -->\n<!-- two -->");
  });
});

describe("insertTable (FR-ed-07, Ctrl+Alt+T)", () => {
  const TPL = "|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n|  |  |  |";

  it("fills a blank caret line with the template", () => {
    const s = st("para\n\nnext", 5);
    expect(apply(s, insertTable(s))).toBe(`para\n${TPL}\nnext`);
  });

  it("appends a blank-separated block when the caret line is not blank", () => {
    const s = st("intro", 0);
    expect(apply(s, insertTable(s))).toBe(`intro\n\n${TPL}`);
  });

  it("adds a closing blank line when something non-blank follows", () => {
    const s = st("intro\ntail", 0);
    expect(apply(s, insertTable(s))).toBe(`intro\n\n${TPL}\n\ntail`);
  });

  it("puts the caret in the first header cell", () => {
    const cases: [string, number][] = [["para\n\nnext", 5], ["intro", 0], ["intro\ntail", 0]];
    for (const [doc, anchor] of cases) {
      const s = st(doc, anchor);
      const after = s.update(insertTable(s)).state;
      expect(after.sliceDoc(0, after.selection.main.head)).toMatch(/\|\s$/);
    }
  });

  it("produces a 3-column, 3-body-row table that the parser accepts", () => {
    const s = st("", 0);
    const out = apply(s, insertTable(s));
    const lines = out.split("\n");
    expect(lines.length).toBe(5);
    expect(lines[1]).toBe("| --- | --- | --- |");
    for (const l of lines) expect((l.match(/\|/g) ?? []).length).toBe(4);
  });
});

describe("moveTableCell (FR-ed-07, Tab / Shift+Tab)", () => {
  const TBL = "| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |";

  function caretAt(doc: string, anchor: number, dir: 1 | -1): number | null {
    const s = st(doc, anchor);
    const spec = moveTableCell(s, dir);
    if (!spec) return null;
    return s.update(spec).state.selection.main.head;
  }

  it("returns null (so normal Tab applies) off a table row", () => {
    expect(caretAt("plain text", 3, 1)).toBeNull();
    expect(caretAt("plain text", 3, -1)).toBeNull();
    expect(caretAt("para\n| a | b |", 0, 1)).toBeNull(); // caret on a non-row line
  });

  it("walks forward cell by cell", () => {
    expect(caretAt(TBL, 2, 1)).toBe(5);
    expect(caretAt(TBL, 5, 1)).toBe(9);
    expect(caretAt(TBL, 9, 1)).toBe(15); // wraps into the next row's first cell
  });

  it("walks backward cell by cell and into the previous row", () => {
    expect(caretAt(TBL, 9, -1)).toBe(5);
    expect(caretAt(TBL, 5, -1)).toBe(1);
    expect(caretAt(TBL, 15, -1)).toBe(9); // first cell of row 2 → last cell of row 1
    expect(caretAt(TBL, 19, -1)).toBe(15); // cell 1 of row 2 → cell 0 of row 2
  });

  it("counts cells, not carets, so a repeat press keeps moving", () => {
    let pos = 2;
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      pos = caretAt(TBL, pos, 1)!;
      seen.push(pos);
    }
    // 3 cells in row 1, then the delimiter row, then the body row
    expect(seen).toEqual([5, 9, 15, 19, 23]);
  });

  it("clamps inside the table instead of escaping at the edges", () => {
    const oneRow = "| a | b |";
    expect(caretAt(oneRow, 2, 1)).toBe(5);
    expect(caretAt(oneRow, 5, 1)).toBe(1); // last cell wraps back to the first
    expect(caretAt(oneRow, 2, -1)).toBe(1); // already the first cell of the only row
    expect(caretAt(oneRow, 5, -1)).toBe(1); // back to the first cell
  });

  it("ignores escaped pipes", () => {
    // the escaped pipe is part of cell 0, so Tab goes straight to "c"
    expect(caretAt("| a \\| b | c |", 2, 1)).toBe(10);
    expect(caretAt("| a \\| b | c |", 10, -1)).toBe(1);
  });

  it("accepts the aligned / spaced GFM forms", () => {
    expect(caretAt("| a   | b   |", 2, 1)).toBe(7);
    expect(caretAt("|:-:|:-:|", 1, 1)).toBe(5);
  });

  it("keeps the row text untouched (pure caret movement)", () => {
    for (const dir of [1, -1] as const) {
      const s = st(TBL, 9);
      const spec = moveTableCell(s, dir);
      expect(s.update(spec!).state.doc.toString()).toBe(TBL);
    }
  });
});
