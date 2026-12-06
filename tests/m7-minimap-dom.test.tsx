/**
 * FR-ed-08 (B59) — the minimap *component*: what the DOM actually says.
 *
 * The pure layer (tests/m7-minimap.test.ts) owns the math. This file owns the parts
 * only a mount can prove:
 *   - the column really is 90 px and really cannot be squeezed (inline styles, because
 *     ruling 19 says the geometry module is the single source of truth and jsdom
 *     resolves neither stylesheets nor custom properties from imported CSS);
 *   - the slider appears exactly when there is more to see, and at the geometry the
 *     pure layer computed;
 *   - hover changes the slider's *fill* and *border colour* and never its opacity
 *     (an opacity fade would hide the grab target and make the assertion vacuous);
 *   - a click moves the viewport *and* the caret, a slider drag moves only the
 *     viewport, and a drag's first move cannot teleport the viewport;
 *   - the ink is actually painted, at the panel's real size.
 *
 * jsdom gives <canvas>.getContext() back as null and clientWidth/clientHeight as 0,
 * so the panel's box and the 2d context are both stubbed here — exactly the pattern
 * tests/m4-sync.test.ts uses for scroll geometry.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, type RenderResult } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import {
  hexOrFallback,
  lineMetrics,
  minimapPalette,
  paletteFromTokens,
  Minimap,
  type MinimapTokens,
} from "../src/editor/Minimap";
import { MINIMAP_HOVER_TRANSITION_MS, MINIMAP_WIDTH_PX } from "../src/editor/minimapGeometry";
import { sliderRect } from "../src/editor/minimapModel";

/* --------------------------- the fake editor --------------------------- */

interface Stubs {
  view: EditorView;
  dispatched: { anchor?: number }[];
  scrollTops: number[];
  setScrollTop(v: number): void;
}

/**
 * A view shaped like CodeMirror where the minimap touches it: `state` is a real
 * `EditorState` (so doc metrics and the caret are the genuine article), while the DOM
 * half is a plain div with the three scroll numbers defined, and the viewport blocks are
 * handed over explicitly so the expected tops are known rather than measured.
 */
function fakeEditor(
  text: string,
  opts: { clientH: number; contentH: number; lineHeight?: number; panelTop?: number },
): Stubs {
  const state = EditorState.create({ doc: text });
  const lh = opts.lineHeight ?? 20;
  let top = 0;
  const blocks: { from: number; to: number; top: number; height: number }[] = [];
  for (let i = 1; i <= state.doc.lines; i++) {
    const l = state.doc.line(i);
    blocks.push({ from: l.from, to: l.to, top, height: lh });
    top += lh;
  }
  let scrollTop = 0;
  const scrollTops: number[] = [];
  const dispatched: { anchor?: number }[] = [];
  const scrollDOM = document.createElement("div");
  Object.defineProperty(scrollDOM, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v;
      scrollTops.push(v);
    },
  });
  Object.defineProperty(scrollDOM, "clientHeight", { configurable: true, value: opts.clientH });
  Object.defineProperty(scrollDOM, "scrollHeight", { configurable: true, value: opts.contentH });

  const view = {
    state,
    scrollDOM,
    viewportLineBlocks: blocks,
    defaultLineHeight: lh,
    dispatch: (tr: { selection?: { anchor?: number } }) => {
      dispatched.push(tr.selection ?? {});
    },
  };
  return {
    view: view as unknown as EditorView,
    dispatched,
    scrollTops,
    setScrollTop: (v: number) => {
      scrollTop = v;
    },
  };
}

/** the panel's real box: jsdom reports 0 for both client sizes */
function stubPanelBox(panel: HTMLElement, w: number, h: number, top = 50, left = 100): void {
  Object.defineProperty(panel, "clientWidth", { configurable: true, value: w });
  Object.defineProperty(panel, "clientHeight", { configurable: true, value: h });
  panel.getBoundingClientRect = () =>
    ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h, toJSON: () => ({}) }) as DOMRect;
}

