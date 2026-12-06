/**
 * FR-nav-01 (B60) — 「活动标题高亮跟随滚动」 *in the app*.
 *
 * The pure model, the CodeMirror adapter and the store gates have their own suite
 * (`m7-outline-follow.test.ts`). What only a real `<App />` mount can prove is the
 * wiring, and specifically the things no unit test can see:
 *
 *   - the follower is mounted on the *real* CodeMirror scroller, so a scroll with
 *     no caret movement — the case `EditorView.updateListener` never fires for —
 *     moves the outline marker, in every one of the three modes;
 *   - the outline row carries the `--active` state the design doc's §5.1 row
 *     describes, i.e. the store value and the rendered row agree;
 *   - a deliberate jump keeps its mark through the scroll it causes itself, and
 *     the *next* gesture hands the highlight back to the follower (ruling 25);
 *   - in Split mode there is exactly one measurement authority, and the preview
 *     heading is marked from the store rather than measured a second time
 *     (ruling 28);
 *   - a collapsed branch is revealed when the highlight moves into it (ruling 26).
 *
 * Geometry note: jsdom has no layout engine, so CodeMirror's rendered blocks keep
 * the positions they had at first layout (one 14px row per source line, tops
 * 0..154). What jsdom *does* resolve is the theme's own geometry — CodeMirror
 * reports `documentPadding.top = 8` (the `.cm-content { padding: 8px ... }` strip
 * above the document), and `scrollDOM.scrollTop` is measured from the content box,
 * so every pixel below is derived from a probe of the mounted app, not guessed:
 * the edge is `scrollTop - documentPadding.top`, e.g. `scrollTop = 126` → edge 118
 * → the row that starts at line 9 → Gamma. (Before B60-6 this file said
 * `scrollTop - documentTop`, which only ever "worked" here because jsdom's
 * `getBoundingClientRect()` is all zeros and therefore made the screen-space
 * `documentTop` coincidentally equal to the document-space padding — the very
 * coincidence that hid the bug until the exe smoke.)
 *
 * Also note that assigning `scrollTop` does not make jsdom fire a `scroll` event,
 * so the tests below dispatch the event a browser would fire. On the packaged
 * WebView2 build the browser fires it itself — which is why the wheel, scrollbar
 * and minimap-drag cases are additionally smoke tested on the exe (§2 rows #142+).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { useTabs, useMode, useUi, useOutline } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { OUTLINE_FOLLOW_DEBOUNCE_MS, OUTLINE_FOLLOW_JUMP_SUPPRESS_MS } from "../src/editor/md/outlineFollow.js";
import {
  OUTLINE_ACTIVE_BAR_PX,
  OUTLINE_ROW_H_PX,
  OUTLINE_TWIST_W_PX,
  outlineIndent,
} from "../src/panels/outlineGeometry.js";
import { requestGotoAnchor } from "../src/preview/syncheight.js";

// headings land on lines 1 / 5 / 9 (Alpha / Beta / Gamma)
const DOC = "# Alpha\n\np1\n\n## Beta\n\np2\n\n# Gamma\n\np3\n";
// a doc whose first paragraph links at a later heading: the only in-app path that
// jumps *from* the preview *to* the preview, so the editor keeps showing the top
// of the document while the mark moves
const TOC_DOC = "# Top\n\n[go to Beta](#mdh-1)\n\n## Beta\n\nend\n";

/** measured edges → the section each one is inside */
const AT_BETA = 70; // edge 62  -> row for line 5  -> Beta
const AT_GAMMA = 126; // edge 118 -> row for line 9  -> Gamma
const AT_ALPHA = 14; // edge 6   -> row for line 1  -> Alpha

function activeTabId(): string {
  const id = useTabs.getState().activeId;
  if (!id) throw new Error("no active tab");
  return id;
}

/**
 * Move the *real* editor viewport to `px` and deliver the event a browser would
 * fire for it. Deliberately the scroller, never `view.dispatch`: a wheel, a
 * scrollbar drag, Page Down, a divider drag and a minimap drag all move the
 * viewport without touching the selection, which is exactly the gap FR-nav-01
 * has to close.
 */
function scrollEditorTo(px: number): void {
  const ok = editorSessions.withView(activeTabId(), (view) => {
    Object.defineProperty(view.scrollDOM, "scrollTop", { value: px, writable: true, configurable: true });
    view.scrollDOM.dispatchEvent(new Event("scroll"));
  });
  if (!ok) throw new Error("session not attached");
}

