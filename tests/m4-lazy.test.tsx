/**
 * M4 bundle budget + mode wiring (§7.5 startup red line, FR-mode-01..07,
 * FR-nav-01 in Source mode).
 *
 * This file deliberately never imports anything from `src/preview` except the
 * `lazy.ts` seam — that is what makes the chunk-budget assertions meaningful:
 * if any module in the shell reached the preview subtree statically, the flag
 * below would already be true in Source mode.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useMode, useUi, useOutline } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { editorSessions } from "../src/editor/sessions";
import { previewChunkRequested } from "../src/preview/lazy";

const DOC = "# Alpha\n\npara one\n\n- [ ] a\n- [x] b\n\n```js\nlet x = 1;\n```\n";

function activeTabId(): string {
  const id = useTabs.getState().activeId;
  if (!id) throw new Error("no active tab");
  return id;
}

/** edit through the real session (the path commands and typing take) */
function editActiveDoc(insert: string): void {
  const ok = editorSessions.withView(activeTabId(), (view) => {
    view.dispatch({ changes: { from: view.state.doc.length, insert } });
  });
  if (!ok) throw new Error("session not attached");
}

beforeEach(async () => {
  __resetSessionGate();
  const b = createWebBridge({
    seed: { "alpha.md": DOC, "beta.md": "# Beta\n" },
  });
  setBridge(b);
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  // reset() clears the pending-patch accumulator too, so a patch from the
  // previous test can never leak into this one's boot-time load()
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, sidebarTab: "files", toasts: [] });
  useOutline.getState().clear();
  await openFile("/Root/alpha.md");
});

afterEach(() => {
  // note: the preview-chunk flag is module-global on purpose (a chunk cannot be
  // unloaded), so the tests below assert it is *unchanged*, never false again.
  vi.restoreAllMocks();
});

const toSplit = async (): Promise<void> => {
  fireEvent.click(screen.getByTestId("mode-split"));
  await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
};

describe("§7.5 bundle budget: Source / Live mode never load the preview chunk", () => {
  it("source mode: no preview pane and no preview chunk request", () => {
    render(<App />);
    expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("source");
    expect(screen.queryByTestId("preview-pane")).toBeNull();
    expect(screen.queryByTestId("preview-body")).toBeNull();
    expect(previewChunkRequested()).toBe(false);
    // the editor itself is live
    expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy();
  });

  it("live mode also stays off the preview chunk (§6.4 is editor-side)", async () => {
    render(<App />);
    fireEvent.click(within(screen.getByTestId("modeswitch")).getByTestId("mode-live"));
    await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("live"));
    expect(previewChunkRequested()).toBe(false);
  });

  it("the mode buttons live in the statusbar and route through the command bus", async () => {
    render(<App />);
    const sw = within(screen.getByTestId("modeswitch"));
    expect(sw.getByTestId("mode-source")).toBeTruthy();
    expect(sw.getByTestId("mode-split")).toBeTruthy();
    expect(sw.getByTestId("mode-live")).toBeTruthy();
    expect(sw.getByTestId("mode-source").className).toContain("modeswitch__btn--on");
    fireEvent.click(sw.getByTestId("mode-source"));
    await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("source"));
  });

  it("Ctrl+Alt+2 switches to split and only then pulls the chunk (§7.5)", async () => {
    render(<App />);
    expect(previewChunkRequested()).toBe(false);
    fireEvent.keyDown(window, { key: "2", ctrlKey: true, altKey: true });
    await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
    expect(previewChunkRequested()).toBe(true);
    expect(useMode.getState().mode).toBe("split");
  });

  it("the mode is remembered per document and drives the global default (FR-mode-06)", async () => {
    render(<App />);
    await toSplit();
    expect(useMode.getState().modeFor("/Root/alpha.md")).toBe("split");
    expect(useSettings.getState().settings.defaultViewMode).toBe("split");
    await openFile("/Root/beta.md");
    await waitFor(() => expect(useMode.getState().mode).toBe("split"));
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
  });
});

