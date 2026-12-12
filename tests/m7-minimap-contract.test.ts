import { describe, it, expect } from "vitest";
// Vite `?raw` (same convention as m7-palette-contract / m1-tabcap-contract): the test
// reads the shipped files with no Node-only APIs — this project's tsconfig deliberately
// has no @types/node. `?raw` on the component gives the source text, which is how a
// hard-coded figure inside the JSX becomes visible to a contract test.
import doc from "../docs/design/00-设计需求文档.md?raw";
import componentSrc from "../src/editor/Minimap.tsx?raw";
// the cap lives in the paint pass, so the file that must be seen consuming the figure is the
// model's, not the component's
import paintSrc from "../src/editor/minimapModel.ts?raw";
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
// ruling 60 (round two): the texture lattice is part of the §5.1 contract too, so the doc
// row states it and the module is compared against it — a lattice only in TS could drift
// away from the "词间缝隙" promise this row makes. `发丝线` is the hairline (rails, brackets,
// grid), not a glyph stroke: glyph ink fills its own cell, so the row says so in words and
// the ratio check below is `墨宽 = 列宽`.
const docCellCss = Number(row.match(/格距\s*(\d+)\s*CSS\s*像素/)![1]!);
const docHairlineCss = Number(row.match(/发丝线\s*(\d+)\s*CSS\s*像素/)![1]!);
const docMaxDpr = Number(row.match(/dpr\s*上限\s*(\d+)/)![1]!);
const docCols = Number(row.match(/列数恒\s*(\d+)\s*列/)![1]!);
const docHeadingAlpha = Number(row.match(/alpha\s*由\s*[\d.]+\s*降至\s*([\d.]+)/)![1]!);
// ruling 60 (round three): the vertical lattice is in the same row for the same reason the
// horizontal one is — a stripe height only in TS can silently drift back to "fill the band",
// and filling the band is what painted a bar per line box. The row states the rule as a ratio,
// because the absolute figure it replaced was itself rejected (间隔比例完全不对): the row says
// 墨高 = 覆盖带宽 × N%.
const docInkPct = Number(row.match(/墨高\s*=\s*覆盖带宽\s*×\s*(\d+)%/)![1]!);
// The floor is stated too: the compressed regime's picture is bit-for-bit the one the second
// round measured, and that only follows from a floor the doc pins down.
const docStripeFloor = Number(row.match(/下限\s*(\d+)\s*CSS\s*像素/)![1]!);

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
    expect(docCellCss).toBeGreaterThan(0);
    expect(docHairlineCss).toBeGreaterThan(0);
    // The row must not still state a *glyph stroke* figure — that wording is what licensed
    // the picket fence, and a stale row silently re-licences it. (Prose about strokes in
    // general is fine; a number attached to 笔画 is not.)
    expect(/笔画\s*\d/.test(row), "§5.1 行仍在承诺「笔画 N」这一被否决的晶格").toBe(false);
    expect(docMaxDpr).toBeGreaterThanOrEqual(1);
    expect(docCols).toBeGreaterThan(10);
    expect(docHeadingAlpha).toBeGreaterThan(0);
    expect(docHeadingAlpha).toBeLessThan(1);
    expect(docInkPct).toBeGreaterThan(0);
    expect(docInkPct).toBeLessThan(100);
    // A ratio low enough to be the rejected absolute cap in disguise (3 of 21 is 14%) cannot
    // pass: the row's number must be the measured ink:box figure, not a re-skinned height.
    expect(docInkPct).toBeGreaterThanOrEqual(40);
    expect(docStripeFloor).toBeGreaterThan(0);
    // The row must not still promise that ink *fills its band*, nor a *fixed* stripe height:
    // those two wordings licensed the vertical slabs and then the wrong rhythm, exactly as a
    // stale 「笔画 N」 re-licences the fence.
    expect(/填满(整)?(覆盖)?带/.test(row), "§5.1 行仍在承诺「墨填满覆盖带」这一被否决的纵向晶格").toBe(false);
    expect(/墨条高\s*\d/.test(row), "§5.1 行仍在承诺「墨条高 N」这一被否决的绝对高度").toBe(false);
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
    // ruling 60 (round two): the lattice is stated in CSS px and the ink of a cell **is** the
    // cell — step == ink. Strictly narrower put a hairline inside every word (the fence);
    // strictly wider made a space invisible (the slab). The doc says it; the module is held
    // to it.
    expect(geom.MINIMAP_CELL_CSS_PX).toBe(docCellCss);
    expect(geom.MINIMAP_MARK_CSS_PX).toBe(docHairlineCss);
    expect(geom.MINIMAP_MAX_DPR).toBe(docMaxDpr);
    expect(geom.MINIMAP_MARK_CSS_PX).toBe(geom.MINIMAP_CELL_CSS_PX);
    expect(geom.MINIMAP_INK_ALPHA.heading).toBe(docHeadingAlpha);
    // The stripe is the vertical counterpart of the cell: the doc fixes it as a *ratio* of the
    // band, because the absolute figure this replaced was rejected too (间隔比例完全不对) — and
    // the ratio is what makes the picture independent of the scale, as the CSS-px step makes it
    // independent of the monitor.
    expect(geom.MINIMAP_INK_BAND_FRACTION * 100).toBeCloseTo(docInkPct, 6);
    expect(geom.MINIMAP_INK_STRIPE_MIN_CSS_PX).toBe(docStripeFloor);
    // the floor is one lattice cell: it may equal the hairline width (both are a single cell)
    // but never drop below it, or a compressed band would paint a sub-cell sliver
    expect(geom.MINIMAP_INK_STRIPE_MIN_CSS_PX).toBeGreaterThanOrEqual(geom.MINIMAP_MARK_CSS_PX);
    // the rule itself: below the floor the band is the ceiling, above it the fraction rules.
    // A 2 CSS px band is above the floor (1/0.6 ≈ 1.67), so the fraction governs it…
    expect(geom.stripeCssPx(2)).toBeCloseTo(2 * docInkPct / 100, 6);
    // …and a band between the floor and 1/0.6 cells is capped at the floor
    expect(geom.stripeCssPx(1.5)).toBe(docStripeFloor);
    // a band thinner than the floor is the ceiling: it paints its whole height
    expect(geom.stripeCssPx(0.5)).toBe(0.5);
    expect(geom.stripeCssPx(21)).toBeCloseTo(21 * docInkPct / 100, 6);
    // the doc's column count is what the pure layer assumes when un told
    expect(geom.MINIMAP_COLS).toBe(docCols);
    expect(geom.defaultInkMetrics().cols).toBe(docCols);
    // the lattice must tile the usable width at every scaling the component can ask for, and
    // the *geometry* stay the same: a picture whose column count depends on the monitor is
    // the defect ruling 60 also rules out. What is checked per column is the **edge** the
    // paint pass fills: tiling with no hole (a word must be one blob) and one whole device
    // pixel kept (a space must stay visible) — `markW` is a hairline and has no say in it.
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      const m = geom.inkMetricsFor(docWidth, 400, dpr);
      expect(m.dpr).toBeLessThanOrEqual(docMaxDpr);
      expect(Number.isInteger(m.markW)).toBe(true);
      expect(m.padX * 2 + m.cols * m.cellW).toBeLessThanOrEqual(m.canvasW);
      expect(m.cols).toBe(docCols);
      for (let c = 0; c < m.cols; c++) {
        const w = geom.cellEdge(m, c + 1) - geom.cellEdge(m, c);
        expect(w, `dpr ${dpr}: column ${c} has no daylight of its own`).toBeGreaterThanOrEqual(1);
      }
      expect(geom.cellEdge(m, m.cols)).toBeLessThanOrEqual(m.canvasW - m.padX);
    }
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
      "MINIMAP_MAX_DPR",
      "MINIMAP_INK_ALPHA",
      "inkMetricsFor",
    ]) {
      expect(componentSrc, `Minimap.tsx must use ${name}`).toContain(name);
    }
    // no second copy of the §5.1 figures hidden in the component. A bare substring scan
    // would be wrong here: the palette algebra legitimately uses alpha values that are
    // not §5.1 numbers (the quote ink's 0.45 is not the slider's), so the ban is on the
    // *shapes* that would mean a restated figure.
    for (const lit of ['width: "90px"', "rgba(127", "120ms", "35%", "opacity: 0", "setTransform"]) {
      expect(componentSrc.includes(lit), `component restates a §5.1 number: ${lit}`).toBe(false);
    }
    // every ink alpha goes through the frozen table — a hand-tuned 0.8 in the JSX would
    // reinstate the slab look the §5.1 row now forbids
    expect(componentSrc).toMatch(/mix\(bg, syntax, MINIMAP_INK_ALPHA\.heading\)/);
    // the canvas is sized *and* painted from one metrics object, so the lattice the model
    // was built with cannot disagree with the canvas the ink lands in (ruling 60)
    expect(componentSrc).toMatch(/const ink = inkMetricsFor\(pw, ph, dpr\);/);
    expect(componentSrc).toMatch(/metrics: ink,/);
    expect(componentSrc).toMatch(/paintMinimapInk\(ctx, model, pal\.colors, ink\)/);
    // every hover/fill colour comes from the palette object, never from a literal
    expect(componentSrc).toMatch(/const fill = shown \? palette\.sliderFillHover : palette\.sliderFillIdle;/);
    expect(componentSrc).toMatch(/const border = shown \? palette\.sliderBorderHover : palette\.sliderBorderIdle;/);
    // the transition/`hover` rule lives in app.css, fed by the published custom
    // properties — one source, two consumers
    expect(componentSrc).toContain("--mm-hover-ms");
  });

  it("the paint pass derives glyph ink from the frozen ratio, and only glyph ink", () => {
    // The three earlier rounds each ruled one figure along x and never asked how tall a stripe
    // is, so a full-height band passed every gate they set. This is the same governance applied
    // to y — and applied to the *rule*, not to a height, because the height it used to pin
    // (3 CSS px) was itself rejected: a number the module owns is checkable, a height hand-copied
    // into a branch is not. Whether the ratio is the *right* one is a perceptual question and
    // lives in the probe; what can be read off the source is that there is exactly one rule and
    // that the extent marks are not run through it.
    expect(paintSrc).toContain("stripeCssPx");
    expect(paintSrc).toMatch(/const sh = dev\(stripeCssPx\(row\.h\)\);/);
    expect(paintSrc).toMatch(/const sy = y \+ Math\.floor\(\(h - sh\) \/ 2\);/);
    // one derivation, applied once — a second hand-copied height in a branch is a number no
    // doc row can pin. Counted as the *derivation site*, not the name, because the docblock
    // above the pass explains the rule in the same words.
    const useSites = paintSrc.match(/dev\(stripeCssPx\(row\.h\)\)/g) ?? [];
    expect(useSites.length, "the stripe rule is restated instead of derived").toBe(1);
    // …and the absolute figure must not come back, nor may the floor be reached for directly
    expect(paintSrc, "the rejected absolute stripe is back").not.toMatch(/MINIMAP_INK_STRIPE_CSS_PX/);
    expect(paintSrc, "the floor bypasses the band ceiling").not.toContain(
      "MINIMAP_INK_STRIPE_MIN_CSS_PX",
    );
    // The four constructs whose marks say *how far a block runs* keep the band. Their m7-minimap
    // counterparts assert the geometry per construct; this names them so a rewrite that drops
    // one is visible here too.
    for (const extent of ["gutter rail", "margin bar", "brackets", "grid hairlines"]) {
      expect(paintSrc, `extent mark ${extent} lost its band`).toContain(extent);
    }
  });
});