/** deliver a scroll on the preview's own scroller (what the browser does after a mirror) */
function scrollPreviewTo(px: number): void {
  const body = screen.getByTestId("preview-body");
  Object.defineProperty(body, "scrollTop", { value: px, writable: true, configurable: true });
  body.dispatchEvent(new Event("scroll"));
}

function openOutlinePanel(): void {
  fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
}

/** count the store writes the tests below care about (one per visible change) */
function watchActive(): () => { writes: number; ids: (string | null)[] } {
  const ids: (string | null)[] = [];
  const off = useOutline.subscribe((s, prev) => {
    if (s.activeAnchorId !== prev.activeAnchorId) ids.push(s.activeAnchorId);
  });
  return () => {
    off();
    return { writes: ids.length, ids };
  };
}

async function settle(ms = OUTLINE_FOLLOW_DEBOUNCE_MS + 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

beforeEach(async () => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC, "toc.md": TOC_DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, sidebarTab: "files", toasts: [], sidebarOpen: true });
  useOutline.getState().clear();
  await openFile("/Root/alpha.md");
});

describe("FR-nav-01 the highlight follows the editor viewport (Source mode)", () => {
  it("a scroll with no caret movement moves the outline marker", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.line)).toEqual([1, 5, 9]));
    openOutlinePanel();
    // nothing has scrolled: no measurement has been made, so nothing is marked —
    // the marker only ever exists because something derived it
    expect(useOutline.getState().activeAnchorId).toBeNull();
    expect(document.querySelector(".outline__row--active")).toBeNull();

    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    const row = screen.getByTestId("outline-mdh-1");
    expect(row.className).toContain("outline__row--active");
    expect(row.getAttribute("data-line")).toBe("5");
    // exactly one row carries the mark, whatever the stylesheet does
    expect(document.querySelectorAll(".outline__row--active")).toHaveLength(1);
    // the caret never moved: it is still at the top of the document, which is the
    // whole point of measuring the viewport instead of the selection
    editorSessions.withView(activeTabId(), (view) => {
      expect(view.state.selection.main.head).toBeLessThan(10);
    });
  });

  it("scrolling back up moves it back (the rule is not monotone)", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    scrollEditorTo(AT_GAMMA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-2"));
    scrollEditorTo(AT_ALPHA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-0"));
    expect(screen.getByTestId("outline-mdh-0").className).toContain("outline__row--active");
    expect(screen.getByTestId("outline-mdh-2").className).not.toContain("outline__row--active");
  });

  it("a fast burst publishes once, at the position it settles at", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    const done = watchActive();
    for (const px of [14, 28, 42, 56, 70, 84, 98, 112, 126, 140]) scrollEditorTo(px);
    // the burst's last edge (132) is line 10 -> the Gamma section; a marker for
    // Alpha or Beta would mean an intermediate frame was published
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-2"));
    await settle();
    const seen = done();
    expect(seen.writes).toBe(1);
    expect(seen.ids).toEqual(["mdh-2"]);
  });

  it("the active row also asks to be scrolled into the sidebar (long docs stay legible)", async () => {
    const seen: string[] = [];
    const real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      const id = (this as HTMLElement).dataset.outline;
      if (id) seen.push(id);
    };
    try {
      render(<App />);
      await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
      openOutlinePanel();
      scrollEditorTo(AT_GAMMA);
      await waitFor(() => expect(seen).toContain("mdh-2"), { timeout: 2000 });
    } finally {
      Element.prototype.scrollIntoView = real;
    }
  });

  it("Live mode follows too (the third mode is still an editor)", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    fireEvent.click(screen.getByTestId("mode-live"));
    await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("live"));
    openOutlinePanel();
    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
  });
});