/* --------------------------- the paint recorder --------------------------- */

interface Fill {
  style: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function installCanvasRecorder(): { fills: Fill[]; transforms: number[] } {
  const fills: Fill[] = [];
  const transforms: number[] = [];
  let style = "";
  const fake = {
    get fillStyle() {
      return style;
    },
    set fillStyle(v: string) {
      style = v;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style, x, y, w, h });
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      transforms.push(a, b, c, d, e, f);
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    fake as unknown as CanvasRenderingContext2D,
  );
  return { fills, transforms };
}

/** the recorder also saw the pre-layout pass (a 0-height column, which is what a real
 *  browser has before layout) — the pass that matters is the last one */
function splitPaintPasses(fills: Fill[]): Fill[][] {
  const passes: Fill[][] = [];
  for (const f of fills) {
    // the background fill is the only one at the canvas origin; the ink starts at
    // MINIMAP_PAD_X, so a fill at (0,0) opens a pass
    if (f.x === 0 && f.y === 0) passes.push([f]);
    else if (passes.length) passes[passes.length - 1]!.push(f);
  }
  return passes;
}

/** tsconfig lib predates Array#at */
function last<T>(a: T[]): T | undefined {
  return a[a.length - 1];
}

const TOKENS: MinimapTokens = {
  bg: "#1c1f24",
  fg: "#2c2f33",
  accent: "#1f6feb",
  heading: "#c678dd",
  code: "#98c379",
  quote: "#7f848e",
};

function giveTokens(el: HTMLElement): void {
  el.style.setProperty("--bg-editor", TOKENS.bg);
  el.style.setProperty("--fg", TOKENS.fg);
  el.style.setProperty("--accent", TOKENS.accent);
  el.style.setProperty("--syn-heading", TOKENS.heading);
  el.style.setProperty("--syn-string", TOKENS.code);
  el.style.setProperty("--syn-comment", TOKENS.quote);
}

/** 100 lines: 2000 px of content in a 400 px viewport in a 400 px column */
function doc100(): string {
  return Array.from({ length: 100 }, (_, i) => (i % 10 === 0 ? `## Head ${i}` : `line ${i}`)).join("\n");
}

interface Mounted {
  stubs: Stubs;
  panel: HTMLElement;
  slider: HTMLElement | null;
  rerender(text: string): void;
}

/**
 * mount → stub the box and the tokens → re-render so the debounced ink pass runs with
 * those numbers in place. (Without the re-render the first pass sees a 0-height column,
 * which is exactly what a real browser does before layout — the ResizeObserver path that
 * would normally fix it is the no-op stub in tests/setup.ts.)
 */
let lastUtils: RenderResult | null = null;

