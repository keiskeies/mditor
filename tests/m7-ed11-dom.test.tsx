/**
 * FR-ed-11 / FR-file-13 — DOM-level tests (B63).
 *
 * What the pure model suite (`m7-ed11.test.ts`) cannot prove:
 *  1. that the kernel really installs the paste filter, and that the *same*
 *     filter also runs on CodeMirror's **text-drop** path — the one-seam ruling
 *     (裁决 36). These tests drive real DOM events into a mounted `EditorView`,
 *     so a kernel that dropped the facet, or a CodeMirror upgrade that renamed
 *     the seam, fails here instead of silently losing the feature.
 *  2. that `dropCursor()` paints a drop caret — the feedback that makes
 *     拖放选区 usable at all (裁决 37).
 *  3. that the app's window-level drop handler claims *file* drops (and prevents
 *     the window-navigate default) while leaving internal text drags to
 *     CodeMirror — the reason `dragDropEnabled: false` is in `tauri.conf.json`.
 *
 * jsdom provides no `DragEvent`, `ClipboardEvent` or `DataTransfer` (verified in
 * this environment: all three are `undefined`), so the payloads below are
 * hand-built objects exposing exactly the members the real handlers read. That is
 * a limitation of the test environment, not of the code under test — and it is
 * why the event *names*, the target nodes and the handler chain are the real
 * ones, never stubbed.
 *
 * Two measured environment facts that shape the expectations below:
 *  - CodeMirror keeps **LF internally** even when `EditorState.lineSeparator` is
 *    `"\r\n"` (probed: `lineBreak === "\r\n"` but `doc.toString()` joins with
 *    `"\n"` and line offsets never contain a `\r`). CRLF lives in `fs.rs`, which
 *    converts on read and write, so a trim edit can never cut into a `\r`.
 *  - `Range.getClientRects` is faked in `tests/setup.ts` (8×16 px at the origin),
 *    so `posAtCoords` resolves to a *fixed but not necessarily obvious* position.
 *    The drop expectations are therefore written about the **inserted text**, not
 *    about the insertion column.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createElement } from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";

import { createState } from "../src/editor/kernel";
import { editorSessions } from "../src/editor/sessions";
import { useTabs, useUi } from "../src/app/stores";
import { useWorkspace } from "../src/fs/docs";
import { commands } from "../src/app/commands";
import { registerEditCommands } from "../src/editor/editCommands";
import { trimTrailingWhitespace } from "../src/editor/mdFormat";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { TabBar } from "../src/panels/tabs";
import { TAB_DRAG_TYPE } from "../src/editor/frEd11Model";
import {
  dropPayloadOf,
  droppedPathCandidates,
  installWindowDropHandling,
  looksLikePath,
} from "../src/editor/dropLinks";

// ---------------------------------------------------------------------------
// synthetic payload helpers (see file header for why they are hand-built)
// ---------------------------------------------------------------------------

interface FakeDataTransfer {
  types: string[];
  files: Array<{ name: string }>;
  effectAllowed: string;
  dropEffect: string;
  getData(kind: string): string;
  setData(kind: string, value: string): void;
}

function fakeTransfer(init: {
  types: string[];
  text?: string;
  urilist?: string;
  files?: string[];
}): FakeDataTransfer {
  const store = new Map<string, string>();
  if (init.text !== undefined) {
    store.set("text/plain", init.text);
    // CodeMirror's own drop handler asks for "Text" (view index.js L5184), the
    // legacy spelling that real browsers still answer.
    store.set("Text", init.text);
  }
  if (init.urilist !== undefined) store.set("text/uri-list", init.urilist);
  const types = [...init.types];
  return {
    types,
    files: (init.files ?? []).map((name) => ({ name })),
    effectAllowed: "uninitialized",
    dropEffect: "none",
    getData: (kind: string) => store.get(kind) ?? "",
    setData: (kind: string, value: string) => {
      store.set(kind, value);
      if (!types.includes(kind)) types.push(kind);
    },
  };
}

interface SyntheticDragEvent extends Event {
  dataTransfer: FakeDataTransfer;
  clientX: number;
  clientY: number;
  relatedTarget: EventTarget | null;
}

function dragEvent(type: string, dt: FakeDataTransfer, x = 12, y = 12): SyntheticDragEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as SyntheticDragEvent;
  ev.dataTransfer = dt;
  ev.clientX = x;
  ev.clientY = y;
  ev.relatedTarget = null;
  return ev;
}

/** let CodeMirror's measure / requestAnimationFrame passes settle */
async function frames(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }
  await new Promise((r) => setTimeout(r, 0));
}