describe("FR-nav-01 a deliberate jump owns the highlight (ruling 25)", () => {
  it("the outline's own click survives the scroll it triggers", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    fireEvent.click(screen.getByTestId("outline-mdh-2"));
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-2"));
    expect(useOutline.getState().getFollowSuppression()).toBeGreaterThan(Date.now() - 1);

    // the jump's own smooth-scroll animation lands somewhere mid-document; the
    // follower must not answer it, or the mark tears itself off the target the
    // user just asked for
    scrollEditorTo(AT_ALPHA);
    await settle();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-2");
    expect(screen.getByTestId("outline-mdh-2").className).toContain("outline__row--active");
  });

  it("after the window, the editor's next gesture hands the highlight back to the follower", async () => {
    // The window is opened by the *jumping* surface, so the case with a real
    // divergence between the mark and what the editor is showing is a jump that
    // does not scroll the editor: an in-text TOC link or an outline click that
    // only moves the preview (the shared `onGotoAnchor` path). jsdom cannot
    // exhibit the divergence for an editor-side jump, because CodeMirror's own
    // view state then agrees with the target and its measured geometry never
    // moves (no layout engine), so the live pick equals the jump target.
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    useOutline.getState().setActiveAnchor("mdh-2", {
      now: Date.now(),
      ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
    });
    // the editor is showing Alpha, but the mark sits on the jump's target
    scrollEditorTo(AT_ALPHA);
    await settle();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-2");
    expect(screen.getByTestId("outline-mdh-2").className).toContain("outline__row--active");
    expect(screen.getByTestId("outline-mdh-0").className).not.toContain("outline__row--active");

    // once the window has closed, the next gesture re-derives the mark from the
    // editor viewport, so it can never keep pointing at a heading the user has
    // scrolled away from
    await new Promise((r) => setTimeout(r, OUTLINE_FOLLOW_JUMP_SUPPRESS_MS + 40));
    scrollEditorTo(AT_ALPHA + 2);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-0"), { timeout: 2500 });
  });

  it("the suppression window is longer than the follower debounce", () => {
    // asserted here as an app-level contract too: if it were shorter, the flush
    // caused by the jump's own scroll would land after the window closed and the
    // guarantee above would be vacuous
    expect(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS).toBeGreaterThan(OUTLINE_FOLLOW_DEBOUNCE_MS);
  });

  it("a jump from a *different* surface holds the mark all the same (single store)", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    // any surface may open the window; the follower reads it from the store, so
    // the palette / Go-to-Heading / a TOC link hold exactly like a panel click
    useOutline.getState().setActiveAnchor("mdh-1", {
      now: Date.now(),
      ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
    });
    scrollEditorTo(AT_GAMMA);
    await settle();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-1");
  });
});

describe("FR-nav-01 Split mode keeps one measurement authority (ruling 28)", () => {
  it("the preview heading is marked from the store, not measured twice", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
    const doc = screen.getByTestId("preview-doc");
    const heading = doc.querySelector('h2[id="mdh-1"]');
    expect(heading).toBeTruthy();

    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    await waitFor(() => expect(doc.querySelector("h2.is-active")).toBe(heading));
    expect(doc.querySelectorAll(".mditor-h.is-active")).toHaveLength(1);

    // and it follows back out: the marker is derived, never sticky
    scrollEditorTo(AT_ALPHA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-0"));
    await waitFor(() => expect(doc.querySelector("h2.is-active")).toBeNull());
    expect(doc.querySelector("h1.is-active")).toBeTruthy();
  });

  it("the preview's own scroll event adds no second answer to the same gesture", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-body")).toBeTruthy());
    const done = watchActive();
    // one wheel gesture: the editor moves, SyncScroll mirrors it to the preview,
    // and the preview then fires its own scroll event (the browser does). A second
    // follower measuring that mirrored, block-anchored scroller would publish a
    // second, coarser answer *after* the exact one and therefore win.
    scrollEditorTo(AT_BETA);
    scrollPreviewTo(60);
    scrollPreviewTo(60);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    await settle(OUTLINE_FOLLOW_DEBOUNCE_MS * 3);
    const seen = done();
    expect(seen.writes).toBe(1);
    expect(seen.ids).toEqual(["mdh-1"]);
  });

  it("an in-text TOC link clicked in the preview marks and holds (all three writers)", async () => {
    // A doc whose first paragraph links at a later heading is the only in-app
    // path that jumps *from* the preview *to* the preview, so the editor keeps
    // showing the top of the document while the mark moves.
    render(<App />);
    await openFile("/Root/toc.md");
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1"]));
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-body")).toBeTruthy());
    openOutlinePanel();

    const link = screen.getByTestId("preview-doc").querySelector('a[href="#mdh-1"]')!;
    fireEvent.click(link);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    // the mark is held for the jump window, exactly as an outline click holds it
    expect(useOutline.getState().getFollowSuppression()).toBeGreaterThan(Date.now() - 1);
    expect(screen.getByTestId("outline-mdh-1").className).toContain("outline__row--active");
    // and the heading in the preview itself carries the visual mark
    await waitFor(() =>
      expect(screen.getByTestId("preview-doc").querySelector('h2[id="mdh-1"]')?.className).toContain("is-active"),
    );
    // the editor never moved, so a follower there could not have produced mdh-1;
    // this is the preview marking *from* the store (single writer, three readers)
    editorSessions.withView(activeTabId(), (view) => {
      expect(view.scrollDOM.scrollTop).toBe(0);
    });
  });

  it("an anchor request from any surface marks both panes through the store", async () => {
    // `requestGotoAnchor` is the shared event the outline panel, the palette and
    // Go-to-Heading all emit; the preview's handler must mark and open the window
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-body")).toBeTruthy());
    requestGotoAnchor("mdh-2");
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-2"));
    expect(useOutline.getState().getFollowSuppression()).toBeGreaterThan(Date.now() - 1);
    await waitFor(() =>
      expect(screen.getByTestId("preview-doc").querySelector('h1[id="mdh-2"]')?.className).toContain("is-active"),
    );
  });

  it("closing the tab detaches the follower, so a dead doc cannot mark the outline", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    const id = activeTabId();
    // hold the scroller reference so the event can still be delivered after close
    const scrollers: Element[] = [];
    editorSessions.withView(id, (v) => scrollers.push(v.scrollDOM));
    useTabs.getState().close(id);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(0));
    const done = watchActive();
    for (const sc of scrollers) {
      Object.defineProperty(sc, "scrollTop", { value: 126, writable: true, configurable: true });
      sc.dispatchEvent(new Event("scroll"));
    }
    await settle(OUTLINE_FOLLOW_DEBOUNCE_MS * 3);
    const seen = done();
    // nothing to write to: the closed tab's outline is empty and its follower is
    // disposed, so neither is allowed to resurrect a marker
    expect(seen.writes).toBe(0);
    expect(useOutline.getState().activeAnchorId).toBeNull();
  });
});