describe("split mode renders the document and its toolbar (FR-mode-07)", () => {
  it("split mode mounts the lazily loaded pane and renders the blocks", async () => {
    render(<App />);
    await toSplit();
    const pane = screen.getByTestId("preview-pane");
    expect(pane.getAttribute("data-doc")).toBe("/Root/alpha.md");
    const doc = screen.getByTestId("preview-doc");
    expect(doc.querySelectorAll(".preview-block").length).toBe(4);
    expect(doc.querySelector("h1")?.textContent).toBe("Alpha");
    expect(doc.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
    expect(doc.querySelector("pre")).toBeTruthy();
    // stats badge must reflect the *current* pass. `rendered` counts blocks
    // re-rendered this pass, so a fully cache-hit pass legitimately reads 0/N —
    // the defect to catch is staleness: the exe showed `0/0` under a fully
    // painted preview because the badge read a mutable singleton during render.
    // F-05 labels the readout (「已渲染 3/3」), so the total is the *last* number in it.
    const stats = screen.getByTestId("preview-stats").textContent!;
    const shownBlocks = Number(stats.match(/(\d+)\s*$/)?.[1]);
    expect(shownBlocks).toBe(doc.querySelectorAll(".preview-block").length);
    expect(shownBlocks).toBeGreaterThan(0);
    // toolbar: preview-only actions (FR-mode-07). F-05 regrouped the bar and moved
    // 复制 HTML into the 「⋯」 popup, so the row controls and the popup controls are
    // checked separately; `tests/p1-preview-toolbar.test.tsx` covers the bands.
    const bar = within(screen.getByTestId("preview-toolbar"));
    for (const id of ["preview-font-minus", "preview-font-plus", "preview-follow", "preview-narrow"]) {
      expect(bar.getByTestId(id)).toBeTruthy();
    }
    fireEvent.click(bar.getByTestId("preview-more"));
    expect(within(screen.getByTestId("preview-more-menu")).getByTestId("preview-copy-html")).toBeTruthy();
    fireEvent.click(bar.getByTestId("preview-more"));
    // B64: the spacer and the stats badge must both be in the bar. The spacer had no
    // CSS rule at all (so the badge never reached the right end), and every button is
    // now `flex: 0 0 auto; white-space: nowrap` in preview.css — a CJK label that used
    // to break 「跟随滚动」 into four lines. `css:false` means the rule itself is only
    // provable in the built CSS (exe smoke); what is provable here is that the elements
    // the rule targets exist and are addressable.
    expect(bar.getByTestId("preview-stats")).toBeTruthy();
    expect(document.querySelector(".preview-pane__spacer")).toBeTruthy();
  });

  it("the preview half carries the split floor published by previewLayout (§6.3, B64)", async () => {
    // Ruling 19: the number lives in TypeScript (`previewLayout.ts`) and travels to CSS
    // as an inline style, so the tests can see it at all. A floor that only existed in
    // preview.css would be invisible to vitest — exactly the trap ruling 19 exists for.
    // Asserted as a literal here because this file must not import the preview subtree
    // outside the `lazy.ts` seam (that is what makes the chunk-budget checks above mean
    // something); `tests/preview-layout.test.ts` pins the published numbers themselves.
    render(<App />);
    await toSplit();
    const pane = screen.getByTestId("preview-pane") as HTMLElement;
    expect(pane.getAttribute("style")).toContain("min-width: min(320px, 40%)");
    // A bare pixel floor would be wrong too: 320px on a narrow window pushes the *editor*
    // off the left wall (§5.5 phone/tablet breakpoints), hence the CSS `min()` with a
    // percentage bound — assert the *shape*, so a regression to a single bound fails.
    expect(pane.getAttribute("style")).toMatch(/min-width:\s*min\(\s*\d+px\s*,\s*\d+%\s*\)/);
  });

  it("the editor half must not grow, or the divider cannot track the pointer (B65)", async () => {
    // The invariant the divider mapping assumes: the text half is exactly
    // `ratio * host`, so the divider's left edge is `ratio * host` too. If this pane
    // grew, the leftover after the minimap and divider would be shared out between the
    // halves and the divider would sit at the wrong place for the ratio the drag wrote.
    render(<App />);
    await toSplit();
    // F-14 hung the find bar from `.editor-area__pane`, so the ratio now lives on that
    // wrapper instead of on the CodeMirror host inside it; the host still fills the pane,
    // which is why the geometry assertions below keep measuring `editor-input`.
    const style = screen.getByTestId("editor-pane").getAttribute("style") ?? "";
    // The engine serialises an inline `flex` back as the shorthand, so the invariant is
    // that its first number (grow) is 0 — a grow of 1 is the regression that made the
    // divider lag behind the pointer.
    expect(style).toMatch(/flex:\s*0\s+1\s+\d+(\.\d+)?%/);
    expect(style).not.toMatch(/flex:\s*1(\s|$|;)/);
  });

  it("the editor half carries the remembered split ratio (§6.3)", async () => {
    render(<App />);
    await toSplit();
    expect(screen.getByTestId("split-divider")).toBeTruthy();
    // The engine (and jsdom) serialises the three longhands back into the `flex`
    // shorthand, so the contract is asserted in that form: grow 0, shrink 1, basis = ratio.
    expect(screen.getByTestId("editor-pane").getAttribute("style")).toMatch(/flex:\s*0 1 \d+(\.\d+)?%/);
  });

  it("dragging the divider moves it *with* the pointer, and clamps both ends (§6.3, B65)", async () => {
    // B65 (user report, 2026-10-27): the old handler wrote
    // `splitRatio = (clientX - hostLeft) / hostWidth`, i.e. it assumed the divider sits
    // at that fraction of the host. It never does: the host is
    // `editor + minimap (90px + 1px border) + divider (6px) + preview`, so the divider
    // landed ~91px to the right of the cursor — a constant error that never closed. The
    // handler now measures the chrome at pointer-down and asks where the divider's left
    // edge must be to sit *under* the pointer. jsdom has no layout, so every box is
    // mocked; what is under test is the mapping.
    render(<App />);
    await toSplit();
    const host = screen.getByTestId("editor-split") as HTMLElement;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const divider = screen.getByTestId("split-divider") as HTMLElement;
    // Realistic geometry for ratio 0.5 with the minimap on: editor ends at 409, the
    // divider therefore starts at 500 (91px of chrome), host is 1000 wide.
    const editor = screen.getByTestId("editor-input") as HTMLElement;
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 409, 600));
    vi.spyOn(divider, "getBoundingClientRect").mockReturnValue(new DOMRect(500, 0, 6, 600));
    useSettings.getState().patch({ splitRatio: 0.5 });
    // Grab the divider's left edge and move it 191px right. The divider must land under
    // the pointer: 691 - 91 chrome = 600px of editor => 0.6. The old mapping would have
    // written 0.691 and put the divider back 91px right of the cursor.
    fireEvent.pointerDown(divider, { clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 691, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 691, pointerId: 1 });
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBeCloseTo(0.6, 5));
    // Past the ceiling -> clamped to 0.8 (and the divider saturates against the 0.8 clamp).
    fireEvent.pointerDown(divider, { clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 1291, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 1291, pointerId: 1 });
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBe(0.8));
    // Past the floor -> clamped to 0.2.
    fireEvent.pointerDown(divider, { clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 250, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 250, pointerId: 1 });
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBe(0.2));
    expect(screen.getByTestId("editor-pane").getAttribute("style")).toContain("flex: 0 1 20%");
  });

  it("the chrome is measured, not hardcoded: hiding the minimap does not skew the drag (B65)", async () => {
    // The 90px minimap column and its 1px border are owned by `minimapGeometry.ts` (§5.1)
    // and FR-ed-08 lets the user hide them. A drag mapping that added those numbers up by
    // hand would be wrong the moment the minimap is off. The handler measures the gap
    // between the editor's right edge and the divider instead, so with no chrome at all
    // the divider sits exactly under the pointer.
    render(<App />);
    await toSplit();
    useSettings.getState().patch({ showMinimap: false });
    const host = screen.getByTestId("editor-split") as HTMLElement;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const divider = screen.getByTestId("split-divider") as HTMLElement;
    const editor = screen.getByTestId("editor-input") as HTMLElement;
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 600));
    vi.spyOn(divider, "getBoundingClientRect").mockReturnValue(new DOMRect(500, 0, 6, 600));
    useSettings.getState().patch({ splitRatio: 0.5 });
    fireEvent.pointerDown(divider, { clientX: 500, pointerId: 5 });
    fireEvent.pointerMove(window, { clientX: 700, pointerId: 5 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 5 });
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBeCloseTo(0.7, 5));
  });

  it("grabbing the band off-centre does not jump the layout, and mouse events are inert (B65)", async () => {
    // The 6px band is grabbed wherever the pointer happens to land, so the offset from
    // the divider's left edge is recorded at pointer-down and subtracted again on every
    // move. Pressing the divider without moving the pointer must therefore leave the
    // layout exactly where it was — including when the grab lands 3px into the band.
    render(<App />);
    await toSplit();
    const host = screen.getByTestId("editor-split") as HTMLElement;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const divider = screen.getByTestId("split-divider") as HTMLElement;
    const editor = screen.getByTestId("editor-input") as HTMLElement;
    // consistent with ratio 0.35: editor 350 + 91px chrome => divider at 441
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 350, 600));
    vi.spyOn(divider, "getBoundingClientRect").mockReturnValue(new DOMRect(441, 0, 6, 600));
    useSettings.getState().patch({ splitRatio: 0.35 });
    // grabbed 3px into the band, then released without moving
    fireEvent.pointerDown(divider, { clientX: 444, pointerId: 7 });
    fireEvent.pointerUp(window, { clientX: 444, pointerId: 7 });
    expect(useSettings.getState().settings.splitRatio).toBe(0.35);
    // a stale pointer id must not drive this drag
    fireEvent.pointerMove(window, { clientX: 900, pointerId: 99 });
    expect(useSettings.getState().settings.splitRatio).toBe(0.35);
    // and a pure mouse sequence is inert (touch drives the split at the §5.5 breakpoint)
    fireEvent.mouseDown(divider, { clientX: 444 });
    fireEvent.mouseMove(window, { clientX: 900 });
    fireEvent.mouseUp(window);
    expect(useSettings.getState().settings.splitRatio).toBe(0.35);
  });

  it("a zero-width host cannot write a ratio into the persisted settings (B65 guard)", async () => {
    // A zero-width box happens when the split row is unmounted or hidden (and in jsdom,
    // which has no layout at all). Dividing by it would put NaN into a setting that
    // survives restart, and the next launch would open with an unusable split.
    render(<App />);
    await toSplit();
    const host = screen.getByTestId("editor-split") as HTMLElement;
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const divider = screen.getByTestId("split-divider") as HTMLElement;
    vi.spyOn(divider, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 0, 0));
    useSettings.getState().patch({ splitRatio: 0.45 });
    fireEvent.pointerDown(divider, { clientX: 300, pointerId: 13 });
    fireEvent.pointerMove(window, { clientX: 900, pointerId: 13 });
    fireEvent.pointerUp(window, { clientX: 900, pointerId: 13 });
    expect(useSettings.getState().settings.splitRatio).toBe(0.45);
  });

  it("typing in the editor updates the preview through the debounce (§6.3)", async () => {
    render(<App />);
    await toSplit();
    expect(screen.getByTestId("preview-doc").textContent).toContain("para one");
    editActiveDoc(" EXTRA-TOKEN");
    await waitFor(() => expect(screen.getByTestId("preview-doc").textContent).toContain("EXTRA-TOKEN"), { timeout: 4000 });
  });

  it("an empty document renders no blocks and does not crash", async () => {
    useMode.setState({ perDoc: {}, activeKey: null, mode: "split" });
    useSettings.getState().patch({ defaultViewMode: "split" });
    useTabs.getState().openUntitled();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("preview-doc")).toBeTruthy());
    expect(screen.getByTestId("preview-doc").querySelectorAll(".preview-block").length).toBe(0);
  });

  it("closing the last tab tears the preview state down", async () => {
    render(<App />);
    await toSplit();
    useTabs.getState().close(activeTabId());
    await waitFor(() => expect(screen.queryByTestId("preview-pane")).toBeNull());
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(0));
  });

  it("the checkbox in the preview edits the shared session (FR-pv-01)", async () => {
    render(<App />);
    await toSplit();
    const box = screen.getByTestId("preview-doc").querySelector<HTMLInputElement>("input[type=checkbox]")!;
    fireEvent.click(box);
    await waitFor(() => expect(editorSessions.getText(activeTabId())).toContain("- [x] a"));
  });
});