// ---------------------------------------------------------------------------
// editor fixture: a real mounted view through the app's own session store, so
// the drop handler resolves the *active* tab exactly as in production
// ---------------------------------------------------------------------------

let seq = 0;

function mountEditor(doc: string): { view: EditorView; cleanup: () => void } {
  const id = `tab-drop-${++seq}`;
  useTabs.getState().open({ id, path: "/Root/doc.md" });
  editorSessions.ensure(id, doc, {
    mode: "source",
    wordWrap: false,
    fontSize: 14,
    lineHeight: 1.5,
    lineNumbers: true,
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const view = editorSessions.attach(id, container, {
    onDocChanged: () => {},
    onCursor: () => {},
  });
  if (!view) throw new Error("session attach failed");
  return { view, cleanup: () => container.remove() };
}

const SEED = {
  "notes/b.md": "# B\n\nbody\n",
  "pic.png": "not really a png\n",
};

let teardownDrop: (() => void) | null = null;

function clearToasts(): void {
  useUi.setState({ toasts: [] });
}
function toastTexts(): string[] {
  return useUi.getState().toasts.map((x) => x.msg);
}

beforeEach(() => {
  setBridge(createWebBridge({ seed: SEED }));
  useTabs.getState().closeAll();
  editorSessions.disposeAll();
  useWorkspace.getState().setRoot("/Root");
  clearToasts();
  registerEditCommands();
});

afterEach(() => {
  teardownDrop?.();
  teardownDrop = null;
  editorSessions.disposeAll();
  useTabs.getState().closeAll();
});

/* ------------------------------------------------------------------ *
 * 1. the paste seam is really in the kernel
 * ------------------------------------------------------------------ */

describe("paste path — the kernel really wires the filter", () => {
  it("a real paste event re-indents the pasted block to the caret's indent", async () => {
    // caret at the end of an indented blank line — the everyday "paste a list into
    // this list item" shape, and the one where the caret's own indent is the
    // unambiguous baseline (with the caret at column 1 there is no indent context
    // before it, which is why 裁决 39 measures the line's leading run)
    const { view, cleanup } = mountEditor("top\n  \n");
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: FakeDataTransfer;
    };
    ev.clipboardData = fakeTransfer({ types: ["text/plain"], text: "one\ntwo" });
    view.contentDOM.dispatchEvent(ev);
    await frames(2);
    // the first line continues from the caret (already indented, so it must not be
    // indented again); the continuation lines carry the caret's indent
    expect(view.state.doc.toString()).toBe("top\n  one\n  two\n");
    cleanup();
  });

  it("the block's own common indent is stripped before the caret indent is applied", async () => {
    const { view, cleanup } = mountEditor("top\n  \n");
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: FakeDataTransfer;
    };
    // a block copied out of a deeper level: keeping its 4-space run *and* adding
    // the caret's 2 would double-indent it
    ev.clipboardData = fakeTransfer({ types: ["text/plain"], text: "    deep\n    deeper" });
    view.contentDOM.dispatchEvent(ev);
    await frames(2);
    expect(view.state.doc.toString()).toBe("top\n  deep\n  deeper\n");
    cleanup();
  });

  it("the kernel state exposes exactly one clipboardInputFilter, and it behaves", () => {
    const st = createState({
      doc: "a\n",
      mode: "source",
      wordWrap: false,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: true,
    });
    const filters = st.facet(EditorView.clipboardInputFilter);
    expect(filters.length).toBe(1);
    const run = filters[0]!;
    // CRLF / lone CR normalised: a stray \r would be written back by fs.rs as a
    // real line break, i.e. every pasted line would gain a blank twin
    const plain = EditorState.create({ doc: "base\n" });
    expect(run("x\r\ny", plain)).toBe("x\ny");
    expect(run("x\ry", plain)).toBe("x\ny");
    expect(run("x\r\r\n\ny", plain)).toBe("x\n\n\ny");
    // and the re-indent half, measured against an indented caret line
    const indented = EditorState.create({ doc: "  base\n" });
    expect(run("p\nq", indented)).toBe("p\n  q");
  });

  it("a text *drop* goes through the same filter (裁决 36: one seam)", async () => {
    const { view, cleanup } = mountEditor("head\n  keep\n");
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    // no `files` in the payload, so CodeMirror takes getData("Text") → dropText,
    // which runs the *same* facet as paste (view index.js L5142 vs L4958)
    const ev = dragEvent("drop", fakeTransfer({ types: ["text/plain"], text: "drop\rme" }), 20, 20);
    view.contentDOM.dispatchEvent(ev);
    await frames(2);
    const after = view.state.doc.toString();
    // without the filter, the \r would survive as a literal character in the line
    expect(after.includes("\r")).toBe(false);
    // and the continuation line carries the caret line's indent — i.e. the whole
    // of `transformPastedText` ran, not just the newline normalisation
    expect(after).toMatch(/drop\n {2}me/);
    cleanup();
  });
});

