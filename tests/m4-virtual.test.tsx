/**
 * M4 virtual preview window (§6.3 「大文档(>2MB)只渲染可见 ±2 屏块」, §7.5
 * 「打开 10MB md ≤ 3000ms」).
 *
 * Two layers: the pure line-window maths (host-independent, exact) and the app
 * wiring, which proves the Split pane actually *installs* a window — before this
 * wiring existed `setVisibleWindow` was never called from anywhere, so the whole
 * virtual path in the pipeline was dead code and the 10 MB budget was unreachable.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useMode, useUi, useOutline } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useSettings } from "../src/app/settings";
import { visibleLineWindow, viewportLines, windowNeedsUpdate, VIRTUAL_SCREENS } from "../src/preview/visibleLines";
import type { ViewportMeasurer } from "../src/preview/visibleLines";
import type { VirtualWindow } from "../src/preview/pipeline";

function view(lines: number, vpFrom: number, vpTo: number, clientHeight = 600, lineHeight = 20): ViewportMeasurer {
  return {
    state: {
      doc: {
        lines,
        lineAt: (pos: number) => ({ number: pos + 1 }),
      },
    },
    viewport: { from: vpFrom, to: vpTo },
    scrollDOM: { clientHeight },
    defaultLineHeight: lineHeight,
  };
}

describe("viewportLines", () => {
  it("maps the viewport to source lines and to a screen size in lines", () => {
    const vp = viewportLines(view(1000, 200, 210, 600, 20));
    expect(vp).toEqual({ first: 201, last: 211, screensLines: 30, lineHeightPx: 20 });
  });

  it("normalises an inverted viewport instead of producing a negative pad", () => {
    const vp = viewportLines(view(1000, 210, 200, 600, 20));
    expect(vp.first).toBe(201);
    expect(vp.last).toBe(211);
    const w = visibleLineWindow(view(1000, 210, 200, 600, 20));
    expect(w.fromLine).toBeLessThanOrEqual(vp.first);
    expect(w.toLine).toBeGreaterThanOrEqual(vp.last);
  });
});

describe("visibleLineWindow (§6.3 slack)", () => {
  it("pads the viewport by VIRTUAL_SCREENS screens of source lines", () => {
    // clientHeight 600 / lineHeight 20 = 30 lines per screen, 2 screens = 60
    expect(VIRTUAL_SCREENS).toBe(2);
    const w = visibleLineWindow(view(1000, 200, 210));
    expect(w).toEqual({ fromLine: 201 - 60, toLine: 211 + 60, lineHeightPx: 20 });
  });

  it("clamps to the document bounds", () => {
    // clientHeight 600 / lineHeight 20 => 30 source lines per screen, 2 screens = 60 pad
    const top = visibleLineWindow(view(100, 0, 5));
    expect(top.fromLine).toBe(1); // 1 - 60 clamped
    expect(top.toLine).toBe(66); // 6 + 60
    const bottom = visibleLineWindow(view(100, 95, 99));
    expect(bottom.toLine).toBe(100); // 100 + 60 clamped
    expect(bottom.fromLine).toBe(36); // 96 - 60
  });

  it("never yields an empty or inverted window for a short doc", () => {
    const w = visibleLineWindow(view(3, 0, 0));
    expect(w.fromLine).toBe(1);
    expect(w.toLine).toBeGreaterThanOrEqual(w.fromLine);
    expect(w.toLine).toBeLessThanOrEqual(3);
  });

  it("tolerates a zero-height viewport (jsdom / detached editor)", () => {
    const w = visibleLineWindow(view(500, 100, 100, 0, 20));
    // no measurable height => still one screen of slack, never a degenerate window
    expect(w.fromLine).toBe(99);
    expect(w.toLine).toBe(103);
    expect(w.lineHeightPx).toBe(20);
  });

  it("guards against a zero line height", () => {
    const w = visibleLineWindow(view(500, 100, 100, 600, 0));
    expect(w.lineHeightPx).toBe(1);
    expect(w.fromLine).toBeGreaterThanOrEqual(1);
  });
});

describe("windowNeedsUpdate (hysteresis: at most ~one pass per screen)", () => {
  // window 100..300 built with 2 screens of 60 lines => 120 lines of slack, of
  // which the inner half ([160, 240]) is the no-op zone
  const win = { fromLine: 100, toLine: 300, lineHeightPx: 20 };

  it("scrolls inside the inner half of the slack do not re-render", () => {
    expect(windowNeedsUpdate(win, { first: 170, last: 180, screensLines: 60, lineHeightPx: 20 })).toBe(false);
    expect(windowNeedsUpdate(win, { first: 220, last: 230, screensLines: 60, lineHeightPx: 20 })).toBe(false);
  });

  it("crossing into the outer half of the slack re-arms the window", () => {
    expect(windowNeedsUpdate(win, { first: 110, last: 120, screensLines: 60, lineHeightPx: 20 })).toBe(true);
    expect(windowNeedsUpdate(win, { first: 280, last: 290, screensLines: 60, lineHeightPx: 20 })).toBe(true);
  });

  it("a viewport outside the window always re-arms", () => {
    expect(windowNeedsUpdate(win, { first: 900, last: 950, screensLines: 60, lineHeightPx: 20 })).toBe(true);
  });

  it("bounds re-renders while scrolling a long doc to about one pass per screen", () => {
    // walk 2000 lines in 30-line wheel steps with a 1200px tall viewport
    // (= 60 source lines per screen, matching what visibleLineWindow pads by)
    let w: VirtualWindow = { fromLine: 1, toLine: 121, lineHeightPx: 20 };
    let passes = 0;
    let steps = 0;
    for (let first = 1; first <= 2000; first += 30) {
      steps++;
      const vp = { first, last: first + 29, screensLines: 60, lineHeightPx: 20 };
      if (windowNeedsUpdate(w, vp)) {
        passes++;
        w = visibleLineWindow(view(2100, first - 1, first + 29, 1200, 20));
      }
    }
    // wheel steps are half a screen apart, so hysteresis must collapse them:
    // far fewer passes than steps, but the window still follows the viewport
    expect(passes).toBeLessThan(steps / 2);
    expect(passes).toBeGreaterThan(steps / 4);
  });
});

describe("the Split pane installs a virtual window (the missing wiring)", () => {
  const DOC = "# Alpha\n\npara one\n\n" + "filler line\n".repeat(200) + "\n# Omega\n";

  beforeEach(async () => {
    __resetSessionGate();
    setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
    localStorage.clear();
    useTabs.getState().closeAll();
    useWorkspace.getState().setRoot(null);
    useSettings.getState().reset();
    useSettings.setState({ loaded: true });
    useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
    useUi.setState({ quickPanel: null, menuOpen: null, sidebarTab: "files", toasts: [] });
    useOutline.getState().clear();
    await openFile("/Root/alpha.md");
  });

  /** import the pipeline only after the chunk has been pulled in */
  async function pipeline() {
    return import("../src/preview/pipeline");
  }

  it("source mode installs no window (the pane is not mounted)", async () => {
    render(<App />);
    const { previewPipeline } = await pipeline();
    expect(previewPipeline.visibleWindow).toBeNull();
  });

  it("split mode covers the whole short doc, so nothing is hidden", async () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
    const { previewPipeline } = await pipeline();
    const w = previewPipeline.visibleWindow;
    expect(w).not.toBeNull();
    const lines = DOC.split("\n").length;
    expect(w!.fromLine).toBe(1);
    expect(w!.toLine).toBeGreaterThan(1);
    expect(w!.toLine).toBeLessThanOrEqual(lines);
    // a doc this small fits inside any window => no spacers hide content
    const doc = screen.getByTestId("preview-doc");
    expect(doc.querySelector(".preview-spacer")).toBeNull();
  });

  it("unmounting the pane clears the window so the next document starts clean", async () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
    const { previewPipeline } = await pipeline();
    expect(previewPipeline.visibleWindow).not.toBeNull();
    fireEvent.click(screen.getByTestId("mode-source"));
    await waitFor(() => expect(screen.queryByTestId("preview-pane")).toBeNull());
    expect(previewPipeline.visibleWindow).toBeNull();
  });

  // jsdom has no layout: CodeMirror reports a zero-height viewport, so a scroll
  // cannot move the viewport and the re-arm path is not observable from here.
  // The spacer behaviour itself is covered by m4-render / m4-dompatch /
  // m4-pipeline, and the re-arm rule by the hysteresis tests above; this guard
  // only proves the pane still drives the window — the wiring that was entirely
  // missing, which is why the >2MB virtual path was dead code.
  it("the pane drives the window from the editor viewport (structural guard)", async () => {
    const src = (await import("../src/preview/PreviewPane.tsx?raw")).default as string;
    expect(src).toContain("visibleLineWindow(");
    expect(src).toContain("previewPipeline.setVisibleWindow(");
    expect(src).toMatch(/addEventListener\(\s*"scroll"\s*,\s*remeasure\s*,/);
    // and the window must not be applied to documents under the threshold, or
    // scrolling a mid-size doc would cost a full pass
    expect(src).toContain("VIRTUAL_THRESHOLD_CHARS");
  });
});
