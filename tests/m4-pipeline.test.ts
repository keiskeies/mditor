/**
 * M4 render pipeline (design doc §6.3 / §7.4.1, FR-pv-05; §9 gate 渲染快照测试).
 *
 * The pipeline owns the debounce, the frame-budget slicing, the DOM patch and
 * the outline publication — all four are asserted here against a real DOM root
 * with a virtual timer and a captured raf queue.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  PreviewPipeline,
  previewPipeline,
  measure,
  DEBOUNCE_MS,
  VIRTUAL_THRESHOLD_CHARS,
  type PreviewOptions,
} from "../src/preview/pipeline.js";
import { clearPreviewCache } from "../src/preview/renderer.js";
import { useOutline } from "../src/app/stores.js";
import { setBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };

let rafQueue: FrameRequestCallback[];
let cancelled: number[];

beforeEach(() => {
  vi.useFakeTimers();
  rafQueue = [];
  cancelled = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelled.push(id);
  });
  setBridge(createWebBridge({ seed: {} }));
  clearPreviewCache();
  useOutline.getState().clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flushRaf = (times = 1): void => {
  for (let n = 0; n < times; n++) {
    const q = rafQueue;
    rafQueue = [];
    for (const cb of q) cb(0);
  }
};

/**
 * Deterministic clock so the 8 ms frame budget becomes "8 blocks per slice".
 * Returns the restore hook.
 */
function stubClock(step: number): () => void {
  let t = 0;
  vi.stubGlobal("performance", { now: () => (t += step) });
  return () => vi.unstubAllGlobals();
}

const DOC = "# Title\n\nfirst para\n\n- a\n- b\n\n| x | y |\n| - | - |\n| 1 | 2 |";