describe("FR-nav-01 outline is available in every mode", () => {
  it("source mode publishes the outline without pulling the preview chunk", async () => {
    // the chunk flag is module-global by design (a chunk cannot be unloaded), so
    // this asserts the *outline path itself* never reaches the seam: whatever the
    // flag was before, publishing an outline in Source mode must not change it.
    const before = previewChunkRequested();
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.text)).toEqual(["Alpha"]));
    expect(previewChunkRequested()).toBe(before);
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    const row = screen.getByTestId("outline-mdh-0");
    expect(row.textContent).toContain("Alpha");
  });

  it("edits in source mode refresh the outline (debounced)", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(1));
    editActiveDoc("\n\n# Brand New\n");
    await waitFor(
      () => expect(useOutline.getState().items.map((h) => h.text)).toEqual(["Alpha", "Brand New"]),
      { timeout: 4000 },
    );
    expect(useOutline.getState().items[1]!.anchorId).toBe("mdh-1");
  });

  it("split mode publishes the same outline from the render pass (§7.4.2)", async () => {
    render(<App />);
    await toSplit();
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.text)).toEqual(["Alpha"]));
    const h1 = screen.getByTestId("preview-doc").querySelector("h1")!;
    expect(h1.id).toBe(useOutline.getState().items[0]!.anchorId);
    // the block wrapper carries the same line range the outline points at
    const wrap = h1.closest(".preview-block")! as HTMLElement;
    expect(Number(wrap.dataset.startLine)).toBe(useOutline.getState().items[0]!.line);
  });

  it("switching modes keeps the outline instead of flashing empty", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(1));
    await toSplit();
    expect(useOutline.getState().items).toHaveLength(1);
    fireEvent.click(screen.getByTestId("mode-source"));
    await waitFor(() => expect(screen.queryByTestId("preview-pane")).toBeNull());
    expect(useOutline.getState().items).toHaveLength(1);
  });

  it("the outline panel jumps: selection moves and the anchor becomes active", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(1));
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    editActiveDoc("\n\n# Second\n");
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(2));
    const target = useOutline.getState().items[1]!;
    expect(target.anchorId).toBe("mdh-1");
    fireEvent.click(screen.getByTestId("outline-mdh-1"));
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    let landed = 0;
    editorSessions.withView(activeTabId(), (view) => {
      landed = view.state.doc.lineAt(view.state.selection.main.head).number;
    });
    // the jump uses the outline's own line number, so the two can never drift
    expect(landed).toBe(target.line);
  });
});

