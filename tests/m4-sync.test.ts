/**
 * M4 sync-scroll (design doc §6.3 / §7.4.2, FR-pv-01 "预览跟随"; §9 gate
 * 同步滚动单测). Pure geometry and the scroll mutex are tested directly; the DOM
 * wiring runs in jsdom with a captured raf queue and an instrumented scrollTop,
 * so every assertion is about *what was written and when*, never about timing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  interpolate,
  ratioMap,
  monotonePairs,
  buildPairs,
  offsetInScroll,
  ScrollLock,
  LOCK_MS,
  SyncScroll,
  requestGotoAnchor,
  onGotoAnchor,
  GOTO_ANCHOR_EVENT,
  type Pair,
  type SyncTargets,
  type AnchorSource,
} from "../src/preview/syncheight.js";

function rect(top: number): DOMRect {
  return { top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

describe("interpolate (piecewise-linear anchors)", () => {
  const pairs: Pair[] = [
    { x: 0, y: 0 },
    { x: 100, y: 200 },
    { x: 300, y: 240 },
    { x: 1000, y: 900 },
  ];

  it("exact anchors map exactly", () => {
    for (const p of pairs) expect(interpolate(p.x, pairs)).toBe(p.y);
  });

  it("midpoints interpolate linearly inside a segment", () => {
    expect(interpolate(50, pairs)).toBe(100);
    expect(interpolate(200, pairs)).toBe(220);
  });

  it("out-of-range input clamps to the first/last anchor", () => {
    expect(interpolate(-500, pairs)).toBe(0);
    expect(interpolate(9999, pairs)).toBe(900);
  });

  it("no anchors -> null (caller falls back to ratio)", () => {
    expect(interpolate(10, [])).toBeNull();
  });

  it("one anchor -> a constant map", () => {
    expect(interpolate(0, [{ x: 5, y: 42 }])).toBe(42);
    expect(interpolate(999, [{ x: 5, y: 42 }])).toBe(42);
  });

  it("handles many anchors (binary search picks the right segment)", () => {
    const many: Pair[] = Array.from({ length: 200 }, (_, i) => ({ x: i * 10, y: i * 3 }));
    expect(interpolate(1000, many)).toBe(300);
    expect(interpolate(1005, many)).toBe(301.5);
  });

  it("duplicate x values never produce NaN (defensive guard)", () => {
    const v = interpolate(5, [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 5, y: 20 }, { x: 5, y: 30 }]);
    expect(Number.isFinite(v)).toBe(true);
  });

  it("non-monotonic anchors are dropped first, then the map is a function", () => {
    const cleaned = monotonePairs([
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 5, y: 99 }, // x goes backwards
      { x: 20, y: 3 }, // y goes backwards
      { x: 30, y: 40 },
    ]);
    expect(cleaned).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 30, y: 40 },
    ]);
    expect(interpolate(20, cleaned)).toBe(22.5);
  });

  it("non-finite anchors are dropped", () => {
    expect(monotonePairs([{ x: NaN, y: 1 }, { x: 1, y: Infinity }, { x: 2, y: 3 }])).toEqual([{ x: 2, y: 3 }]);
  });

  it("duplicate x values collapse", () => {
    expect(monotonePairs([{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 5 }])).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 5 },
    ]);
  });
});

describe("ratioMap fallback", () => {
  it("maps proportionally", () => {
    expect(ratioMap(50, 100, 400)).toBe(200);
    expect(ratioMap(100, 100, 400)).toBe(400);
  });

  it("zero-height source yields 0 (never NaN)", () => {
    expect(ratioMap(0, 0, 500)).toBe(0);
    expect(ratioMap(10, -5, 500)).toBe(0);
  });

  it("clamps beyond the end", () => {
    expect(ratioMap(500, 100, 400)).toBe(400);
  });
});

describe("buildPairs / offsetInScroll (anchor geometry from the patched DOM)", () => {
  let preview: HTMLElement;
  beforeEach(() => {
    preview = document.createElement("div");
    preview.getBoundingClientRect = () => rect(0);
    preview.scrollTop = 0;
  });

  it("pairs every mounted block start line with the editor doc-space y", () => {
    const byLine = new Map<number, HTMLElement>();
    for (const line of [1, 4, 9]) {
      const el = document.createElement("div");
      el.getBoundingClientRect = () => rect(line * 30);
      byLine.set(line, el);
    }
    const src: AnchorSource = { startLines: [1, 4, 9], elementFor: (l) => byLine.get(l) ?? null };
    const t: SyncTargets = {
      editor: document.createElement("div"),
      preview,
      heightAtLine: (l) => l * 18,
      editorMax: () => 1000,
    };
    expect(buildPairs(t, src)).toEqual([
      { x: 18, y: 30 },
      { x: 72, y: 120 },
      { x: 162, y: 270 },
    ]);
  });

  it("skips lines whose block is not mounted (virtual window / spacers)", () => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => rect(40);
    const src: AnchorSource = { startLines: [1, 2, 3], elementFor: (l) => (l === 2 ? el : null) };
    const t: SyncTargets = { editor: document.createElement("div"), preview, heightAtLine: (l) => l * 10, editorMax: () => 1 };
    expect(buildPairs(t, src)).toEqual([{ x: 20, y: 40 }]);
  });

  it("out-of-order geometry (mid-layout) cannot make the map non-monotonic", () => {
    const a = document.createElement("div");
    a.getBoundingClientRect = () => rect(100);
    const b = document.createElement("div");
    b.getBoundingClientRect = () => rect(50);
    const src: AnchorSource = { startLines: [1, 2], elementFor: (l) => (l === 1 ? a : b) };
    const t: SyncTargets = { editor: document.createElement("div"), preview, heightAtLine: (l) => l * 10, editorMax: () => 1 };
    expect(buildPairs(t, src)).toEqual([{ x: 10, y: 100 }]);
  });

  it("offsetInScroll works in content space (adds the container scrollTop)", () => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => rect(500);
    preview.getBoundingClientRect = () => rect(100);
    preview.scrollTop = 300;
    expect(offsetInScroll(preview, el)).toBe(700);
  });
});

describe("ScrollLock (feedback-loop mutex, 120ms)", () => {
  it("the first side wins and can keep driving", () => {
    const l = new ScrollLock();
    expect(l.acquire("editor", 0)).toBe(true);
    expect(l.acquire("editor", 10)).toBe(true);
    expect(l.heldBy("editor", 20)).toBe(true);
  });

  it("the other side is blocked inside the window", () => {
    const l = new ScrollLock();
    expect(l.acquire("editor", 0)).toBe(true);
    expect(l.acquire("preview", LOCK_MS - 1)).toBe(false);
    expect(l.heldBy("preview", LOCK_MS - 1)).toBe(false);
  });

  it("the other side takes over once the window has expired", () => {
    const l = new ScrollLock();
    expect(l.acquire("editor", 0)).toBe(true);
    expect(l.acquire("preview", LOCK_MS)).toBe(true);
    expect(l.heldBy("preview", LOCK_MS + 1)).toBe(true);
  });

  it("release() frees the lock immediately", () => {
    const l = new ScrollLock();
    l.acquire("editor", 0);
    l.release();
    expect(l.acquire("preview", 1)).toBe(true);
    expect(l.heldBy("editor", 1)).toBe(false);
  });
});

describe("SyncScroll DOM wiring (jsdom)", () => {
  interface Fake {
    el: HTMLElement;
    setter: ReturnType<typeof vi.fn>;
    setTop(v: number): void;
  }

  function makeScrollable(scrollHeight: number, clientHeight: number): Fake {
    const el = document.createElement("div");
    let top = 0;
    const setter = vi.fn((v: number) => {
      top = v;
    });
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => setter(v),
    });
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
    el.getBoundingClientRect = () => rect(0);
    return { el, setter, setTop: (v: number) => (top = v) };
  }

  let editor: Fake;
  let preview: Fake;
  let b3: HTMLElement;
  let b7: HTMLElement;
  let sync: SyncScroll;
  let clock: { t: number };
  let rafQueue: FrameRequestCallback[];
  let cancelled: number;

  const flushRaf = (): void => {
    const q = rafQueue;
    rafQueue = [];
    for (const cb of q) cb(0);
  };

  beforeEach(() => {
    rafQueue = [];
    cancelled = 0;
    clock = { t: 0 };
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      cancelled++;
    });

    editor = makeScrollable(2000, 400); // editorMax = 1600
    preview = makeScrollable(1200, 400); // previewMax = 800
    b3 = document.createElement("div");
    b3.dataset.startLine = "3";
    b3.getBoundingClientRect = () => rect(24); // preview content y of line 3
    b7 = document.createElement("div");
    b7.dataset.startLine = "7";
    b7.getBoundingClientRect = () => rect(120);
    preview.el.append(b3, b7);

    sync = new SyncScroll({ follow: true, now: () => clock.t });
    sync.bind(
      {
        editor: editor.el,
        preview: preview.el,
        heightAtLine: (line) => (line - 1) * 24, // line 3 -> 48, line 7 -> 144
        editorMax: () => editor.el.scrollHeight - editor.el.clientHeight,
      },
      { startLines: [3, 7], elementFor: (l) => (preview.el.querySelector(`[data-start-line="${l}"]`) as HTMLElement) ?? null },
    );
    // anchors: {x:48,y:24} and {x:144,y:120}
  });

  afterEach(() => {
    sync.unbind();
    vi.unstubAllGlobals();
  });

  it("bind() computes one anchor pair per mounted block", () => {
    expect(sync.anchorCount).toBe(2);
  });

  it("editor scroll drives the preview through the anchor map", () => {
    editor.setTop(96); // halfway between the two anchors
    editor.el.dispatchEvent(new Event("scroll"));
    expect(rafQueue).toHaveLength(1); // rAF-coalesced, not per event
    flushRaf();
    expect(preview.setter).toHaveBeenCalledWith(72); // 24 + 0.5 * (120-24)
    expect(preview.el.scrollTop).toBe(72);
  });

  it("several scroll events in one frame schedule a single pass", () => {
    for (const top of [10, 20, 30]) {
      editor.setTop(top);
      editor.el.dispatchEvent(new Event("scroll"));
    }
    expect(rafQueue).toHaveLength(1);
  });

  it("follow=false stops the preview from tracking the editor", () => {
    sync.setFollow(false);
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll"));
    expect(rafQueue).toHaveLength(0);
    expect(preview.setter).not.toHaveBeenCalled();
  });

  it("preview scroll still drives the editor when follow is off (mirrored map)", () => {
    sync.setFollow(false);
    preview.setTop(120);
    preview.el.dispatchEvent(new Event("scroll"));
    expect(editor.setter).toHaveBeenLastCalledWith(144);
  });

  it("the 120ms lock stops the echo from scrolling the editor back", () => {
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.el.scrollTop).toBe(24);
    // the write above makes the preview fire a scroll event: it must be ignored
    preview.el.dispatchEvent(new Event("scroll"));
    expect(editor.setter).not.toHaveBeenCalled();
    expect(cancelled).toBe(0);
  });

  it("after the lock window expires the preview side may drive again", () => {
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    clock.t = LOCK_MS + 1;
    preview.setTop(120);
    preview.el.dispatchEvent(new Event("scroll"));
    expect(editor.setter).toHaveBeenLastCalledWith(144);
  });

  it("a sub-pixel target is not written at all (no jitter)", () => {
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.setter).toHaveBeenCalledTimes(1); // -> 24
    editor.setTop(48.4); // maps to 24.4 -> rounds back to 24
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.setter).toHaveBeenCalledTimes(1);
    expect(preview.el.scrollTop).toBe(24);
  });

  it("scrolling past the last anchor clamps instead of over-scrolling", () => {
    editor.setTop(1600);
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.el.scrollTop).toBe(120);
  });

  it("refreshWith re-reads the anchor set after a patch pass", () => {
    expect(sync.anchorCount).toBe(2);
    sync.refreshWith([3]);
    expect(sync.anchorCount).toBe(1);
    const b9 = document.createElement("div");
    b9.dataset.startLine = "9";
    b9.getBoundingClientRect = () => rect(200);
    preview.el.appendChild(b9);
    sync.refreshWith([3, 7, 9]);
    expect(sync.anchorCount).toBe(3);
    // a spacer line (no mounted element) never becomes an anchor
    sync.refreshWith([3, 5, 9]);
    expect(sync.anchorCount).toBe(2);
  });

  it("scrollToAnchor moves both sides and records the applied values", () => {
    sync.scrollToAnchor(320.4, 140.6);
    expect(preview.el.scrollTop).toBe(320);
    expect(editor.el.scrollTop).toBe(141);
    expect(sync.debugLast()).toEqual({ preview: 320, editor: 141 });
  });

  it("unbind detaches the listeners and drops stale anchors", () => {
    sync.unbind();
    editor.setTop(500);
    editor.el.dispatchEvent(new Event("scroll"));
    preview.el.dispatchEvent(new Event("scroll"));
    expect(preview.setter).not.toHaveBeenCalled();
    expect(editor.setter).not.toHaveBeenCalled();
    expect(sync.anchorCount).toBe(0);
  });

  it("re-binding replaces the anchors instead of stacking listeners", () => {
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll")); // leaves one raf pending
    expect(rafQueue).toHaveLength(1);
    sync.bind(
      { editor: editor.el, preview: preview.el, heightAtLine: (l) => (l - 1) * 24, editorMax: () => 1600 },
      { startLines: [3], elementFor: (l) => (l === 3 ? b3 : null) },
    );
    expect(sync.anchorCount).toBe(1);
    expect(cancelled).toBe(1); // bind() -> unbind() cancelled the pending raf
    rafQueue = [];
    editor.setTop(48);
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.setter).toHaveBeenCalledTimes(1); // one listener pair, not two
  });

  it("no anchors at all => ratio fallback on the editor side", () => {
    const s2 = new SyncScroll({ follow: true, now: () => 0 });
    s2.bind(
      { editor: editor.el, preview: preview.el, heightAtLine: () => 0, editorMax: () => 1600 },
      { startLines: [], elementFor: () => null },
    );
    expect(s2.anchorCount).toBe(0);
    editor.setTop(800); // half of editorMax
    editor.el.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(preview.el.scrollTop).toBe(400); // half of previewMax (1200-400)
    s2.unbind();
  });
});

describe("goto-anchor seam (§7.4.2)", () => {
  it("requestGotoAnchor reaches the mounted pane with the id", () => {
    const seen: string[] = [];
    const off = onGotoAnchor((d) => seen.push(d.anchorId));
    requestGotoAnchor("mdh-3");
    requestGotoAnchor("mdh-1", 120);
    off();
    requestGotoAnchor("mdh-9");
    expect(seen).toEqual(["mdh-3", "mdh-1"]);
  });

  it("carries the optional editorTop", () => {
    let top: number | undefined;
    const off = onGotoAnchor((d) => (top = d.editorTop));
    window.dispatchEvent(new CustomEvent(GOTO_ANCHOR_EVENT, { detail: { anchorId: "mdh-2", editorTop: 77 } }));
    off();
    expect(top).toBe(77);
  });

  it("an unmounted pane simply drops the request (no throw)", () => {
    expect(() => requestGotoAnchor("mdh-0")).not.toThrow();
  });
});
