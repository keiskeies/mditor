import { describe, it, expect } from "vitest";
// Vite `?raw` (same convention as m7-palette-contract / m1-tabcap-contract): the test
// reads the shipped files with no Node-only APIs — this project's tsconfig deliberately
// has no @types/node. `?raw` on the component gives the source text, which is how a
// hard-coded figure inside the JSX becomes visible to a contract test.
import doc from "../docs/design/00-设计需求文档.md?raw";
import componentSrc from "../src/editor/Minimap.tsx?raw";
import * as geom from "../src/editor/minimapGeometry";

/**
 * §5.1's minimap row is a contract and the design doc is the source of truth:
 * 「minimap | 宽 90px，滑块 hover 显现」 — extended in B59 with the derived numbers that
 * make "hover 显现" checkable at all.
 *
 * Ruling 19 applies unchanged: the numbers live in `editor/minimapGeometry.ts` and the
 * component applies them as inline styles / custom properties, because a stylesheet
 * constant can drift out of sync with the geometry the model was built with — that drift
 * is how a documented figure silently stops being what the user sees (B58). So: the doc
 * row parses, the module agrees with it number for number, and the component provably
 * consumes the module instead of restating figures.
 */

const row = doc.split(/\r\n|\n/).find((l: string) => /^\|\s*minimap\s*\|/.test(l));
if (!row) throw new Error("design doc has no minimap geometry row");

const docWidth = Number(row.match(/宽\s*(\d+)px/)![1]!);
const docRowH = Number(row.match(/行最小高\s*([\d.]+)px/)![1]!);
const docMaxRows = Number(row.match(/最多\s*(\d+)\s*桶/)![1]!);
const docSliderMin = Number(row.match(/滑块最小高\s*([\d.]+)px/)![1]!);
const docHoverFrom = Number(row.match(/填充\*\*\s*alpha\s*([\d.]+)\s*→/)![1]!);
const docHoverTo = Number(row.match(/alpha\s*[\d.]+\s*→\s*([\d.]+)/)![1]!);
const docHoverMs = Number(row.match(/过渡\s*(\d+)ms/)![1]!);
const docBorderIdle = Number(row.match(/边框常驻\s*(\d+)%/)![1]!);

/** the FR-ed-08 row's own claims, so the two rows cannot disagree with each other */
const frRow = doc.split(/\r\n|\n/).find((l: string) => /^\|\s*FR-ed-08\s*\|/.test(l));
if (!frRow) throw new Error("design doc has no FR-ed-08 row");

describe("FR-ed-08 minimap geometry (§5.1 minimap row)", () => {
  it("the doc row still parses, so this test cannot decay into a no-op", () => {
    expect(docWidth).toBeGreaterThan(40);
    expect(docRowH).toBeGreaterThan(0);
    expect(docMaxRows).toBeGreaterThan(1);
    expect(docSliderMin).toBeGreaterThan(0);
    expect(docHoverFrom).toBeLessThan(docHoverTo);
    expect(docHoverTo).toBeLessThanOrEqual(1);
    expect(docHoverMs).toBeGreaterThan(0);
    expect(docBorderIdle).toBeGreaterThan(0);
    expect(docBorderIdle).toBeLessThan(100);
  });

  it("minimapGeometry.ts agrees with the doc, number for number", () => {
    expect(geom.MINIMAP_WIDTH_PX).toBe(docWidth);
    expect(geom.MINIMAP_MIN_ROW_H).toBe(docRowH);
    expect(geom.MINIMAP_MAX_ROWS).toBe(docMaxRows);
    expect(geom.MINIMAP_SLIDER_MIN_H).toBe(docSliderMin);
    expect(geom.MINIMAP_SLIDER_OPACITY_IDLE).toBe(docHoverFrom);
    expect(geom.MINIMAP_SLIDER_OPACITY_HOVER).toBe(docHoverTo);
    expect(geom.MINIMAP_HOVER_TRANSITION_MS).toBe(docHoverMs);
    expect(geom.MINIMAP_SLIDER_BORDER_OPACITY_IDLE * 100).toBeCloseTo(docBorderIdle, 6);
    // the custom property app.css reads must be the same number, not a second copy
    expect(geom.MINIMAP_SLIDER_BORDER_IDLE_PCT).toBe(`${docBorderIdle}%`);
  });

  it("the style constants carry the doc width, and the cell grid fits the column", () => {
    expect(geom.MINIMAP_STYLE.width).toBe(`${docWidth}px`);
    expect(geom.MINIMAP_STYLE.minWidth).toBe(`${docWidth}px`);
    // the cell grid must tile the usable width: pad + COLS*mark + pad, never wider
    expect(geom.MINIMAP_PAD_X * 2 + geom.MINIMAP_COLS * geom.MINIMAP_MARK_W).toBeLessThanOrEqual(docWidth);
    expect(geom.cellW()).toBeGreaterThan(0);
    expect(geom.cellW()).toBeLessThanOrEqual(geom.MINIMAP_MARK_W);
    // the row bound derived from the panel height can never exceed the doc's cap, and
    // below the cap it is exactly the panel height over the doc's row minimum
    expect(geom.minRowsFor(2000)).toBe(docMaxRows);
    expect(geom.minRowsFor(100)).toBe(Math.floor(100 / docRowH));
    expect(geom.minRowsFor(1)).toBe(1);
    // no panel height at all ⇒ no rows: the component must not invent a picture in a
    // zero-height column
    expect(geom.minRowsFor(0)).toBe(0);
  });

  it("the FR row and the §5.1 row make the same claims", () => {
    // both rows state 90px; if one is edited the contract breaks rather than silently
    // leaving two different figures in the same document
    const frWidth = Number(frRow.match(/宽\s*(\d+)px/)![1]!);
    expect(frWidth).toBe(docWidth);
    expect(frRow).toContain("已实装（v1.0.15，B59）");
    expect(frRow).toContain("minimapGeometry.ts");
  });

  it("the component consumes the geometry module rather than restating numbers", () => {
    for (const name of [
      "MINIMAP_WIDTH_PX",
      "MINIMAP_HOVER_TRANSITION_MS",
      "MINIMAP_SLIDER_OPACITY_HOVER",
      "MINIMAP_SLIDER_OPACITY_IDLE",
      "MINIMAP_SLIDER_BORDER_OPACITY_IDLE",
      "MINIMAP_SLIDER_BORDER_IDLE_PCT",
    ]) {
      expect(componentSrc, `Minimap.tsx must use ${name}`).toContain(name);
    }
    // no second copy of the §5.1 figures hidden in the component. A bare substring scan
    // would be wrong here: the palette algebra legitimately uses alpha values that are
    // not §5.1 numbers (the quote ink's 0.45 is not the slider's), so the ban is on the
    // *shapes* that would mean a restated figure.
    for (const lit of ['width: "90px"', "rgba(127", "120ms", "35%", "opacity: 0"]) {
      expect(componentSrc.includes(lit), `component restates a §5.1 number: ${lit}`).toBe(false);
    }
    // every hover/fill colour comes from the palette object, never from a literal
    expect(componentSrc).toMatch(/const fill = shown \? palette\.sliderFillHover : palette\.sliderFillIdle;/);
    expect(componentSrc).toMatch(/const border = shown \? palette\.sliderBorderHover : palette\.sliderBorderIdle;/);
    // the transition/`hover` rule lives in app.css, fed by the published custom
    // properties — one source, two consumers
    expect(componentSrc).toContain("--mm-hover-ms");
  });
});