async function mount(
  text: string,
  opts: { panelH?: number; clientH?: number; contentH?: number; scrollTop?: number } = {},
): Promise<Mounted> {
  const panelH = opts.panelH ?? 400;
  const stubs = fakeEditor(text, {
    clientH: opts.clientH ?? 400,
    contentH: opts.contentH ?? 2000,
  });
  if (opts.scrollTop) stubs.setScrollTop(opts.scrollTop);
  lastUtils?.unmount();
  const utils = render(<Minimap tabId="t1" view={stubs.view} docText={text} />);
  lastUtils = utils;
  const panel = screen.getByTestId("minimap");
  stubPanelBox(panel, MINIMAP_WIDTH_PX, panelH);
  giveTokens(panel);
  utils.rerender(<Minimap tabId="t1" view={stubs.view} docText={text} />);
  await waitFor(() => expect(screen.getByTestId("minimap-canvas")).toBeTruthy());
  // one more tick for the debounced ink pass
  await new Promise((r) => setTimeout(r, 200));
  return {
    stubs,
    panel,
    slider: document.querySelector('[data-testid="minimap-slider"]'),
    rerender: (t: string) => utils.rerender(<Minimap tabId="t1" view={stubs.view} docText={t} />),
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FR-ed-08 the column (§5.1 宽 90px)", () => {
  it("is 90px wide, cannot be squeezed, and clips its own canvas", async () => {
    const { panel } = await mount(doc100());
    expect(panel.getAttribute("data-width")).toBe(String(MINIMAP_WIDTH_PX));
    expect(panel.style.width).toBe("90px");
    expect(panel.style.minWidth).toBe("90px");
    expect(panel.style.flex).toBe("0 0 auto");
    // load-bearing inline, not stylesheet-only: the canvas and slider are absolutely
    // positioned inside, and the ink must not escape the column
    expect(panel.style.position).toBe("relative");
    expect(panel.style.overflow).toBe("hidden");
    // the picture itself must never claim a width the §5.1 row does not allow
    expect(MINIMAP_WIDTH_PX).toBe(90);
  });

  it("is hidden from assistive tech and carries a tooltip that explains the two gestures", async () => {
    const { panel } = await mount(doc100());
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    const title = panel.getAttribute("title") ?? "";
    expect(title.length).toBeGreaterThan(0);
    expect(title).not.toBe("minimap.hint"); // a missing i18n key would show the raw id
  });

  it("publishes the frozen slider numbers as custom properties for app.css", async () => {
    const { panel } = await mount(doc100());
    expect(panel.style.getPropertyValue("--mm-hover-ms")).toBe(`${MINIMAP_HOVER_TRANSITION_MS}ms`);
    expect(panel.style.getPropertyValue("--mm-slider-hover")).toBeTruthy();
    expect(panel.style.getPropertyValue("--mm-slider-border-idle")).toBeTruthy();
  });

  it("sizes the canvas in device pixels, not CSS pixels", async () => {
    installCanvasRecorder();
    const { panel } = await mount(doc100());
    const canvas = screen.getByTestId("minimap-canvas") as HTMLCanvasElement;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
    expect(canvas.width).toBe(Math.round(MINIMAP_WIDTH_PX * dpr));
    expect(canvas.height).toBe(Math.round((panel.clientHeight as number) * dpr));
    // the CSS box still covers the column exactly, so the extra device pixels do not
    // make the picture bigger on screen
    expect(canvas.style.width).toBe("100%");
    expect(canvas.style.height).toBe("100%");
  });

  it("paints the background and the ink at the column's real size", async () => {
    const rec = installCanvasRecorder();
    await mount(doc100());
    // the recorder also saw the pre-layout pass (a 0-height column, which is what a
    // real browser has before layout) — the pass that matters is the last one
    const passes = splitPaintPasses(rec.fills);
    expect(passes.length, "nothing was painted").toBeGreaterThan(1);
    const pass = passes[passes.length - 1]!;
    const bg = pass[0]!;
    expect(bg.x).toBe(0);
    expect(bg.y).toBe(0);
    expect(bg.w).toBe(MINIMAP_WIDTH_PX);
    expect(bg.h).toBe(400);
    expect(bg.style).toBe(paletteFromTokens(TOKENS).colors.bg);
    // headings are the strongest ink, per the palette the tokens produce
    const pal = paletteFromTokens(TOKENS);
    const styles = new Set(pass.slice(1).map((f) => f.style));
    expect(styles.has(pal.colors.ink.heading), "no heading ink painted").toBe(true);
    expect(styles.has(pal.colors.ink.text), "no body ink painted").toBe(true);
    // ...and no ink leaves the column, on screen this time
    for (const f of pass.slice(1)) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x + f.w).toBeLessThanOrEqual(MINIMAP_WIDTH_PX);
      expect(f.y + f.h).toBeLessThanOrEqual(400);
    }
  });

  it("paints nothing but the background when there is no editor (no active tab)", async () => {
    const rec = installCanvasRecorder();
    render(<Minimap tabId="t0" view={null} docText="" />);
    const panel = screen.getByTestId("minimap");
    stubPanelBox(panel, MINIMAP_WIDTH_PX, 400);
    giveTokens(panel);
    await waitFor(() => expect(rec.fills.length).toBeGreaterThan(0));
    expect(rec.fills.length).toBe(1);
    expect(screen.queryByTestId("minimap-slider")).toBeNull();
  });
});