describe("immediate render()", () => {
  let p: PreviewPipeline;
  let root: HTMLElement;

  beforeEach(() => {
    p = new PreviewPipeline();
    root = document.createElement("div");
    p.attachRoot(root, "/docs");
  });

  it("renders every block into the root in one deterministic pass", () => {
    p.render(DOC, BASE);
    expect(root.children.length).toBe(4);
    expect(root.querySelector("h1")?.textContent).toBe("Title");
    expect(p.stats.blocks).toBe(4);
    expect(p.stats.rendered).toBe(4);
    expect(p.stats.cached).toBe(0);
    expect(p.busy).toBe(false);
  });

  it("publishes the outline from the same pass (§7.4.2)", () => {
    p.render(DOC, BASE);
    expect(useOutline.getState().items.map((h) => [h.level, h.text, h.anchorId])).toEqual([[1, "Title", "mdh-0"]]);
  });

  it("the second identical render is fully cached", () => {
    p.render(DOC, BASE);
    p.render(DOC, BASE);
    expect(p.stats.cached).toBe(4);
    expect(p.stats.rendered).toBe(0);
    expect(root.children.length).toBe(4);
  });

  it("a one-word edit re-renders exactly one block (FR-pv-05)", () => {
    p.render(DOC, BASE);
    p.render(DOC.replace("first para", "first paragraph"), BASE);
    expect(p.stats.rendered).toBe(1);
    expect(p.stats.cached).toBe(3);
  });

  it("reports the patch stats through stats.patch", () => {
    p.render(DOC, BASE);
    const first = p.stats.patch!;
    expect(first.created).toBe(4);
    expect(first.reused).toBe(0);
    p.render(DOC, BASE);
    const again = p.stats.patch!;
    expect(again.created).toBe(0);
    expect(again.reused).toBe(4);
    expect(again.ms).toBeGreaterThanOrEqual(0);
  });

  it("calls onPatch once per pass with the final stats", () => {
    const seen: number[] = [];
    const off = p.setHooks({ onPatch: (s) => seen.push(s.blocks) });
    p.render(DOC, BASE);
    p.render(DOC + "\n\nmore", BASE);
    off();
    p.render(DOC, BASE);
    expect(seen).toEqual([4, 5]);
  });

  it("localizes relative images through the bridge asset url", () => {
    p.attachRoot(root, "/docs");
    p.render("![alt](img/a.png)", BASE);
    const img = root.querySelector("img")!;
    expect(img.getAttribute("data-src-path")).toBe("/docs/img/a.png");
    // the seam hands the resolved path to bridge.assetUrl(); the web bridge
    // encodes it, which proves the absolute path (not the raw relative src)
    // is what reaches the platform layer (FR-pv-03)
    expect(img.getAttribute("src")).toContain(encodeURIComponent("/docs/img/a.png"));
    expect(img.classList.contains("mditor-img")).toBe(true);
    expect(img.getAttribute("data-placeholder")).toBe("alt");
  });

  it("decorates fenced code with a copy button that calls the bridge", () => {
    p.render("```js\nconst a = 1;\n```", BASE);
    const btn = root.querySelector<HTMLButtonElement>(".mditor-copy")!;
    expect(btn).toBeTruthy();
    btn.click();
    expect((globalThis as Record<string, unknown>).__mditor_lastCopy).toBe("const a = 1;\n");
  });

  it("detachRoot keeps the outline but skips the DOM work", () => {
    p.detachRoot();
    expect(p.mounted).toBe(false);
    p.render(DOC, BASE);
    expect(root.children.length).toBe(0);
    expect(useOutline.getState().items).toHaveLength(1);
  });

  it("attachRoot mid-pass immediately replays the blocks collected so far", () => {
    // deterministic clock: every block costs 1 "ms", so one 8 ms slice renders
    // exactly 8 blocks and the pass is provably still in flight
    const restore = stubClock(1);
    try {
      const q = new PreviewPipeline();
      const many = Array.from({ length: 30 }, (_, i) => `para ${i}`).join("\n\n");
      q.schedule(many, BASE);
      vi.advanceTimersByTime(DEBOUNCE_MS);
      flushRaf(); // one slice: 8 blocks, pass still running
      expect(q.busy).toBe(true);
      const other = document.createElement("div");
      q.attachRoot(other, "/docs");
      expect(other.children.length).toBe(8);
      flushRaf(10);
      expect(other.children.length).toBe(30);
      expect(q.busy).toBe(false);
    } finally {
      restore();
    }
  });

  it("reset() clears DOM and outline", () => {
    p.render(DOC, BASE);
    p.reset();
    expect(root.children.length).toBe(0);
    expect(useOutline.getState().items).toHaveLength(0);
  });
});