describe("FR-nav-01 the panel publishes the §5.1 geometry to the stylesheet", () => {
  it("the module values reach the DOM as --ol-* custom properties", async () => {
    // ruling 19's chain has two halves, and this half is the one provable in jsdom:
    // the module numbers arrive in the DOM as inline custom properties (kept
    // verbatim), so `app.css` cannot be holding a different figure under the same
    // name. The other half — the stylesheet actually reading them — is checked on
    // the built `dist/assets/index-*.css` (M7.md §2 #143), because `?raw` on a
    // stylesheet is an empty string under this project's vitest config (`css:false`).
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    const list = screen.getByTestId("outline-list");
    expect(list.style.getPropertyValue("--ol-row-h")).toBe(`${OUTLINE_ROW_H_PX}px`);
    expect(list.style.getPropertyValue("--ol-twist-w")).toBe(`${OUTLINE_TWIST_W_PX}px`);
    expect(list.style.getPropertyValue("--ol-active-bar")).toBe(`${OUTLINE_ACTIVE_BAR_PX}px`);
    // and the per-level indent comes from the same module rather than a JSX literal
    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    expect(screen.getByTestId("outline-mdh-0").style.paddingLeft).toBe(`${outlineIndent(1)}px`);
    expect(screen.getByTestId("outline-mdh-1").style.paddingLeft).toBe(`${outlineIndent(2)}px`);
  });
});

describe("FR-nav-01 a collapsed branch is revealed rather than left unmounted (ruling 26)", () => {
  it("the highlight moving into a collapsed section expands that section", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    // collapse Alpha, which contains Beta
    fireEvent.click(within(screen.getByTestId("outline-mdh-0")).getByText("▾"));
    await waitFor(() => expect(screen.queryByTestId("outline-mdh-1")).toBeNull());
    expect(screen.getByTestId("outline-mdh-2")).toBeTruthy(); // siblings unaffected

    scrollEditorTo(AT_BETA); // Beta is what the editor is now showing
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    // the row is mounted again and marked — leaving it collapsed and marking Alpha
    // instead would show the user nothing at all
    const row = await screen.findByTestId("outline-mdh-1");
    expect(row.className).toContain("outline__row--active");
    // Alpha stays revealed as the ancestor chain
    expect(within(screen.getByTestId("outline-mdh-0")).getByText("▾")).toBeTruthy();
  });

  it("a manual collapse the user made while reading is respected (no re-reveal per keystroke)", async () => {
    render(<App />);
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(3));
    openOutlinePanel();
    scrollEditorTo(AT_BETA);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    // the user decides they do not want Alpha's body in the way
    fireEvent.click(within(screen.getByTestId("outline-mdh-0")).getByText("▾"));
    await waitFor(() => expect(screen.queryByTestId("outline-mdh-1")).toBeNull());
    // an *edit* republishes the outline on every keystroke; the reveal effect is
    // keyed on the active id *changing*, so it must not undo that collapse
    editorSessions.withView(activeTabId(), (view) => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: "\n\n# Delta\n" } });
    });
    await waitFor(() =>
      expect(useOutline.getState().items.map((h) => h.text)).toEqual(["Alpha", "Beta", "Gamma", "Delta"]),
    );
    await settle(160);
    expect(screen.queryByTestId("outline-mdh-1")).toBeNull();
  });
});