describe("FR-ed-08 the slider (滑块 hover 显现)", () => {
  it("exists only when the document does not fit", async () => {
    const fits = await mount(doc100(), { clientH: 2000, contentH: 2000 });
    expect(fits.slider, "slider shown for a document with nothing left to scroll").toBeNull();
    const overflow = await mount(doc100(), { clientH: 400, contentH: 2000 });
    expect(overflow.slider).toBeTruthy();
  });

  it("sits and stretches exactly where the scroll numbers say", async () => {
    const m = await mount(doc100(), { scrollTop: 800 });
    const want = sliderRect(800, 400, 2000, 400);
    const el = m.slider!;
    expect(el.style.top).toBe(`${want.y}px`);
    expect(el.style.height).toBe(`${want.h}px`);
    // the height is the viewport's share of the whole document — the one number the
    // minimap promises the user about how much of the document they are looking at
    expect(want.h).toBeCloseTo((400 / 2000) * 400, 6);
  });

  it("reveals the fill on hover by colour, never by opacity", async () => {
    const m = await mount(doc100());
    const el = m.slider!;
    const pal = paletteFromTokens(TOKENS);
    expect(el.style.background).toBe(pal.sliderFillIdle);
    expect(el.style.border).toContain(pal.sliderBorderIdle);
    expect(el.getAttribute("data-shown")).toBe("0");
    // the whole element must not be transparent at idle: that is the point of colouring
    // fill and border separately, and it is what makes the hover assertion non-vacuous
    expect(el.style.opacity, "the slider is faded by opacity").toBe("");

    fireEvent.mouseEnter(m.panel);
    const hover = screen.getByTestId("minimap-slider");
    expect(hover.getAttribute("data-shown")).toBe("1");
    expect(m.panel.getAttribute("data-hover")).toBe("1");
    expect(hover.style.background).toBe(pal.sliderFillHover);
    expect(hover.style.border).toContain(pal.sliderBorderHover);
    expect(hover.style.background).not.toBe(pal.sliderFillIdle);
    expect(hover.style.opacity).toBe("");

    fireEvent.mouseLeave(m.panel);
    expect(screen.getByTestId("minimap-slider").getAttribute("data-shown")).toBe("0");
    expect(screen.getByTestId("minimap-slider").style.background).toBe(pal.sliderFillIdle);
  });

  it("stays visible while being dragged, so it does not vanish under the pointer", async () => {
    const m = await mount(doc100());
    const el = m.slider!;
    const sr = sliderRect(0, 400, 2000, 400);
    fireEvent.mouseDown(m.panel, { clientY: 50 + sr.y + sr.h / 2, clientX: 145 });
    expect(screen.getByTestId("minimap-slider").getAttribute("data-shown")).toBe("1");
    // the column's own :hover state is not what keeps it shown mid-drag
    fireEvent.mouseLeave(m.panel);
    expect(screen.getByTestId("minimap-slider").getAttribute("data-shown")).toBe("1");
    fireEvent.mouseUp(window);
    expect(screen.getByTestId("minimap-slider").getAttribute("data-shown")).toBe("0");
  });
});

