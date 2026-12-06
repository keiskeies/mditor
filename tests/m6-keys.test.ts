/**
 * Appendix-A editor chords (the ones CodeMirror owns inside the editor context).
 *
 * These used to be documented but unbound: the exe smoke showed nothing
 * happened for Ctrl+Shift+K / Ctrl+Shift+Up / Ctrl+D / Ctrl+0 with the caret in
 * the document. They must live in the editor keymap (not the global one) so the
 * command runs against the live EditorView, and they must NOT be re-bound
 * globally, or the global preventDefault would shadow them.
 *
 * Keys are dispatched as real browser-shaped KeyboardEvents on contentDOM —
 * the same thing CodeMirror's own keymap consumes at runtime, which is why the
 * exact `key`/`code`/`shiftKey` triple matters here.
 */
import { describe, it, expect } from "vitest";
import { EditorView } from "@codemirror/view";
import { createState } from "../src/editor/kernel";
import { SUBLIME_BINDINGS } from "../src/app/keymap";

const baseOpts = {
  mode: "source" as const,
  wordWrap: true,
  fontSize: 14,
  lineHeight: 1.5,
  lineNumbers: true,
};

function mounted(doc: string): EditorView {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return new EditorView({ state: createState({ doc, ...baseOpts }), parent: el });
}

