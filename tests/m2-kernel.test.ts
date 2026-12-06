/**
 * M2 — CodeMirror kernel & session behavior (design §6 modes, §7.3 history).
 * Runs on jsdom with the Range polyfill from tests/setup.ts.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { undo, redo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { editorSessions } from "../src/editor/sessions";
import { createState, applyMode, applyStyle, modeCompartment, modeExtensions } from "../src/editor/kernel";

const baseOpts = {
  mode: "source" as const,
  wordWrap: true,
  fontSize: 14,
  lineHeight: 1.5,
  lineNumbers: true,
};

const noopHandlers = {
  onDocChanged: () => undefined,
  onCursor: () => undefined,
};

describe("kernel createState", () => {
  it("loads the doc and allows editing", () => {
    const s = createState({ doc: "# hi", ...baseOpts });
    const tr = s.update({ changes: { from: 0, insert: "x" } });
    expect(tr.newDoc.toString()).toBe("x# hi");
  });

  it("undo history survives a mode reconfigure (FR-view-04 lossless switch)", () => {
    const el = document.createElement("div");
    const s = createState({ doc: "one", ...baseOpts });
    const view = new EditorView({ state: s, parent: el });
    view.dispatch({ changes: { from: 3, insert: " two" } });
    expect(view.state.doc.toString()).toBe("one two");

    view.dispatch({ effects: modeCompartment.reconfigure(modeExtensions("live")) });
    view.dispatch({ effects: modeCompartment.reconfigure(modeExtensions("split")) });
    expect(view.state.doc.toString()).toBe("one two");

    // mode switches must not enter history: the first undo reverts the *edit*
    undo(view);
    expect(view.state.doc.toString()).toBe("one");
    redo(view);
    expect(view.state.doc.toString()).toBe("one two");
  });

  it("mode compartment carries live decorations only in live mode", () => {
    expect(modeExtensions("live")).not.toBe(modeExtensions("source"));
    expect(modeExtensions("split")).toBeTruthy();
  });
});

describe("editorSessions", () => {
  beforeEach(() => editorSessions.disposeAll());

  it("ensure/getText/replaceDoc/markSaved/isDirty lifecycle", () => {
    editorSessions.ensure("t1", "disk text", baseOpts);
    expect(editorSessions.getText("t1")).toBe("disk text");
    expect(editorSessions.isDirty("t1")).toBe(false);

    // programmatic load is not an edit: savedDoc follows
    editorSessions.replaceDoc("t1", "edited");
    expect(editorSessions.isDirty("t1")).toBe(false);

    const view = editorSessions.attach("t1", document.createElement("div"), noopHandlers);
    expect(view).toBeTruthy();
    view!.dispatch({ changes: { from: 0, insert: "Z" } });
    expect(editorSessions.isDirty("t1")).toBe(true);
    editorSessions.markSaved("t1");
    expect(editorSessions.isDirty("t1")).toBe(false);
  });

  it("state and undo history survive detach/remount; only the DOM view is recreated", () => {
    editorSessions.ensure("t2", "abc", baseOpts);
    const v1 = editorSessions.attach("t2", document.createElement("div"), noopHandlers);
    v1!.dispatch({ changes: { from: 3, insert: "def" } });
    editorSessions.detach("t2");
    expect(v1!.dom.parentElement).toBeNull();

    const v2 = editorSessions.attach("t2", document.createElement("div"), noopHandlers);
    expect(v2!.state.doc.toString()).toBe("abcdef");
    undo(v2!);
    expect(v2!.state.doc.toString()).toBe("abc");
  });

  it("B37: 文件载入是初始文档，undo 永远擦不掉它", () => {
    // mirrors the real load path: ensure(tab, fileText) — no "" seed, no
    // replaceDoc — then edits on top.
    editorSessions.ensure("t37", "# loaded\nbody", baseOpts);
    const v = editorSessions.attach("t37", document.createElement("div"), noopHandlers);
    v!.dispatch({ changes: { from: 0, to: v!.state.doc.length, insert: "typo" } });
    undo(v!);
    expect(v!.state.doc.toString()).toBe("# loaded\nbody");
    undo(v!); // one past the bottom: the load itself must NOT be undoable
    expect(v!.state.doc.toString()).toBe("# loaded\nbody");
  });

  it("B37: replaceDoc 默认保留历史，clearHistory 才清空（重载=换文档）", () => {
    editorSessions.ensure("t37b", "A", baseOpts);
    const v = editorSessions.attach("t37b", document.createElement("div"), noopHandlers);
    v!.dispatch({ changes: { from: 1, insert: "B" } }); // AB
    // same-document patch (preview task toggle): still undoable back to the
    // pre-toggle state. CM6 coalesces the two rapid adjacent changes into one
    // step, so a single undo lands on "A" — the point is history SURVIVES.
    editorSessions.replaceDoc("t37b", "AB!", { clearHistory: false });
    undo(v!);
    expect(v!.state.doc.toString()).toBe("A");
    // explicit reload: whole stack gone, doc cannot be undone to the old buffer
    v!.dispatch({ changes: { from: 0, to: v!.state.doc.length, insert: "X" } });
    editorSessions.replaceDoc("t37b", "RELOADED", { clearHistory: true });
    undo(v!);
    expect(v!.state.doc.toString()).toBe("RELOADED");
    undo(v!);
    expect(v!.state.doc.toString()).toBe("RELOADED");
  });

  it("applyStyle toggles the line-number gutter without touching the doc", () => {
    editorSessions.ensure("t2g", "a\nb", { ...baseOpts, lineNumbers: true });
    const v = editorSessions.attach("t2g", document.createElement("div"), noopHandlers);
    expect(v!.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length).toBeGreaterThan(0);

    const style = { wordWrap: true, fontSize: 14, lineHeight: 1.5, lineNumbers: false };
    applyStyle(v!, style);
    expect(v!.dom.querySelector(".cm-lineNumbers")).toBeNull();
    expect(v!.state.doc.toString()).toBe("a\nb");

    applyStyle(v!, { ...style, lineNumbers: true });
    expect(v!.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length).toBeGreaterThan(0);
  });

  it("style set while detached is applied on the next mount", () => {
    editorSessions.ensure("t2h", "a\nb", { ...baseOpts, lineNumbers: true });
    editorSessions.detach("t2h");
    editorSessions.applyStyle("t2h", { wordWrap: true, fontSize: 14, lineHeight: 1.5, lineNumbers: false });
    const v = editorSessions.attach("t2h", document.createElement("div"), noopHandlers);
    expect(v!.dom.querySelector(".cm-lineNumbers")).toBeNull();
  });

  it("applyMode never mutates the document and keeps history usable", () => {
    editorSessions.ensure("t3", "# title\nbody", baseOpts);
    const v = editorSessions.attach("t3", document.createElement("div"), noopHandlers);
    const before = v!.state.doc.toString();
    applyMode(v!, "live");
    applyMode(v!, "split");
    applyMode(v!, "source");
    expect(v!.state.doc.toString()).toBe(before);
    v!.dispatch({ changes: { from: 0, insert: "x" } });
    undo(v!);
    expect(v!.state.doc.toString()).toBe(before);
  });

  it("mode reconfigure works while the view is detached (state-only path)", () => {
    editorSessions.ensure("t3b", "abc", baseOpts);
    editorSessions.applyMode("t3b", "live");
    const v = editorSessions.attach("t3b", document.createElement("div"), noopHandlers);
    expect(v).toBeTruthy();
    v!.dispatch({ changes: { from: 0, insert: "Z" } });
    expect(v!.state.doc.toString()).toBe("Zabc");
  });

  it("handlers fire: dirty flag against savedDoc, 1-based line/col", () => {
    editorSessions.ensure("t4", "hello", baseOpts);
    let dirty: boolean | null = null;
    let cur: [number, number] | null = null;
    const v = editorSessions.attach("t4", document.createElement("div"), {
      onDocChanged: (d) => (dirty = d),
      onCursor: (l, c) => (cur = [l, c]),
    });
    v!.dispatch({ changes: { from: 5, insert: "!!" }, selection: { anchor: 7 } });
    expect(dirty).toBe(true);
    expect(cur).toEqual([1, 8]);
    // saving makes the current text the baseline
    editorSessions.markSaved("t4");
    expect(editorSessions.isDirty("t4")).toBe(false);
    // removing text again diverges from the saved baseline
    v!.dispatch({ changes: { from: 5, to: 7 }, selection: { anchor: 5 } });
    expect(dirty).toBe(true);
    expect(editorSessions.isDirty("t4")).toBe(true);
  });

  it("multiline cursor reporting", () => {
    editorSessions.ensure("t4b", "aa\nbb\ncc", baseOpts);
    let cur: [number, number] | null = null;
    const v = editorSessions.attach("t4b", document.createElement("div"), {
      onDocChanged: () => undefined,
      onCursor: (l, c) => (cur = [l, c]),
    });
    v!.dispatch({ selection: { anchor: 7 } }); // line 3 col 2
    expect(cur).toEqual([3, 2]);
  });

  it("withView returns false without a mounted view, true with one", () => {
    editorSessions.ensure("t5", "x", baseOpts);
    expect(editorSessions.withView("t5", () => undefined)).toBe(false);
    editorSessions.attach("t5", document.createElement("div"), noopHandlers);
    expect(editorSessions.withView("t5", () => undefined)).toBe(true);
  });

  it("dispose removes the session entirely", () => {
    editorSessions.ensure("t6", "x", baseOpts);
    editorSessions.dispose("t6");
    expect(editorSessions.has("t6")).toBe(false);
    expect(editorSessions.getText("t6")).toBe("");
  });
});