/* ------------------------------------------------------------------ *
 * 2. drop caret (拖放选区)
 * ------------------------------------------------------------------ */

describe("FR-ed-11 拖放选区 — drop caret feedback (裁决 37)", () => {
  it("dragging over the editor paints .cm-dropCursor, leaving removes it", async () => {
    const { view, cleanup } = mountEditor("drag me\nsecond\n");
    const dt = fakeTransfer({ types: ["text/plain"] });
    view.contentDOM.dispatchEvent(dragEvent("dragover", dt, 10, 10));
    // the cursor node is created in the measure pass (view index.js L9740–9743),
    // so let the frame loop run
    await frames(4);
    // it is appended to `scrollDOM`, not `contentDOM`, which is exactly why the
    // feedback survives a scroll during the drag
    expect(view.scrollDOM.querySelector(".cm-dropCursor")).not.toBeNull();

    // and leaving must remove it, or the caret lies about where the drop lands;
    // `dragleave` only counts when the target is the content or the relatedTarget
    // is outside it (view index.js L9787–9790)
    view.contentDOM.dispatchEvent(dragEvent("dragleave", dt));
    await frames(4);
    expect(view.scrollDOM.querySelector(".cm-dropCursor")).toBeNull();
    cleanup();
  });
});

/* ------------------------------------------------------------------ *
 * 3. window-level file drops (FR-file-13)
 * ------------------------------------------------------------------ */

