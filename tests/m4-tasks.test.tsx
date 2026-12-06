/**
 * M4 task-checkbox write-back (FR-pv-01 "勾选回写文档", §6.3).
 *
 * Layer 1 — the pure source mapping (which line, what new text).
 * Layer 2 — the real PreviewPane click handler driving a real CodeMirror
 * session, so the write-back is provably undoable and dirties only the block
 * that was touched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { undo } from "@codemirror/commands";

import { isTaskLine, taskSourceLine, toggleTaskText, taskMarkerRange } from "../src/preview/tasks.js";
import { splitBlocks } from "../src/preview/blocks.js";
import { setBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { editorSessions } from "../src/editor/sessions.js";
import { useSettings } from "../src/app/settings.js";
import { PreviewPane } from "../src/preview/PreviewPane.js";
import { previewPipeline } from "../src/preview/pipeline.js";
import { clearPreviewCache } from "../src/preview/renderer.js";

describe("isTaskLine", () => {
  it("accepts every bullet form and both states", () => {
    for (const l of ["- [ ] a", "* [x] b", "+ [X] c", "1. [ ] d", "3) [x] e", "  - [ ] indented"]) {
      expect(isTaskLine(l)).toBe(true);
    }
  });

  it("rejects ordinary list items and prose", () => {
    for (const l of ["- plain", "[]", "[ ] text", "text [ ] x", "1. nope", "- []"]) {
      expect(isTaskLine(l)).toBe(false);
    }
  });

  it("an empty-label task still counts as a task line", () => {
    expect(isTaskLine("- [ ]")).toBe(true);
    expect(isTaskLine("code [ ] marker")).toBe(false);
  });
});

describe("toggleTaskText", () => {
  it("checks an unchecked item", () => {
    expect(toggleTaskText("- [ ] write tests")).toBe("- [x] write tests");
  });

  it("unchecks a checked item (lowercase x)", () => {
    expect(toggleTaskText("- [x] write tests")).toBe("- [ ] write tests");
  });

  it("unchecks uppercase X", () => {
    expect(toggleTaskText("* [X] done")).toBe("* [ ] done");
  });

  it("keeps indentation, marker and content byte-identical", () => {
    const src = "  1. [ ] **bold** item (keep)";
    const out = toggleTaskText(src)!;
    expect(out).toBe("  1. [x] **bold** item (keep)");
    expect(out.length).toBe(src.length);
  });

  it("returns null for a non-task line", () => {
    expect(toggleTaskText("- plain item")).toBeNull();
  });
});

describe("taskMarkerRange", () => {
  it("spans exactly the three checkbox characters", () => {
    const r = taskMarkerRange("- [ ] text")!;
    expect(r).toEqual({ from: 2, to: 5 });
    expect("- [ ] text".slice(r.from, r.to)).toBe("[ ]");
  });

  it("accounts for deeper indentation and ordered markers", () => {
    const r = taskMarkerRange("    12) [x] deep")!;
    expect("    12) [x] deep".slice(r.from, r.to)).toBe("[x]");
  });

  it("null for a non-task line", () => {
    expect(taskMarkerRange("- plain")).toBeNull();
  });
});

describe("taskSourceLine (nth checkbox -> nth task line in the block)", () => {
  const LINES = ["- [ ] one", "- [ ] two", "  - [ ] nested", "- not a task", "- [x] five", "", "- [ ] seven"];

  it("maps 0-based checkbox order to the right source line", () => {
    expect(taskSourceLine(LINES, 1, 7, 0)).toBe(1);
    expect(taskSourceLine(LINES, 1, 7, 1)).toBe(2);
    expect(taskSourceLine(LINES, 1, 7, 2)).toBe(3);
    expect(taskSourceLine(LINES, 1, 7, 3)).toBe(5); // skips the plain item
    expect(taskSourceLine(LINES, 1, 7, 4)).toBe(7);
  });

  it("out of range => null (stale DOM after a concurrent edit)", () => {
    expect(taskSourceLine(LINES, 1, 7, 5)).toBeNull();
    expect(taskSourceLine(LINES, 1, 7, -1)).toBeNull();
  });

  it("searches only inside the given block range", () => {
    const blocks = splitBlocks(LINES.join("\n"));
    const list = blocks.find((b) => b.type === "list")!;
    expect(taskSourceLine(LINES, list.startLine, list.endLine, 4)).toBe(7);
    expect(taskSourceLine(LINES, list.startLine, 5, 4)).toBeNull();
  });

  it("a block with no tasks yields null", () => {
    expect(taskSourceLine(["- a", "- b"], 1, 2, 0)).toBeNull();
  });

  it("tolerates a range beyond the document (concurrent delete)", () => {
    expect(taskSourceLine(["- [ ] only"], 1, 99, 0)).toBe(1);
    expect(taskSourceLine([], 1, 9, 0)).toBeNull();
  });
});

describe("preview checkbox click -> source edit through the session", () => {
  const TAB = "tab-tasks";
  const ABC = "# T\n\n- [ ] alpha\n- [x] beta\n";
  let host: HTMLElement;

  /**
   * Mirror of the real wiring in `EditorArea`: the CodeMirror view is attached
   * to a host element, doc changes are mirrored into React state and handed to
   * the pane as the `text` prop (which is what drives the debounced re-render).
   */
  function Harness(props: { doc: string; docPath?: string }) {
    const [text, setText] = useState(props.doc);
    const edRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
      const el = edRef.current;
      if (!el) return;
      editorSessions.attach(TAB, el, {
        onDocChanged: () => setText(editorSessions.getText(TAB)),
        onCursor: () => undefined,
      });
      return () => editorSessions.detach(TAB);
    }, []);
    return (
      <div className="split">
        <div data-testid="editor-host" ref={edRef} />
        <PreviewPane tabId={TAB} docPath={props.docPath ?? "/Root/t.md"} text={text} />
      </div>
    );
  }

  function mountPane(doc: string, docPath?: string): HTMLElement {
    editorSessions.ensure(TAB, doc, {
      mode: "split",
      wordWrap: true,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: true,
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    render(<Harness doc={doc} docPath={docPath} />);
    // sync: the pane renders the active doc immediately on mount
    const preview = screen.getByTestId("preview-doc");
    expect(preview.querySelector(".preview-block")).toBeTruthy();
    return preview;
  }

  beforeEach(async () => {
    setBridge(createWebBridge({ seed: {} }));
    clearPreviewCache();
    previewPipeline.reset();
    useSettings.getState().patch({ previewFollow: false, previewFontScale: 1, previewNarrow: false });
  });

  afterEach(() => {
    previewPipeline.reset();
    editorSessions.dispose(TAB);
    host?.remove();
  });

  it("the rendered list block carries its source range and task flag", async () => {
    const doc = await mountPane(ABC);
    const list = doc.querySelector<HTMLElement>('[data-type="list"]')!;
    expect(list.dataset.startLine).toBe("3");
    expect(list.dataset.endLine).toBe("4");
    expect(list.dataset.task).toBe("1");
    expect(list.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  });

  it("clicking the first checkbox writes [x] into the document", async () => {
    const doc = await mountPane(ABC);
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[0]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("# T\n\n- [x] alpha\n- [x] beta\n"));
  });

  it("clicking a checked box un-checks it in the document", async () => {
    const doc = await mountPane(ABC);
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[1]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("# T\n\n- [ ] alpha\n- [ ] beta\n"));
  });

  it("the edit is undoable through the editor history", async () => {
    const doc = await mountPane(ABC);
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[0]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toContain("[x] alpha"));
    editorSessions.withView(TAB, (v) => undo(v));
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe(ABC));
  });

  it("the preview re-renders so the checkbox state follows the document", async () => {
    const doc = await mountPane(ABC);
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[0]!);
    await waitFor(() => {
      const again = screen.getByTestId("preview-doc").querySelectorAll<HTMLInputElement>("input[type=checkbox]");
      expect(again[0]?.checked).toBe(true);
    });
  });

  it("only the touched block is re-rendered after the click (FR-pv-05)", async () => {
    const doc = await mountPane(ABC);
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[0]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toContain("[x] alpha"));
    await waitFor(() => expect(previewPipeline.stats.rendered).toBe(1));
    expect(previewPipeline.stats.cached).toBe(1); // the heading stayed cached
  });

  it("a checkbox in a nested list maps to its own line", async () => {
    const doc = await mountPane("- [ ] top\n  - [ ] child\n");
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[1]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("- [ ] top\n  - [x] child\n"));
  });

  it("an ordered list item is also a task item", async () => {
    const doc = await mountPane("1. [ ] first\n2. [x] second\n");
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[0]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("1. [x] first\n2. [x] second\n"));
  });

  it("prose around the list keeps the mapping on the right line", async () => {
    const doc = await mountPane("intro para\n\n- [ ] a\n\n- [ ] b\n\ntrailing para\n");
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    fireEvent.click(boxes[1]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toContain("- [x] b"));
    expect(editorSessions.getText(TAB)).toContain("- [ ] a");
  });

  it("the rendered box cannot hold state: not focusable, not disabled (see safety.ts)", async () => {
    const doc = await mountPane("- [ ] solo\n");
    const box = doc.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    // `disabled` would look safer but real browsers deliver no click events at
    // all to a disabled control — which is how FR-pv-01 died in the M4 exe smoke
    // while every jsdom test stayed green.
    expect(box.disabled).toBe(false);
    expect(box.tabIndex).toBe(-1);
    expect(box.checked).toBe(false);
    // the DOM box cannot drift on its own (no focus, no hit-testing -> preview.css)
    box.focus();
    expect(box.checked).toBe(false);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("- [ ] solo\n"));
  });

  it("clicking the item text — the route a real browser takes — writes back", async () => {
    // with the checkbox hit-test-transparent, Chromium/Firefox report the click
    // on the <li>. This is the shape the packaged app actually produces, so it
    // must be covered here rather than discovered in the next exe smoke.
    const doc = await mountPane("# T\n\n- [ ] alpha\n- [x] beta\n");
    const items = doc.querySelectorAll("li.task-list-item");
    expect(items).toHaveLength(2);
    fireEvent.click(items[0]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("# T\n\n- [x] alpha\n- [x] beta\n"));
    fireEvent.click(items[1]!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("# T\n\n- [x] alpha\n- [ ] beta\n"));
  });

  it("a click on a nested item toggles that item, never its parent", async () => {
    const doc = await mountPane("- [ ] outer\n    - [ ] inner\n");
    const boxes = doc.querySelectorAll("input[type=checkbox]");
    expect(boxes).toHaveLength(2);
    // clicking the *inner* row must resolve to the second task line
    const innerLi = boxes[1]!.closest("li")!;
    fireEvent.click(innerLi);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("- [ ] outer\n    - [x] inner\n"));
    // and the outer row resolves to the first
    fireEvent.click(boxes[0]!.closest("li")!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("- [x] outer\n    - [x] inner\n"));
  });

  it("a click in a plain (non-task) list does nothing", async () => {
    const doc = await mountPane("- plain item\n- another\n");
    expect(doc.querySelector("input[type=checkbox]")).toBeNull();
    fireEvent.click(doc.querySelector("li")!);
    await waitFor(() => expect(editorSessions.getText(TAB)).toBe("- plain item\n- another\n"));
  });
});