describe("FR-ed-08 click and drag", () => {
  it("a click scrolls the aimed-at line to the top and puts the caret there", async () => {
    const m = await mount(doc100());
    // panel y 200 in a 400px column over 2000px of content = editor y 1000 = line 51
    fireEvent.mouseDown(m.panel, { clientY: 50 + 200, clientX: 145 });
    expect(last(m.stubs.scrollTops)).toBeCloseTo(1000, 6);
    expect(m.stubs.dispatched.length).toBe(1);
    const anchor = m.stubs.dispatched[0]!.anchor!;
    expect(anchor).toBe(m.stubs.view.state.doc.line(51).from);
    fireEvent.mouseUp(window);
  });

  it("a click near the bottom never overscrolls past the last line", async () => {
    const m = await mount(doc100());
    fireEvent.mouseDown(m.panel, { clientY: 50 + 399, clientX: 145 });
    expect(last(m.stubs.scrollTops)).toBeLessThanOrEqual(2000 - 400);
    expect(m.stubs.dispatched.length).toBe(1);
    fireEvent.mouseUp(window);
  });

  it("dragging the slider moves the viewport and nothing else", async () => {
    const m = await mount(doc100());
    const sr = sliderRect(0, 400, 2000, 400);
    fireEvent.mouseDown(m.panel, { clientY: 50 + sr.y + 40, clientX: 145 });
    expect(m.stubs.dispatched.length, "a slider grab moved the caret").toBe(0);
    fireEvent.mouseMove(window, { clientY: 50 + sr.y + 140, clientX: 145 });
    // 100 px down a 320 px track over 1600 px of scroll = 500 px
    expect(last(m.stubs.scrollTops)).toBeCloseTo(500, 6);
    fireEvent.mouseUp(window);
    // released: further pointer motion must not keep scrolling
    fireEvent.mouseMove(window, { clientY: 50 + sr.y + 300, clientX: 145 });
    expect(last(m.stubs.scrollTops)).toBeCloseTo(500, 6);
  });

  it("the first move of a drag cannot jump the viewport, because the grab offset is kept", async () => {
    const m = await mount(doc100(), { scrollTop: 800 });
    const sr = sliderRect(800, 400, 2000, 400);
    const y0 = 50 + sr.y + 5; // 5px into the slider
    fireEvent.mouseDown(m.panel, { clientY: y0, clientX: 145 });
    // one pixel of pointer motion may not move the document by a whole viewport
    fireEvent.mouseMove(window, { clientY: y0 + 1, clientX: 145 });
    expect(Math.abs((last(m.stubs.scrollTops) ?? 0) - 800)).toBeLessThan(10);
    fireEvent.mouseUp(window);
  });

  it("following the editor's own scroll keeps the slider in step", async () => {
    const m = await mount(doc100(), { scrollTop: 800 });
    expect(screen.getByTestId("minimap-slider").style.top).toBe(`${sliderRect(800, 400, 2000, 400).y}px`);
    m.stubs.setScrollTop(1600);
    m.stubs.view.scrollDOM.dispatchEvent(new Event("scroll"));
    await waitFor(() =>
      expect(screen.getByTestId("minimap-slider").style.top).toBe(`${sliderRect(1600, 400, 2000, 400).y}px`),
    );
  });
});