describe("FR-file-13 — window drop handling with dragDropEnabled:false", () => {
  it("payload helpers: what counts as a path candidate at all", () => {
    const p = dropPayloadOf(
      dragEvent("drop", fakeTransfer({ types: ["text/plain"], text: "hello" })) as unknown as DragEvent,
    );
    expect(p.types).toEqual(["text/plain"]);
    expect(looksLikePath("some sentence about drag and drop")).toBe(false);
    expect(looksLikePath("drag and drop")).toBe(false);
    expect(looksLikePath("C:\\Users\\me\\note.md")).toBe(true);
    expect(looksLikePath("\\\\share\\team\\a.md")).toBe(true);
    expect(looksLikePath("/home/me/note.md")).toBe(true);
    expect(looksLikePath("/Root")).toBe(true); // a single-segment root is a real directory
    expect(looksLikePath("/")).toBe(false);
    expect(looksLikePath("note.md")).toBe(false); // no directory to resolve against
    expect(looksLikePath('a"b|c')).toBe(false);
    expect(droppedPathCandidates({ types: [], urilist: "file:///C:/a/b.md", plain: "", fileNames: [] })).toEqual([
      "C:/a/b.md",
    ]);
    expect(
      droppedPathCandidates({ types: [], urilist: "file:///C:/a%20b.md", plain: "C:\\x.md", fileNames: [] }),
    ).toEqual(["C:/a b.md", "C:\\x.md"]);
  });

  it("a file drop is claimed by the app: default prevented, root-relative link inserted", async () => {
    teardownDrop = installWindowDropHandling();
    const { view, cleanup } = mountEditor("para\n");
    const ev = dragEvent("drop", fakeTransfer({ types: ["Files", "text/plain"], text: "/Root/notes/b.md" }), 30, 30);
    window.dispatchEvent(ev);
    // otherwise WebView2's default action is to *navigate the window* to the file,
    // replacing the whole editing session with a document view
    expect(ev.defaultPrevented).toBe(true);
    await frames(2);
    // label = file name without the extension; target root-relative so the link
    // still works after the folder is moved (FR-file-13 / 裁决 42)
    expect(view.state.doc.toString()).toBe("[b](notes/b.md)para\n");
    expect(toastTexts().some((m) => /已插入|Inserted/.test(m))).toBe(true);
    cleanup();
  });

  it("an image drop becomes an image link, not a text link", async () => {
    teardownDrop = installWindowDropHandling();
    const { view, cleanup } = mountEditor("shot\n");
    window.dispatchEvent(
      dragEvent("drop", fakeTransfer({ types: ["Files", "text/plain"], text: "/Root/pic.png" }), 5, 5),
    );
    await frames(2);
    expect(view.state.doc.toString()).toBe("![pic](pic.png)shot\n");
    cleanup();
  });

  it("an internal selection drag is left to CodeMirror (not claimed, not prevented)", () => {
    teardownDrop = installWindowDropHandling();
    const ev = dragEvent("drop", fakeTransfer({ types: ["text/plain"], text: "moved" }), 5, 5);
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it("a folder drop opens it as the workspace root", async () => {
    teardownDrop = installWindowDropHandling();
    useWorkspace.getState().setRoot(null);
    window.dispatchEvent(
      dragEvent("drop", fakeTransfer({ types: ["Files", "text/plain"], text: "/Root" }), 5, 5),
    );
    await frames(2);
    expect(useWorkspace.getState().rootPath).toBe("/Root");
    expect(toastTexts().some((m) => /工作区|workspace/i.test(m))).toBe(true);
  });

  it("an unresolvable drop inserts nothing and warns instead of guessing", async () => {
    teardownDrop = installWindowDropHandling();
    const { view, cleanup } = mountEditor("keep\n");
    window.dispatchEvent(
      dragEvent(
        "drop",
        fakeTransfer({ types: ["Files", "text/plain"], text: "C:\\definitely\\not\\here.md", files: ["ghost.md"] }),
        5,
        5,
      ),
    );
    await frames(2);
    expect(view.state.doc.toString()).toBe("keep\n");
    expect(toastTexts().some((m) => /无法解析|Could not resolve/.test(m))).toBe(true);
    cleanup();
  });

  it("teardown removes the listeners, so a stale install cannot double-insert", async () => {
    const off = installWindowDropHandling();
    off();
    const { view, cleanup } = mountEditor("x\n");
    window.dispatchEvent(
      dragEvent("drop", fakeTransfer({ types: ["Files", "text/plain"], text: "/Root/notes/b.md" }), 5, 5),
    );
    await frames(2);
    expect(view.state.doc.toString()).toBe("x\n");
    cleanup();
  });
});

/* ------------------------------------------------------------------ *
 * 4. the trim command, through the command bus
 * ------------------------------------------------------------------ */

describe("FR-ed-11 行尾空格清理命令 through the bus", () => {
  it("whole-document trim runs through the command and reports the count", async () => {
    const { view, cleanup } = mountEditor("x 1 \ny 2 \nz 3\t\n");
    await commands.run("edit.trimTrailingWhitespace");
    expect(view.state.doc.toString()).toBe("x 1\ny 2\nz 3\n");
    expect(toastTexts().some((m) => m.includes("3"))).toBe(true);
    cleanup();
  });

  it("a multi-line selection is scoped to the selected lines only", async () => {
    const { view, cleanup } = mountEditor("keep 1 \ncut 2 \ncut2 3 \ntail 4 ");
    view.dispatch({
      selection: { anchor: view.state.doc.line(2).from, head: view.state.doc.line(3).to },
    });
    await commands.run("edit.trimTrailingWhitespace");
    // lines 1 and 4 are outside the selection and must keep their run; the plan's
    // offsets are slice-relative, so this also proves the adapter re-anchors them
    expect(view.state.doc.toString()).toBe("keep 1 \ncut 2\ncut2 3\ntail 4 ");
    expect(toastTexts().some((m) => m.includes("2"))).toBe(true);
    cleanup();
  });

  it("hard breaks and fenced content are preserved and reported, not silently skipped", async () => {
    const { view, cleanup } = mountEditor("two  \n```\ncode  \n```");
    await commands.run("edit.trimTrailingWhitespace");
    expect(view.state.doc.toString()).toBe("two  \n```\ncode  \n```");
    expect(toastTexts().some((m) => /保留|kept/i.test(m))).toBe(true);
    cleanup();
  });

  it("a document with nothing to trim says so and changes nothing", async () => {
    const { view, cleanup } = mountEditor("clean\nlines\n");
    await commands.run("edit.trimTrailingWhitespace");
    expect(view.state.doc.toString()).toBe("clean\nlines\n");
    expect(toastTexts().some((m) => /没有|Nothing/i.test(m))).toBe(true);
    cleanup();
  });
});

/* ------------------------------------------------------------------ *
 * 6. FR-tab-01 拖拽换序 — the P1 half, real strip, real reducer
 * ------------------------------------------------------------------ */

describe("FR-tab-01 拖拽换序 — tab reorder through the real strip", () => {
  it("dragging a tab onto another slot reorders the store via the private transfer type", () => {
    useTabs.getState().open({ id: "t1", path: "/Root/a.md", name: "a.md" });
    useTabs.getState().open({ id: "t2", path: "/Root/b.md", name: "b.md" });
    useTabs.getState().open({ id: "t3", path: "/Root/c.md", name: "c.md" });
    const { unmount } = render(createElement(TabBar));
    const strip = screen.getByTestId("tabbar");
    const names = () => useTabs.getState().tabs.map((tb) => tb.name);
    expect(names()).toEqual(["a.md", "b.md", "c.md"]);

    const dt = fakeTransfer({ types: [] });
    const first = within(strip).getByTestId("tab-t1");
    const third = within(strip).getByTestId("tab-t3");
    fireEvent.dragStart(first, { dataTransfer: dt });
    // the strip advertises `move` (relocation, not duplication) and only ever puts
    // its private type on the transfer
    expect(dt.effectAllowed).toBe("move");
    expect(dt.getData(TAB_DRAG_TYPE)).toBe("t1");
    expect(dt.getData("text/plain")).toBe("");
    fireEvent.dragOver(third, { dataTransfer: dt });
    expect(dt.dropEffect).toBe("move");
    fireEvent.drop(third, { dataTransfer: dt });
    expect(names()).toEqual(["b.md", "c.md", "a.md"]);
    unmount();
  });

  it("dropping onto the same slot, or releasing outside the strip, changes nothing", () => {
    useTabs.getState().open({ id: "t1", path: "/Root/a.md", name: "a.md" });
    useTabs.getState().open({ id: "t2", path: "/Root/b.md", name: "b.md" });
    const { unmount } = render(createElement(TabBar));
    const strip = screen.getByTestId("tabbar");
    const names = () => useTabs.getState().tabs.map((tb) => tb.name);
    const before = names();

    const dt1 = fakeTransfer({ types: [] });
    const one = within(strip).getByTestId("tab-t1");
    fireEvent.dragStart(one, { dataTransfer: dt1 });
    fireEvent.dragOver(one, { dataTransfer: dt1 });
    fireEvent.drop(one, { dataTransfer: dt1 });
    expect(names()).toEqual(before); // fromIdx === toIdx → reorder keeps the store

    // a drag released somewhere else must leave the order alone as well
    const dt2 = fakeTransfer({ types: [] });
    fireEvent.dragStart(within(strip).getByTestId("tab-t1"), { dataTransfer: dt2 });
    fireEvent.dragEnd(within(strip).getByTestId("tab-t1"));
    fireEvent.drop(document.body, { dataTransfer: dt2 });
    expect(names()).toEqual(before);
    unmount();
  });

  it("the hovered tab shows the drop marker, and the marker is cleared afterwards", () => {
    useTabs.getState().open({ id: "t1", path: "/Root/a.md", name: "a.md" });
    useTabs.getState().open({ id: "t2", path: "/Root/b.md", name: "b.md" });
    const { unmount } = render(createElement(TabBar));
    const strip = screen.getByTestId("tabbar");
    const one = within(strip).getByTestId("tab-t1");
    const two = within(strip).getByTestId("tab-t2");
    const dt = fakeTransfer({ types: [] });
    fireEvent.dragStart(one, { dataTransfer: dt });
    // no marker on the source itself — the marker says "it lands to the left of here"
    expect(one.className).not.toContain("tab--droptarget");
    fireEvent.dragOver(two, { dataTransfer: dt });
    expect(two.className).toContain("tab--droptarget");
    fireEvent.drop(two, { dataTransfer: dt });
    expect(within(strip).getByTestId("tab-t2").className).not.toContain("tab--droptarget");
    expect(within(strip).getByTestId("tab-t1").className).not.toContain("tab--droptarget");
    unmount();
  });

  it("an external file drop onto the strip is not treated as a tab reorder", () => {
    useTabs.getState().open({ id: "t1", path: "/Root/a.md", name: "a.md" });
    useTabs.getState().open({ id: "t2", path: "/Root/b.md", name: "b.md" });
    const { unmount } = render(createElement(TabBar));
    const strip = screen.getByTestId("tabbar");
    // no dragStart from the strip, so `dragRef` is empty: an incoming file drag
    // must be left to the window-level handler (FR-file-13) untouched
    const dt = fakeTransfer({ types: ["Files", "text/plain"] });
    const before = useTabs.getState().tabs.map((tb) => tb.name);
    fireEvent.dragOver(within(strip).getByTestId("tab-t2"), { dataTransfer: dt });
    fireEvent.drop(within(strip).getByTestId("tab-t2"), { dataTransfer: dt });
    expect(useTabs.getState().tabs.map((tb) => tb.name)).toEqual(before);
    expect(within(strip).getByTestId("tab-t2").className).not.toContain("tab--droptarget");
    unmount();
  });
});

/* ------------------------------------------------------------------ *
 * 5. the two offset traps the adapter must not fall into
 * ------------------------------------------------------------------ */

describe("trim adapter: offsets and line breaks", () => {
  it("selection-scoped plans are slice-relative, so the adapter must re-anchor them", () => {
    // The model reports `from`/`to` relative to the **slice** it was handed. Using
    // those numbers directly against the document would trim near the top of the
    // file instead. `trimTrailingWhitespace` re-anchors through `doc.line(n).to`,
    // so the edits below carry absolute document offsets.
    // (One trailing space each: two would make them markdown hard breaks, which the
    // model deliberately protects.)
    const state = EditorState.create({ doc: "l1 a \nl2 b \nl3 c \nl4 d \n" });
    const sel = state.update({
      selection: { anchor: state.doc.line(3).from, head: state.doc.line(4).to },
    }).state;
    const out = trimTrailingWhitespace(sel);
    expect(out.scope).toBe("selection");
    expect(out.firstLine).toBe(3);
    expect(out.lastLine).toBe(4);
    expect(out.removedChars).toBe(2);
    const changes = out.spec!.changes as { from: number; to: number; insert: string }[];
    expect(changes.length).toBe(2);
    // absolute document offsets — the slice's own numbers would have been 4..5 and
    // 9..10, i.e. the runs on lines 1 and 2
    expect(changes[0]).toEqual({ from: sel.doc.line(3).to - 1, to: sel.doc.line(3).to, insert: "" });
    expect(changes[1]).toEqual({ from: sel.doc.line(4).to - 1, to: sel.doc.line(4).to, insert: "" });
    const after = sel.update(out.spec!).state.doc;
    expect(after.toJSON()).toEqual(["l1 a ", "l2 b ", "l3 c", "l4 d", ""]);
  });

  it("a CRLF document keeps its breaks because CodeMirror stores LF internally", () => {
    // Measured: with the `lineSeparator` facet, `lineBreak` is "\r\n" but the
    // document itself is LF-joined and no line offset contains a \r — which is
    // why `fs.rs` can canonicalise on read and restore CRLF on write. The trim
    // therefore can never eat a \r, and the toast count matches the visible chars.
    const state = EditorState.create({
      doc: "a \r\nb\t\r\nc",
      extensions: [EditorState.lineSeparator.of("\r\n")],
    });
    expect(state.lineBreak).toBe("\r\n");
    expect(state.doc.toJSON()).toEqual(["a ", "b\t", "c"]);
    const out = trimTrailingWhitespace(state);
    expect(out.removedChars).toBe(2);
    const after = state.update(out.spec!).state.doc;
    expect(after.toJSON()).toEqual(["a", "b", "c"]);
    expect(after.toString()).toBe("a\nb\nc"); // LF internally; CRLF on write
  });

  it("an empty selection falls back to the whole file (the save-time-cleanup case)", () => {
    const state = EditorState.create({ doc: "a  \nb  \n" }); // both are hard breaks
    const s2 = state.update({ selection: { anchor: state.doc.line(1).to } }).state;
    const out = trimTrailingWhitespace(s2);
    expect(out.scope).toBe("document");
    expect(out.firstLine).toBe(1);
    expect(out.lastLine).toBe(3);
    expect(out.spec).toBeNull();
    expect(out.keptHardBreaks).toBe(2);
  });
});