describe("preview-only controls (FR-mode-07)", () => {
  it("A+ / A- step the preview font scale independently of the editor font", async () => {
    render(<App />);
    await toSplit();
    expect(screen.getByTestId("preview-doc").style.getPropertyValue("--preview-font-scale")).toBe("1");
    fireEvent.click(screen.getByTestId("preview-font-plus"));
    await waitFor(() => expect(useSettings.getState().settings.previewFontScale).toBe(1.1));
    expect(screen.getByTestId("preview-doc").style.getPropertyValue("--preview-font-scale")).toBe("1.1");
    // the editor font is untouched (FR-mode-07: independent of the editor)
    expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    for (let i = 0; i < 10; i++) fireEvent.click(screen.getByTestId("preview-font-plus"));
    expect(useSettings.getState().settings.previewFontScale).toBe(1.6); // clamped at the top
    for (let i = 0; i < 30; i++) fireEvent.click(screen.getByTestId("preview-font-minus"));
    expect(useSettings.getState().settings.previewFontScale).toBe(0.7); // clamped at the bottom
  });

  it("follow and narrow toggles reach settings and the DOM", async () => {
    render(<App />);
    await toSplit();
    const follow = screen.getByTestId("preview-follow");
    expect(follow.getAttribute("aria-pressed")).toBe("true"); // default on
    fireEvent.click(follow);
    await waitFor(() => expect(useSettings.getState().settings.previewFollow).toBe(false));
    expect(screen.getByTestId("preview-follow").getAttribute("aria-pressed")).toBe("false");
    // F-06: 「居中排版」 is on by default (《01》§5.2.2 「默认最大宽度 40em 居中」), so the
    // first click is the *off* direction — the switch is a switch, not a reveal.
    expect(screen.getByTestId("preview-narrow").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("preview-doc").className).toContain("preview-doc--narrow");
    fireEvent.click(screen.getByTestId("preview-narrow"));
    await waitFor(() => expect(useSettings.getState().settings.previewNarrow).toBe(false));
    expect(screen.getByTestId("preview-doc").className).not.toContain("preview-doc--narrow");
    fireEvent.click(screen.getByTestId("preview-narrow"));
    await waitFor(() => expect(useSettings.getState().settings.previewNarrow).toBe(true));
    expect(screen.getByTestId("preview-doc").className).toContain("preview-doc--narrow");
  });

  it("copy HTML hands the rendered markup to the bridge and toasts", async () => {
    render(<App />);
    await toSplit();
    // F-05: 复制 HTML lives in the 「⋯」 popup now, not in the 32px row.
    fireEvent.click(screen.getByTestId("preview-more"));
    fireEvent.click(screen.getByTestId("preview-copy-html"));
    await waitFor(() => expect(screen.getByTestId("toast-success")).toBeTruthy());
    const last = (globalThis as Record<string, unknown>).__mditor_lastCopy as string;
    expect(last).toContain("<h1");
  });
});

describe("preview options from settings (FR-pv-04, FR-set-07)", () => {
  it("raw html stays off by default and fenced code renders as code", async () => {
    render(<App />);
    await toSplit();
    const doc = screen.getByTestId("preview-doc");
    expect(doc.querySelector("pre code")?.textContent).toContain("let x = 1;");
  });

  it("enableRawHtml=true lets a safe inline tag through (the option is wired)", async () => {
    useSettings.getState().patch({ enableRawHtml: true });
    render(<App />);
    await toSplit();
    editActiveDoc("\n\n<span class=\"raw\">RAWOK</span>\n");
    await waitFor(() => expect(screen.getByTestId("preview-doc").querySelector("span.raw")).toBeTruthy(), { timeout: 4000 });
  });

  it("with rawHtml off the same markup is inert text (FR-pv-04)", async () => {
    render(<App />);
    await toSplit();
    editActiveDoc("\n\n<span class=\"raw\">RAWNO</span>\n");
    await waitFor(() => expect(screen.getByTestId("preview-doc").textContent).toContain("RAWNO"), { timeout: 4000 });
    expect(screen.getByTestId("preview-doc").querySelector("span.raw")).toBeNull();
  });
});