describe("FR-ed-08 palette follows the theme tokens", () => {
  it("the same algebra produces different ink for dark and light tokens", () => {
    const dark = paletteFromTokens(TOKENS);
    const light = paletteFromTokens({
      bg: "#fafafa",
      fg: "#2c2f33",
      accent: "#0b62d6",
      heading: "#7c3aed",
      code: "#0a7d38",
      quote: "#6b7280",
    });
    expect(dark.colors.bg).not.toBe(light.colors.bg);
    expect(dark.colors.ink.text).not.toBe(light.colors.ink.text);
    expect(dark.colors.ink.heading).not.toBe(light.colors.ink.heading);
    // the ink is pre-blended onto the editor background, so it is opaque and cheap
    for (const c of [dark.colors.ink.text, dark.colors.ink.heading, light.colors.ink.text]) expect(c.startsWith("rgb(")).toBe(true);
    // the slider needs real alpha, because it fades over the picture
    expect(dark.sliderFillIdle).toBe("transparent");
    expect(dark.sliderFillHover.startsWith("rgba(")).toBe(true);
  });

  it("falls back to readable ink when a token is missing", () => {
    const el = document.createElement("div");
    const pal = minimapPalette(el);
    expect(pal.colors.bg).toBe("#ffffff");
    expect(pal.colors.ink.text.startsWith("rgb(")).toBe(true);
    expect(pal.sliderBorderIdle.startsWith("rgba(")).toBe(true);
  });

  it("reads the tokens off the element it is mounted in", () => {
    const el = document.createElement("div");
    giveTokens(el);
    expect(minimapPalette(el).colors).toEqual(paletteFromTokens(TOKENS).colors);
  });

  it("a malformed token falls back without breaking the rest", () => {
    // every property is set before the single call: jsdom's getComputedStyle is a
    // snapshot taken at that moment, so mutating between calls proves nothing
    const el = document.createElement("div");
    el.style.setProperty("--bg-editor", "not a colour");
    el.style.setProperty("--fg", "#2c2f33");
    el.style.setProperty("--syn-heading", "url(evil)");
    const p = minimapPalette(el);
    expect(p.colors.bg, "an unreadable bg must not produce transparent ink").toBe("#ffffff");
    expect(p.colors.ink.heading).toBe(
      paletteFromTokens({ ...TOKENS, bg: "#ffffff", heading: TOKENS.accent }).colors.ink.heading,
    );
  });

  it("the colour helper accepts the shorthands and rejects everything else", () => {
    expect(hexOrFallback("#abc")).toBe("#aabbcc");
    expect(hexOrFallback("  #1C1F24 ")).toBe("#1C1F24");
    for (const bad of ["", "  ", "white", "rgb(1,2,3)", "#ff", "#gggggg", "url(evil)"]) {
      expect(hexOrFallback(bad), "accepted: " + bad).toBe("#000000");
      expect(hexOrFallback(bad, "#123456")).toBe("#123456");
    }
  });
});

describe("FR-ed-08 metrics come from CodeMirror", () => {
  it("a soft-wrapped line takes the space it really renders", () => {
    const text = "one\ntwo\nthree";
    const state = EditorState.create({ doc: text });
    const view = {
      state,
      defaultLineHeight: 20,
      viewportLineBlocks: [
        { from: 0, to: 3, top: 0, height: 20, attributes: [] },
        { from: 4, to: 7, top: 20, height: 60, attributes: [] }, // wrapped: 3 rows
        { from: 8, to: 13, top: 80, height: 20, attributes: [] },
      ],
      scrollDOM: document.createElement("div"),
      dispatch: () => undefined,
    };
    const m = lineMetrics(view as unknown as EditorView);
    expect(m.heights).toEqual([20, 60, 20]);
    expect(m.tops).toEqual([0, 20, 80]);
  });

  it("lines outside the viewport fall back to the uniform height but re-anchor at every real block", () => {
    const text = Array.from({ length: 8 }, (_, i) => `l${i}`).join("\n");
    const state = EditorState.create({ doc: text });
    const view = {
      state,
      defaultLineHeight: 20,
      // only lines 5-6 are measured; the running total must not carry the guess forward
      viewportLineBlocks: [{ from: state.doc.line(5).from, to: state.doc.line(6).to, top: 120, height: 80, attributes: [] }],
      scrollDOM: document.createElement("div"),
      dispatch: () => undefined,
    };
    const m = lineMetrics(view as unknown as EditorView);
    expect(m.heights[4]).toBe(40);
    expect(m.heights[5]).toBe(40);
    expect(m.heights[0]).toBe(20);
    expect(m.tops[4]).toBe(120);
    expect(m.tops[6], "the guess after the last measured block must restart from its real end").toBe(200);
    expect(m.tops[7]).toBe(220);
  });
});