describe("debounced schedule()", () => {
  let p: PreviewPipeline;
  let root: HTMLElement;

  beforeEach(() => {
    p = new PreviewPipeline();
    root = document.createElement("div");
    p.attachRoot(root, "");
  });

  it("nothing is rendered before the debounce elapses (FR-pv-05 typing)", () => {
    p.schedule("# A", BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS - 1);
    expect(root.children.length).toBe(0);
    expect(p.busy).toBe(true);
  });

  it("renders after the debounce once raf runs", () => {
    p.schedule("# A", BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(p.busy).toBe(true); // waiting for the first frame slice
    flushRaf();
    expect(root.children.length).toBe(1);
    expect(p.busy).toBe(false);
  });

  it("a burst of keystrokes coalesces into one pass", () => {
    for (let i = 1; i <= 20; i++) p.schedule("x".repeat(i), BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    flushRaf();
    expect(root.textContent).toBe("x".repeat(20));
    expect(p.stats.blocks).toBe(1);
  });

  it("an edit during the debounce window replaces the pending text", () => {
    p.schedule("old", BASE);
    vi.advanceTimersByTime(60);
    p.schedule("new", BASE);
    vi.advanceTimersByTime(60); // 120ms since the *second* call
    expect(root.textContent).toBe("");
    vi.advanceTimersByTime(DEBOUNCE_MS);
    flushRaf();
    expect(root.textContent).toBe("new");
  });

  it("cancel() drops both the timer and any in-flight slice", () => {
    p.schedule("# A", BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(p.busy).toBe(true);
    p.cancel();
    expect(p.busy).toBe(false);
    flushRaf();
    expect(root.children.length).toBe(0);
  });

  it("render() cancels a pending debounced pass (tab switch path)", () => {
    p.schedule("pending", BASE);
    p.render("immediate", BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS * 2);
    flushRaf();
    expect(root.textContent).toBe("immediate");
  });

  it("the pass is sliced when it exceeds the frame budget, patching progressively", () => {
    const big = Array.from({ length: 400 }, (_, i) => `para ${i} ${"lorem ipsum ".repeat(6)}`).join("\n\n");
    p.render(big, BASE); // warm the cache except for one edit
    const edited = big.replace("para 200 ", "para 200 EDIT ");
    p.schedule(edited, BASE);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    let frames = 0;
    while (p.busy && frames < 50) {
      flushRaf();
      frames++;
    }
    expect(p.stats.slices).toBeGreaterThanOrEqual(1);
    expect(root.textContent).toContain("EDIT");
    expect(p.stats.blocks).toBe(400);
  });

  it("stats.ms is a real duration for the pass", () => {
    p.render(DOC, BASE);
    expect(p.stats.ms).toBeGreaterThanOrEqual(0);
    expect(p.stats.patch?.ms).toBeGreaterThanOrEqual(0);
  });
});

describe("virtual window (§6.3 >2MB docs)", () => {
  let p: PreviewPipeline;
  let root: HTMLElement;

  beforeEach(() => {
    p = new PreviewPipeline();
    root = document.createElement("div");
    p.attachRoot(root, "");
  });

  it("is inert below the 2 MB threshold", () => {
    p.setVisibleWindow({ fromLine: 1, toLine: 2 });
    p.render("# small doc\n\npara", BASE);
    expect(root.children.length).toBe(2);
    expect(root.querySelector(".preview-spacer")).toBeNull();
  });

  it("kicks in above the threshold and emits spacers", () => {
    const para = "x".repeat(1_100);
    const huge = Array.from({ length: 2_100 }, (_, i) => `${para}-${i}`).join("\n\n");
    expect(huge.length).toBeGreaterThan(VIRTUAL_THRESHOLD_CHARS);
    p.setVisibleWindow({ fromLine: 1_000, toLine: 1_002, lineHeightPx: 20 });
    const t = measure(() => p.render(huge, BASE));
    expect(root.querySelector(".preview-spacer")).not.toBeNull();
    // the whole document is still *visited* (the outline stays complete) but only
    // a handful of blocks reach the DOM
    expect(p.stats.blocks).toBeLessThan(20);
    expect(t.ms).toBeLessThan(4000); // stays interactive
    p.setVisibleWindow(null);
  });

  it("the outline stays doc-wide even with a window", () => {
    const para = "x".repeat(1_100);
    const lines = Array.from({ length: 2_100 }, (_, i) => (i % 20 === 0 ? `# H${i}` : para));
    const huge = lines.join("\n\n");
    p.setVisibleWindow({ fromLine: 1_000, toLine: 1_002, lineHeightPx: 20 });
    p.render(huge, BASE);
    const items = useOutline.getState().items;
    expect(items.length).toBe(105); // every heading in the doc, not just the window
    const shown = [...root.querySelectorAll<HTMLElement>("[data-type='heading']")];
    expect(shown.length).toBeLessThan(items.length);
    for (const el of shown) {
      const line = Number(el.dataset.startLine);
      expect(items.some((h) => h.line === line && h.anchorId === el.dataset.anchor)).toBe(true);
    }
  });
});

describe("module singleton", () => {
  it("is the shared instance the pane talks to", () => {
    const root = document.createElement("div");
    previewPipeline.attachRoot(root, "");
    previewPipeline.render("# solo\n\npara", BASE);
    expect(root.querySelector("h1")?.textContent).toBe("solo");
    previewPipeline.reset();
    expect(root.children.length).toBe(0);
  });
});

describe("measure() bench helper", () => {
  it("returns the value and a non-negative duration", () => {
    const r = measure(() => 7);
    expect(r.value).toBe(7);
    expect(r.ms).toBeGreaterThanOrEqual(0);
  });
});