/** dispatch one chord exactly as a browser would (Shift+letter => uppercase key) */
function press(view: EditorView, key: string, opts: { code?: string; keyCode?: number; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): void {
  const ev = new KeyboardEvent("keydown", {
    key,
    code: opts.code ?? "",
    ctrlKey: !!opts.ctrl,
    shiftKey: !!opts.shift,
    altKey: !!opts.alt,
    bubbles: true,
    cancelable: true,
  });
  // CodeMirror's key-name fallback reads event.keyCode, which jsdom always leaves
  // 0 for constructed KeyboardEvents. Real browsers always set it, and the
  // Shift-letter chord is resolved through that table (Ctrl+Shift+"K" => base[75]
  // = "k"), so the property has to be faked to test the chord faithfully.
  if (opts.keyCode !== undefined) {
    Object.defineProperty(ev, "keyCode", { get: () => opts.keyCode });
    Object.defineProperty(ev, "which", { get: () => opts.keyCode });
  }
  view.contentDOM.dispatchEvent(ev);
}

describe("editor-context chords (appendix A)", () => {
  it("B57-1: 重做 answers BOTH appendix-A chords on Windows (Ctrl+Y and Ctrl+Shift+Z)", () => {
    // The 编辑 menu printed Ctrl+Shift+Z and appendix A froze
    // 「Ctrl+Z / Ctrl+Y(及 Ctrl+Shift+Z)」, but CodeMirror's historyKeymap spells the
    // second one as a *mac* alias (`Mod-y` with `mac:"Mod-Shift-z"`) plus a
    // linux-only entry — so on Windows the printed chord ran nothing. The 键位
    // view would have kept showing a dead key (FR-nav-06 in a new costume).
    const view = mounted("one\ntwo");
    const before = view.state.doc.toString();
    view.dispatch({ changes: { from: 0, to: 3, insert: "1" } }); // "one" -> "1"
    expect(view.state.doc.toString()).toBe("1\ntwo");
    // Ctrl+Z
    press(view, "z", { code: "KeyZ", keyCode: 90, ctrl: true });
    expect(view.state.doc.toString()).toBe(before);
    // Ctrl+Y
    press(view, "y", { code: "KeyY", keyCode: 89, ctrl: true });
    expect(view.state.doc.toString()).toBe("1\ntwo");
    // Ctrl+Shift+Z — the chord the menu prints, back to the undone state first
    press(view, "z", { code: "KeyZ", keyCode: 90, ctrl: true });
    expect(view.state.doc.toString()).toBe(before);
    press(view, "Z", { code: "KeyZ", keyCode: 90, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "Ctrl+Shift+Z must redo on Windows").toBe("1\ntwo");
    view.destroy();
  });

  it("Ctrl+0 turns a heading back into a paragraph", () => {
    const view = mounted("## Title\nbody");
    view.dispatch({ selection: { anchor: 3 } });
    press(view, "0", { code: "Digit0", keyCode: 48, ctrl: true });
    expect(view.state.doc.toString()).toBe("Title\nbody");
    view.destroy();
  });

  it("Ctrl+Shift+K deletes the caret line", () => {
    const view = mounted("keep\ndrop\nkeep2");
    view.dispatch({ selection: { anchor: 5 } });
    press(view, "K", { code: "KeyK", keyCode: 75, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("keep\nkeep2");
    view.destroy();
  });

  it("Ctrl+Shift+Up / Ctrl+Shift+Down move the caret line", () => {
    const view = mounted("a\nb\nc");
    view.dispatch({ selection: { anchor: 3 } }); // caret on "b"
    press(view, "ArrowUp", { code: "ArrowUp", keyCode: 38, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("b\na\nc");
    press(view, "ArrowDown", { code: "ArrowDown", keyCode: 40, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("a\nb\nc");
    view.destroy();
  });

  it("Ctrl+D adds the next occurrence of the word as a selection", () => {
    const view = mounted("cat cat cat");
    view.dispatch({ selection: { anchor: 0, head: 3 } });
    press(view, "d", { code: "KeyD", keyCode: 68, ctrl: true });
    expect(view.state.selection.ranges.length).toBe(2);
    expect(view.state.selection.ranges[1]!.from).toBe(4);
    view.destroy();
  });

  it("Ctrl+/ comments and uncomments the caret line", () => {
    const view = mounted("正文内容\nnext");
    view.dispatch({ selection: { anchor: 1 } });
    // '/' has keyCode 191 in browsers; the unshifted key is "/".
    press(view, "/", { code: "Slash", keyCode: 191, ctrl: true });
    expect(view.state.doc.toString()).toBe("<!-- 正文内容 -->\nnext");
    press(view, "/", { code: "Slash", keyCode: 191, ctrl: true });
    expect(view.state.doc.toString()).toBe("正文内容\nnext");
    view.destroy();
  });

  it("Ctrl+/ over a multi-line selection comments each line", () => {
    const view = mounted("a\n\nb");
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    press(view, "/", { code: "Slash", keyCode: 191, ctrl: true });
    expect(view.state.doc.toString()).toBe("<!-- a -->\n\n<!-- b -->");
    view.destroy();
  });

  // appendix A: 标题升/降 = Ctrl+Shift+. / Ctrl+Shift+,.
  // On a US layout Shift+. emits key=">" while the physical key is Period
  // (keyCode 188/190). CodeMirror falls back to its unshifted keyCode table, so
  // the binding written as `Mod-Shift-.` matches; a binding written as `Mod->`
  // would only match layouts where `>` needs no Shift. Both real event shapes are
  // asserted below (US: key=">"; layouts where `.` is a shifted key: key=".").
  it("Ctrl+Shift+. promotes the caret heading (and paragraph => H1)", () => {
    const view = mounted("paragraph\n## H2");
    view.dispatch({ selection: { anchor: 2 } });
    press(view, ">", { code: "Period", keyCode: 190, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("# paragraph\n## H2");
    view.dispatch({ selection: { anchor: 14 } });
    press(view, ">", { code: "Period", keyCode: 190, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("# paragraph\n### H2");
    view.destroy();
  });

  it("Ctrl+Shift+, demotes the caret heading (and H1 => paragraph)", () => {
    const view = mounted("### H3\n# H1");
    view.dispatch({ selection: { anchor: 2 } });
    press(view, "<", { code: "Comma", keyCode: 188, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("## H3\n# H1");
    view.dispatch({ selection: { anchor: 9 } });
    press(view, "<", { code: "Comma", keyCode: 188, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("## H3\nH1");
    view.destroy();
  });

  it("heading bump chords resolve from the unshifted key name too", () => {
    // layout where `.` is typed without Shift => key="." with shiftKey still set
    const view = mounted("## H2");
    view.dispatch({ selection: { anchor: 3 } });
    press(view, ".", { code: "Period", keyCode: 190, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("### H2");
    view.destroy();
  });

  it("the heading ladder stops at H6 up and at paragraph down", () => {
    const view = mounted("###### H6\nplain");
    view.dispatch({ selection: { anchor: 3 } });
    press(view, ">", { code: "Period", keyCode: 190, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("###### H6\nplain");
    view.dispatch({ selection: { anchor: 12 } });
    press(view, "<", { code: "Comma", keyCode: 188, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("###### H6\nplain");
    view.destroy();
  });

  // FR-ed-03: Ctrl+L 选行, Ctrl+Shift+M 扩到语法块. CodeMirror ships both
  // commands but under different keys (Alt-l / Mod-i), so these chords used to be
  // documented and dead.
  it("Ctrl+L selects the whole caret line", () => {
    const view = mounted("first line\nsecond line\n");
    view.dispatch({ selection: { anchor: 14 } }); // inside "second line"
    press(view, "l", { code: "KeyL", keyCode: 76, ctrl: true });
    const sel = view.state.selection.main;
    // CM's selectLine takes the line plus its line break, so a repeat press
    // extends to the next line instead of stalling
    expect(view.state.sliceDoc(sel.from, sel.to)).toBe("second line\n");
    press(view, "l", { code: "KeyL", keyCode: 76, ctrl: true });
    expect(view.state.selection.ranges.length).toBe(1);
    expect(view.state.sliceDoc(sel.from, view.state.selection.main.to)).toBe("second line\n");
    view.destroy();
  });

  it("Ctrl+Shift+M expands the selection to the enclosing syntax node", () => {
    const view = mounted("para one\n\n## heading text\n\nbody");
    view.dispatch({ selection: { anchor: 15 } }); // inside the heading
    press(view, "M", { code: "KeyM", keyCode: 77, ctrl: true, shift: true });
    const sel = view.state.selection.main;
    // the ATX heading node covers the whole heading line
    expect(view.state.sliceDoc(sel.from, sel.to)).toContain("heading text");
    view.destroy();
  });

  // FR-ed-07: Ctrl+Alt+T 插入表格模板 (3 columns × 3 body rows).
  it("Ctrl+Alt+T inserts a 3x3 table template and puts the caret in the first header cell", () => {
    const view = mounted("intro text");
    view.dispatch({ selection: { anchor: 0 } });
    press(view, "t", { code: "KeyT", keyCode: 84, ctrl: true, alt: true });
    const doc = view.state.doc.toString();
    // the table is a separate block: the existing paragraph keeps its own line
    expect(doc.split("\n").length).toBe(7);
    expect(doc).toContain("|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n|  |  |  |");
    // caret is inside the first header cell, so typing names the column straight away
    const head = view.state.selection.main.head;
    expect(doc.slice(0, head)).toMatch(/\|\s$/);
    view.destroy();
  });

  it("Ctrl+Alt+T on a blank line fills that line and still lands in the first cell", () => {
    const view = mounted("para\n\nnext");
    view.dispatch({ selection: { anchor: 5 } }); // the empty middle line
    press(view, "t", { code: "KeyT", keyCode: 84, ctrl: true, alt: true });
    const doc = view.state.doc.toString();
    expect(doc.startsWith("para\n|  |  |  |\n| --- | --- | --- |\n")).toBe(true);
    expect(doc.endsWith("\nnext")).toBe(true);
    expect(view.state.selection.main.head).toBe(7); // inside the first header cell
    view.destroy();
  });

  // FR-ed-07: Tab / Shift+Tab jump between table cells.
  it("Tab moves through the cells of a row and wraps into the next row", () => {
    const view = mounted("| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |");
    view.dispatch({ selection: { anchor: 2 } }); // inside cell a
    press(view, "Tab", { code: "Tab", keyCode: 9 });
    expect(view.state.selection.main.head).toBe(5); // start of cell b
    press(view, "Tab", { code: "Tab", keyCode: 9 });
    expect(view.state.selection.main.head).toBe(9); // start of cell c
    press(view, "Tab", { code: "Tab", keyCode: 9 });
    // end of the row: wrap to the first cell of the next row, no indent added
    expect(view.state.selection.main.head).toBe(15);
    expect(view.state.doc.toString()).toBe("| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |");
    view.destroy();
  });

  it("Shift+Tab walks back through the cells and into the previous row", () => {
    const view = mounted("| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |");
    view.dispatch({ selection: { anchor: 15 } }); // first cell of row 2
    press(view, "Tab", { code: "Tab", keyCode: 9, shift: true });
    expect(view.state.selection.main.head).toBe(9); // last cell of row 1
    press(view, "Tab", { code: "Tab", keyCode: 9, shift: true });
    expect(view.state.selection.main.head).toBe(5);
    view.destroy();
  });

  it("Tab indents normally outside a table row (the binding defers)", () => {
    const view = mounted("plain text");
    view.dispatch({ selection: { anchor: 0 } });
    press(view, "Tab", { code: "Tab", keyCode: 9 });
    expect(view.state.doc.toString()).not.toBe("plain text");
    expect(view.state.selection.main.head).toBeGreaterThan(0);
    view.destroy();
  });

  it("an escaped pipe does not create a cell boundary", () => {
    const view = mounted("| a \\| b | c |");
    view.dispatch({ selection: { anchor: 2 } });
    press(view, "Tab", { code: "Tab", keyCode: 9 });
    expect(view.state.selection.main.head).toBe(10); // the cell holding "c"
    view.destroy();
  });
});

describe("no editor chord is shadowed by the global keymap", () => {
  it("editor-owned chords never appear in the global table", () => {
    // Alt+Z *is* global (view.wordWrap is an app command, no editor needed).
    // Everything else in this family is editor-owned and must not appear in the
    // global table, where preventDefault would eat it before CodeMirror sees it.
    const globalAccels = new Set(SUBLIME_BINDINGS.map((b) => b.accelerator));
    for (const a of ["Mod+0", "Mod+D", "Mod+Shift+K", "Mod+Shift+Up", "Mod+Shift+Down", "Mod+/", "Mod+Shift+.", "Mod+Shift+,", "Mod+Shift+>", "Mod+Shift+<", "Mod+L", "Mod+Shift+M", "Mod+Alt+T"]) {
      expect([...globalAccels], `${a} must stay editor-owned`).not.toContain(a);
    }
    expect([...globalAccels]).toContain("Alt+Z");
    // and the zoom family stays global (it is a view command, not editor text)
    expect([...globalAccels]).toContain("Mod+Numpad0");
    // Ctrl+Shift+W is a window command, not an editor command: global by design
    expect([...globalAccels]).toContain("Mod+Shift+W");
  });
});
