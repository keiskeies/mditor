/**
 * B66 regression — "跟随滚动" silently dies after a tab switch / pane remount.
 *
 * Root cause: `PreviewPane` bound `SyncScroll` exactly once in its mount effect,
 * to whatever `EditorView`/`scrollDOM` was live at mount. When the active editor
 * view is re-created (CodeMirror gives a *new* `scrollDOM`) on a tab switch or a
 * pane remount, the mount effect never re-runs (deps `[tabId, docPath]`), so the
 * sync scroll keeps listening to the **detached** old scroller and the preview
 * stops following.
 *
 * Fix (v1.0.28): a `[view, tabId]`-keyed effect re-binds `SyncScroll` to the
 * current `EditorView` (resolved via `editorSessions.withView`) whenever the view
 * identity changes, and unbinds the stale scroller first.
 *
 * This test drives the REAL `<PreviewPane/>` + the real `SyncScroll` + the real
 * `editorSessions` lifecycle, so it would fail without the fix:
 *   - with the fix:  after swapping the live view, the detached `viewA` no longer
 *     moves the preview, and the new `viewB` does.
 *   - without the fix: the sync stays bound to the destroyed `viewA` scroller, so
 *     the live `viewB` never moves the preview → the "viewB drives" assertion fails.
 *
 * jsdom has no layout, so we force the deterministic ratio-map branch of the sync
 * (anchor pairs cleared) and fake the scroll metrics of both scrollers. The mock
 * overrides `SyncScroll.refresh()` so every (re)bind yields an empty anchor set and
 * `ratioMap` governs the mapping, while the real scroll/follow/lock/rAF logic is
 * exercised unchanged.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { useState } from "react";
import type { EditorView } from "@codemirror/view";

import { editorSessions } from "../src/editor/sessions.js";
import { useSettings } from "../src/app/settings.js";
import { PreviewPane } from "../src/preview/PreviewPane.js";
import { setBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { previewPipeline } from "../src/preview/pipeline.js";
import { clearPreviewCache } from "../src/preview/renderer.js";

// jsdom has no layout engine, so the real `buildPairs()` cannot measure anchor
// geometry (getBoundingClientRect() is all zeros) and would emit degenerate
// {y:0} anchors that short-circuit the ratio map. Force the ratio-map branch by
// clearing the anchor pairs after every (re)bind. `refresh()` is a virtual
// method on SyncScroll, so overriding it here neutralises the real buildPairs
// without touching the real scroll/follow/lock logic we are regressing. The
// SyncScroll *export* override does reach PreviewPane's `new SyncScroll(...)`.
vi.mock("../src/preview/syncheight.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/preview/syncheight.js")>();
  class RatioSync extends mod.SyncScroll {
    override refresh(): void {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this as any).pairs = [];
    }
  }
  return { ...mod, SyncScroll: RatioSync };
});

const TAB = "tab-b66";
const DOC = "# A\n\n" + Array.from({ length: 40 }, (_, i) => `line ${i + 1} prose`).join("\n\n") + "\n";

// jsdom does not fire requestAnimationFrame unless `pretendToBeVisual` is set, so
// SyncScroll's rAF-coalesced handler never runs. Stub the queue and drain it by hand
// (same technique as m4-sync.test.ts).
//
// The scroll mutex (ScrollLock, LOCK_MS=120) gates *starting* a follow pass on the
// owning side: a "preview" scroll within 120 ms starves a subsequent "editor" scroll.
// Real wall-clock time in a fast test skips past that window, so we drive `performance.now`
// from a deterministic clock and advance it between phases. Because the ratio map is
// symmetric (preview→editor maps back to the exact editor value), the feedback bounce is
// always a no-op, so advancing the clock keeps the test flake-free and deterministic.
let rafQueue: FrameRequestCallback[] = [];
let clock = 0;
const LOCK_EPOCH = 200; // > LOCK_MS so each phase owns a fresh mutex epoch
beforeEach(() => {
  rafQueue = [];
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue[id - 1] = undefined as unknown as FrameRequestCallback;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function flushRaf(): void {
  clock += LOCK_EPOCH;
  const q = rafQueue;
  rafQueue = [];
  for (const cb of q) {
    cb?.(clock);
  }
}

/** Replace scroll metrics on a real element so the ratio map is observable. */
function fakeScrollMetrics(el: HTMLElement, scrollHeight: number, clientHeight: number): void {
  let top = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      el.dispatchEvent(new Event("scroll"));
    },
  });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
}

function scrollTo(view: EditorView, top: number): void {
  act(() => {
    view.scrollDOM.scrollTop = top;
  });
}

function Harness({ view }: { view?: EditorView | null }) {
  const [text] = useState(DOC);
  return <PreviewPane tabId={TAB} docPath="/Root/t.md" text={text} view={view} />;
}

describe("B66: follow-scroll survives an EditorView swap", () => {
  let hostA: HTMLElement;
  let hostB: HTMLElement;
  let viewA: EditorView;
  let viewB: EditorView;

  beforeEach(() => {
    setBridge(createWebBridge({ seed: {} }));
    clearPreviewCache();
    previewPipeline.reset();
    useSettings.getState().patch({ previewFollow: true, previewFontScale: 1, previewNarrow: false });

    hostA = document.createElement("div");
    hostB = document.createElement("div");
    document.body.append(hostA, hostB);

    editorSessions.ensure(TAB, DOC, {
      mode: "split",
      wordWrap: true,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: true,
    });
    const attached = editorSessions.attach(TAB, hostA, { onDocChanged: () => undefined, onCursor: () => undefined });
    if (!attached) throw new Error("viewA failed to attach");
    viewA = attached;
    fakeScrollMetrics(viewA.scrollDOM, 2000, 400); // editorMax = 1600
  });

  afterEach(() => {
    previewPipeline.reset();
    editorSessions.dispose(TAB);
    hostA.remove();
    hostB.remove();
  });

  it("re-binds to the new EditorView so the live scroller drives the preview and the detached one does not", async () => {
    const { rerender } = render(<Harness view={viewA} />);

    const body = await screen.findByTestId("preview-body");
    fakeScrollMetrics(body, 1200, 400); // previewMax = 800

    // --- Phase A: the initially-bound viewA should drive the preview. ---------
    // editor 800 / editorMax 1600 * previewMax 800 = 400
    scrollTo(viewA, 800);
    flushRaf();
    expect(body.scrollTop).toBe(400); // follow works on mount

    // --- Swap the LIVE session view (tab switch / pane remount semantics). ----
    act(() => {
      editorSessions.detach(TAB);
    });
    const attachedB = editorSessions.attach(TAB, hostB, { onDocChanged: () => undefined, onCursor: () => undefined });
    if (!attachedB) throw new Error("viewB failed to attach");
    viewB = attachedB;
    fakeScrollMetrics(viewB.scrollDOM, 2000, 400);

    act(() => {
      rerender(<Harness view={viewB} />);
    });

    // reset the preview so a later move is unambiguous
    act(() => {
      body.scrollTop = 0;
    });

    // --- Phase B1: the DETACHED viewA must NOT move the preview. --------------
    scrollTo(viewA, 800);
    flushRaf();
    expect(body.scrollTop).toBe(0); // stale scroller is no longer wired

    // --- Phase B2: the LIVE viewB MUST drive the preview. ----------------------
    // editor 1600 / editorMax 1600 * previewMax 800 = 800
    scrollTo(viewB, 1600);
    flushRaf();
    expect(body.scrollTop).toBe(800); // new scroller is wired (the B66 fix)
  });
});
