/**
 * FR-ed-08 (B59) — unit tests for the minimap's *pure* layer.
 *
 * These are deliberately the first tests written for the feature: the whole point
 * of `minimapModel.ts` / `minimapGeometry.ts` is that the interesting behaviour
 * (scaling, bucketing, the click/drag mapping, the paint order) is total functions
 * over plain numbers, so it can be pinned here rather than re-derived from a
 * mounted component whose canvas context jsdom does not even implement.
 */
import { describe, expect, it } from "vitest";
import pixelcheckRaw from "../pixelcheck-v1028.md?raw";
import type { BlockType } from "../src/preview/blocks.js";
import {
  MINIMAP_CELL_CSS_PX,
  MINIMAP_COLS,
  MINIMAP_INK_BAND_FRACTION,
  MINIMAP_INK_STRIPE_MIN_CSS_PX,
  MINIMAP_MARK_CSS_PX,
  MINIMAP_MAX_DPR,
  MINIMAP_MAX_ROWS,
  MINIMAP_MIN_ROW_H,
  MINIMAP_PAD_X,
  MINIMAP_ROW_FLOOR,
  MINIMAP_SLIDER_MIN_H,
  MINIMAP_SLIDER_OPACITY_HOVER,
  MINIMAP_SLIDER_OPACITY_IDLE,
  MINIMAP_STYLE,
  MINIMAP_WIDTH_PX,
  cellEdge,
  inkMetricsFor,
  stripeCssPx,
  type MinimapInkMetrics,
} from "../src/editor/minimapGeometry.js";
import {
  buildMinimapModel,
  classifyLine,
  glyphMask,
  indentCells,
  inkCells,
  KIND_PRIORITY,
  lineAtPanelY,
  lineAtScrollY,
  paintMinimapInk,
  scrollYAtPanelY,
  scrollTopFromSliderDrag,
  sliderRect,
  type Ctx2D,
  type MinimapModel,
} from "../src/editor/minimapModel.js";

describe("FR-ed-08 minimap geometry (single source of truth)", () => {
  it("freezes the §5.1 column width and derives the cell lattice from it", () => {
    expect(MINIMAP_WIDTH_PX).toBe(90);
    expect(MINIMAP_PAD_X).toBe(4);
    // ruling 60 (round two): the lattice is a CSS-px decision — one column is one CSS pixel
    // and a glyph's ink **fills its own column**, because 82 columns is the only lattice in a
    // 90px column that can hold a prose line (~76 characters) at all.
    expect(MINIMAP_CELL_CSS_PX).toBe(1);
    expect(MINIMAP_COLS).toBe(82);
    // `MINIMAP_MARK_CSS_PX` is no longer a glyph stroke — it is a **hairline** (gutter rail,
    // brackets, table grid). It happens to equal the cell, which is the point: the one
    // rejected-lattice check is now "the ink of a cell is exactly the cell".
    expect(MINIMAP_MARK_CSS_PX).toBe(1);
    expect(MINIMAP_MAX_DPR).toBe(2);
    // The two lattices behind that line, both measured off the live page. Round one painted a
    // 1.8367 CSS-px step 2 px wide (step < ink) so a space was invisible and a Chinese run was
    // a slab. Round two made the step twice the stroke (step > ink), which guarantees
    // background between *any* two columns — hence a hairline inside every word, a picket
    // fence whose 0.43 strokes/CSS-px was the same on a 76-char and a 10-char line. Only
    // step == ink fills a word and leaves daylight where the document has whitespace.
    expect(MINIMAP_MARK_CSS_PX).toBe(MINIMAP_CELL_CSS_PX);
  });

  it("keeps the same picture geometry at every devicePixelRatio", () => {
    // 1×: 82 device px of ink at a 1-device-px step
    const m1 = inkMetricsFor(MINIMAP_WIDTH_PX, 300, 1);
    expect(m1.canvasW).toBe(90);
    expect(m1.padX).toBe(MINIMAP_PAD_X);
    expect(m1.cellW).toBe(MINIMAP_CELL_CSS_PX);
    expect(m1.markW).toBe(MINIMAP_MARK_CSS_PX);
    expect(m1.cols).toBe(MINIMAP_COLS);
    // 2×: the backing store doubles, the step doubles, the hairline doubles — so the column
    // count is unchanged. A paragraph fills the same columns on a HiDPI display; a lattice
    // pinned in device pixels would have made this 82 columns and halved every paragraph.
    const m2 = inkMetricsFor(MINIMAP_WIDTH_PX, 300, 2);
    expect(m2.canvasW).toBe(180);
    expect(m2.padX).toBe(MINIMAP_PAD_X * 2);
    expect(m2.cellW).toBe(MINIMAP_CELL_CSS_PX * 2);
    expect(m2.markW).toBe(MINIMAP_MARK_CSS_PX * 2);
    expect(m2.cols).toBe(m1.cols);
    // clamped, and never below 1 — a 0.5× report would halve the lattice for nothing
    expect(inkMetricsFor(MINIMAP_WIDTH_PX, 300, 7).dpr).toBe(MINIMAP_MAX_DPR);
    expect(inkMetricsFor(MINIMAP_WIDTH_PX, 300, 0.5).dpr).toBe(1);
    // The lattice is a CSS-px decision, so what must hold at every scaling is about the
    // **edges** the paint pass fills, not about a stroke width: consecutive cells tile with
    // no hole (otherwise a word is a comb) and each cell keeps a whole device pixel
    // (otherwise a space is invisible). Both fail at 125 % for a `floor(step/2)` stroke.
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const m = inkMetricsFor(MINIMAP_WIDTH_PX, 400, dpr);
      expect(m.cols).toBe(MINIMAP_COLS);
      expect(m.padX * 2 + m.cols * m.cellW).toBeLessThanOrEqual(m.canvasW);
      expect(Number.isInteger(m.markW)).toBe(true);
      for (let c = 0; c < m.cols; c++) {
        const w = cellEdge(m, c + 1) - cellEdge(m, c);
        expect(w, `dpr ${dpr}: column ${c} rounds away to nothing`).toBeGreaterThanOrEqual(1);
        // a cell may not gain more than one pixel over the step from edge rounding, or the
        // lattice drifts right and the last columns fall outside the padding
        expect(w).toBeLessThanOrEqual(Math.ceil(m.cellW));
      }
      expect(cellEdge(m, m.cols)).toBeLessThanOrEqual(m.canvasW - m.padX);
    }
    // and the edges are monotone under scaling: 2× is the same picture, crisper
    for (const c of [0, 1, 7, 40, 81]) {
      expect(cellEdge(m2, c)).toBe(cellEdge(m1, c) * 2);
    }
  });

  it("keeps the slider visible on hover and hidden at rest (滑块 hover 显现)", () => {
    expect(MINIMAP_SLIDER_OPACITY_IDLE).toBe(0);
    expect(MINIMAP_SLIDER_OPACITY_HOVER).toBeGreaterThan(0);
    expect(MINIMAP_SLIDER_OPACITY_HOVER).toBeLessThan(1);
  });

  it("exports the column style derived from the frozen width", () => {
    expect(MINIMAP_STYLE.width).toBe("90px");
    // flex siblings must never squeeze the column
    expect(MINIMAP_STYLE.minWidth).toBe("90px");
  });

  it("derives the stripe from the band: a fraction, a one-cell floor, and the band as ceiling", () => {
    // 21 CSS px is the shipped editor's prose line box, so this is the case the user looks at
    expect(stripeCssPx(21)).toBeCloseTo(21 * MINIMAP_INK_BAND_FRACTION, 6);
    // a heading's box is taller, and its stripe is too — the document's own emphasis
    expect(stripeCssPx(45.4)).toBeGreaterThan(stripeCssPx(21));
    // the floor is one lattice cell: a band thinner than 1/0.6 cells would otherwise be a
    // sub-cell hairline, so the stripe holds at a cell there…
    expect(stripeCssPx(1.5)).toBe(MINIMAP_INK_STRIPE_MIN_CSS_PX);
    // …but never past the band it pictures: a 0.5px bucket paints 0.5px, not a full cell
    expect(stripeCssPx(0.5)).toBe(0.5);
    expect(stripeCssPx(0)).toBe(0);
    // the floor only bites between 0 and 1/0.6 CSS px; above that the fraction rules
    expect(stripeCssPx(2)).toBeCloseTo(2 * MINIMAP_INK_BAND_FRACTION, 6);
    // monotone: a thicker band never buys a thinner stripe
    let prev = -1;
    for (let band = 0; band <= 60; band += 0.5) {
      const s = stripeCssPx(band);
      expect(s, `band ${band}`).toBeGreaterThanOrEqual(prev);
      expect(s).toBeLessThanOrEqual(band);
      prev = s;
    }
  });
});

describe("FR-ed-08 line classification", () => {
  it("reads markdown constructs straight off the source line", () => {
    expect(classifyLine("# Title")).toEqual({ kind: "heading", level: 1 });
    expect(classifyLine("   ### Title")).toEqual({ kind: "heading", level: 3 });
    // four hashes are not a heading in markdown, and six is the cap
    expect(classifyLine("####### no").kind).not.toBe("heading");
    expect(classifyLine("###### six").level).toBe(6);
    expect(classifyLine("- item")).toEqual({ kind: "list", level: 0 });
    expect(classifyLine("  1. item")).toEqual({ kind: "list", level: 0 });
    expect(classifyLine("> quoted")).toEqual({ kind: "quote", level: 0 });
    expect(classifyLine("```js")).toEqual({ kind: "code", level: 0 });
    expect(classifyLine("~~~")).toEqual({ kind: "code", level: 0 });
    expect(classifyLine("$$")).toEqual({ kind: "math", level: 0 });
    expect(classifyLine("| a | b |")).toEqual({ kind: "table", level: 0 });
    expect(classifyLine("<details>")).toEqual({ kind: "html", level: 0 });
    expect(classifyLine("---")).toEqual({ kind: "rule", level: 0 });
    expect(classifyLine("* * *")).toEqual({ kind: "rule", level: 0 });
    expect(classifyLine("plain prose")).toEqual({ kind: "text", level: 0 });
    expect(classifyLine("   \t ")).toEqual({ kind: "blank", level: 0 });
  });

  it("prefers the block stream over a per-line guess, so fence bodies read as code", () => {
    // `const x = 1` inside a fence has no marker of its own
    expect(classifyLine("const x = 1", { blockKind: "code" }).kind).toBe("code");
    expect(classifyLine("- not a list", { blockKind: "paragraph" }).kind).toBe("text");
    // a heading keeps the level the *outline* gave it, which is how setext works
    expect(classifyLine("Title", { blockKind: "heading", level: 2 })).toEqual({ kind: "heading", level: 2 });
  });

  it("orders kinds so a bucket row paints its most distinctive construct", () => {
    expect(KIND_PRIORITY.heading).toBeGreaterThan(KIND_PRIORITY.text);
    expect(KIND_PRIORITY.code).toBeGreaterThan(KIND_PRIORITY.text);
    expect(KIND_PRIORITY.blank).toBe(0);
  });

  it("measures indentation and ink width in cells, CJK as two", () => {
    expect(indentCells("    x")).toBe(4);
    expect(indentCells("\tx")).toBe(4);
    expect(indentCells("x")).toBe(0);
    expect(inkCells("abcd")).toBe(4);
    expect(inkCells("中文")).toBe(4);
    expect(inkCells("a中")).toBe(3);
    // and never beyond the printable width
    expect(inkCells("x".repeat(500))).toBe(MINIMAP_COLS);
    expect(indentCells(" ".repeat(500))).toBeLessThan(MINIMAP_COLS);
  });
});

/** a small markdown document with every construct the ink distinguishes */
const DOC = "# H1\npara one\n\n- a\n- b\n\n```\ncode\n```\n";

/** The 1× lattice of a §5.1-wide column — what the pure layer assumes un told. */
const ink = (panelH = 300, dpr = 1): MinimapInkMetrics => inkMetricsFor(MINIMAP_WIDTH_PX, panelH, dpr);

/** jsdom gives <canvas>.getContext() back as null, so the paint contract is asserted
 *  against a recorder instead of a real 2d context. Layout tests use it too: the
 *  rounding rule ("heights stay unrounded in the model, the paint pass rounds") is only
 *  observable at the paint boundary. */
function recorder(): { ctx: Ctx2D; fills: { style: string; x: number; y: number; w: number; h: number }[] } {
  const fills: { style: string; x: number; y: number; w: number; h: number }[] = [];
  let style = "";
  return {
    ctx: {
      get fillStyle() {
        return style;
      },
      set fillStyle(v: string) {
        style = v;
      },
      fillRect(x, y, w, h) {
        fills.push({ style, x, y, w, h });
      },
    },
    fills,
  };
}

const colors = {
  bg: "#bg",
  ink: {
    blank: "transparent",
    heading: "#h",
    list: "#l",
    code: "#c",
    quote: "#q",
    rule: "#r",
    table: "#t",
    math: "#m",
    html: "#x",
    text: "#p",
  },
} as const;

describe("FR-ed-08 layout: the minimap is a scaled picture of the scroll content", () => {
  it("scales editor scroll space into the column exactly", () => {
    const m = buildMinimapModel(DOC, { panelH: 400, lineHeightPx: 20 });
    // 10 lines x 20px = 200px of content, in a 400px column
    expect(m.lineCount).toBe(10);
    expect(m.contentH).toBe(200);
    expect(m.scale).toBeCloseTo(2, 6);
    expect(m.lines[0]).toMatchObject({ line: 1, top: 0, h: 20, kind: "heading", level: 1 });
    expect(m.lines[9]).toMatchObject({ line: 10, top: 180 });
  });

  it("keeps every ink row inside the column and >= MINIMAP_MIN_ROW_H tall", () => {
    const m = buildMinimapModel(DOC, { panelH: 400, lineHeightPx: 20 });
    expect(m.rows.length).toBeGreaterThan(0);
    for (const r of m.rows) {
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.h).toBeGreaterThanOrEqual(MINIMAP_MIN_ROW_H);
      expect(r.y + r.h).toBeLessThanOrEqual(m.panelH + 0.5);
      // columns, not pixels: the paint pass decides where they land (ruling 60)
      expect(r.col0).toBeGreaterThanOrEqual(0);
      expect(r.col0 + r.colW).toBeLessThanOrEqual(m.cols);
      expect(r.colW).toBeGreaterThanOrEqual(1);
    }
  });

  it("skips blank lines instead of painting them, but still counts their space", () => {
    const m = buildMinimapModel("a\n\nb", { panelH: 300, lineHeightPx: 20 });
    expect(m.blankSkipped).toBe(1);
    expect(m.rows.length).toBe(2);
    // the two text rows sit where a 3-line document puts them, not adjacent
    expect(m.rows[0]!.y).toBeCloseTo(0, 6);
    expect(m.rows[1]!.y).toBeCloseTo(2 * 20 * m.scale, 6);
  });

  it("buckets instead of truncating: a huge document stays bounded and complete", () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    const m = buildMinimapModel(big, { panelH: 600, lineHeightPx: 20 });
    // 100 000px of content in a 600px column: rows would be 0.2px each
    expect(m.merge).toBeGreaterThan(1);
    expect(m.rows.length).toBeLessThanOrEqual(MINIMAP_MAX_ROWS);
    expect(m.rows.length).toBeLessThanOrEqual(Math.floor(600 / MINIMAP_MIN_ROW_H));
    // ...and nothing was dropped: the buckets still cover every line
    expect(m.rows[0]!.from).toBe(0);
    expect(m.rows[m.rows.length - 1]!.to).toBe(m.lineCount - 1);
    let covered = 0;
    for (const r of m.rows) covered += r.to - r.from + 1;
    expect(covered).toBe(m.lineCount);
    // the picture never leaves the column...
    for (const r of m.rows) {
      expect(r.h).toBeGreaterThan(0);
      expect(r.y + r.h).toBeLessThanOrEqual(m.panelH + 1e-9);
    }
    // ...every *full* bucket honours the legibility floor, and only the partial tail
    // bucket may be thinner than that: 5000/17 leaves 2 lines with 0.24px of column
    // left, and inventing height there would misrepresent where the document ends
    for (const r of m.rows.slice(0, -1)) expect(r.h).toBeGreaterThanOrEqual(MINIMAP_MIN_ROW_H);
    // 5000 = 294*17 + 2
    const tail = m.rows[m.rows.length - 1]!;
    expect(tail.to - tail.from + 1).toBe(2);
  });

  it("floors a thin row so nothing in the document is invisible", () => {
    // a 1px line in a document dominated by 100px wrapped lines: its proportional row
    // would be 0.2px and would round away to nothing on screen
    const m = buildMinimapModel("a\nb\nc\nd", { panelH: 40, heights: [100, 1, 100, 1] });
    expect(m.merge).toBe(1); // one row per line: the average row is already tall enough
    const thin = m.rows.find((r) => r.from === 1)!;
    expect(thin.h).toBe(MINIMAP_ROW_FLOOR);
    // and the floor never pushes ink past the column
    for (const r of m.rows) expect(r.y + r.h).toBeLessThanOrEqual(m.panelH + 1e-9);
    // the paint pass keeps the same guarantee with real rounding
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, m, colors, ink(m.panelH));
    for (const f of fills.slice(1)) expect(f.h).toBeGreaterThanOrEqual(1);
  });

  it("never lets ink leave the column, even with wildly uneven metrics", () => {
    // every other line is soft-wrapped into 120px; the scale is then dominated by the
    // tall lines and the 1px lines would round away
    const heights = Array.from({ length: 200 }, (_, i) => (i % 2 ? 120 : 1));
    const m = buildMinimapModel(Array.from({ length: 200 }, (_, i) => `l${i}`).join("\n"), {
      panelH: 300,
      heights,
    });
    expect(m.contentH).toBe(12100);
    for (const r of m.rows) {
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h).toBeLessThanOrEqual(m.panelH + 1e-9);
      expect(r.h).toBeGreaterThan(0);
    }
  });

  it("keeps row heights unrounded in the model, rounding only at paint time", () => {
    // varying heights: the scaled buckets are then fractional by construction
    const heights = Array.from({ length: 300 }, (_, i) => 20 + (i % 7) * 13);
    const m = buildMinimapModel(Array.from({ length: 300 }, (_, i) => `l${i}`).join("\n"), {
      panelH: 300,
      heights,
    });
    expect(m.rows.some((r) => !Number.isInteger(r.h)), "heights must stay unrounded").toBe(true);
    for (const r of m.rows) expect(r.y + r.h).toBeLessThanOrEqual(m.panelH + 1e-9);
  });

  it("ends the ink where the document ends, never past the column", () => {
    const m = buildMinimapModel(DOC, { panelH: 400, lineHeightPx: 20 });
    const last = m.rows[m.rows.length - 1]!;
    // the doc ends with a blank line, so the last *painted* row is the fence; the
    // important invariant is that it never overshoots and the layout consumed the
    // whole content height
    expect(last.y + last.h).toBeLessThanOrEqual(m.panelH + 0.5);
    const lastLine = m.lines[m.lines.length - 1]!;
    expect((lastLine.top + lastLine.h) * m.scale).toBeCloseTo(m.panelH, 6);
  });

  it("honours CodeMirror's own per-line metrics, including soft-wrap multiples", () => {
    // line 2 is wrapped into three visual rows: 60px instead of 20
    const heights = [20, 60, 20];
    const m = buildMinimapModel("one\ntwo\nthree", { panelH: 220, heights });
    expect(m.contentH).toBe(100);
    expect(m.lines[1]).toMatchObject({ top: 20, h: 60 });
    expect(m.lines[2]!.top).toBe(80);
    // the wrapped line owns 60% of the picture
    const row2 = m.rows.find((r) => r.from <= 1 && r.to >= 1)!;
    expect(row2.h / m.panelH).toBeGreaterThan(0.4);
  });

  it("accepts explicit tops when the editor's padding shifts the content", () => {
    const m = buildMinimapModel("a\nb", { panelH: 100, tops: [12, 32], heights: [20, 20], contentH: 60 });
    expect(m.lines[0]!.top).toBe(12);
    expect(m.lines[1]!.top).toBe(32);
    expect(m.contentH).toBe(60);
  });

  it("degrades to an empty model rather than dividing by zero", () => {
    for (const panelH of [0, -5]) {
      const m = buildMinimapModel("a\nb", { panelH, lineHeightPx: 20 });
      expect(m.rows).toEqual([]);
      expect(m.scale).toBe(0);
    }
    const zeroHeights = buildMinimapModel("a\nb", { panelH: 100, heights: [0, 0] });
    expect(zeroHeights.contentH).toBe(0);
    expect(zeroHeights.rows).toEqual([]);
    expect(() => buildMinimapModel("", { panelH: 100 })).not.toThrow();
  });

  it("caps the vertical scale at the horizontal compression (uniform aspect, round four)", () => {
    // A short document in a tall window: proportional stretch would be 520/100 = 5.2,
    // but the horizontal lattice already compresses a 7.7px advance into one 1 CSS px
    // column, so capping both axes at that factor is what keeps a word a *word* instead
    // of a tall bar. The cap is 1/7.7 ≈ 0.13, way below the proportional 5.2.
    const m = buildMinimapModel("aaaa bbbb\nbb cc dddd", {
      panelH: 520,
      lineHeightPx: 20,
      charWidthPx: 7.7,
    });
    expect(m.contentH).toBe(40);
    expect(m.scale).toBeCloseTo(1 / 7.7, 6);
    // the picture no longer fills the column: two 20px lines at scale 0.13 leave ~517px
    // of empty panel below the ink instead of stretching to the bottom
    const last = m.rows[m.rows.length - 1]!;
    expect(last.y + last.h).toBeLessThan(m.panelH / 10);
    // the base scale is untouched when the cap does not bind: a document tall enough
    // that proportional < uniform still fills the column
    const tall = buildMinimapModel(Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n"), {
      panelH: 520,
      lineHeightPx: 20,
      charWidthPx: 7.7,
    });
    expect(tall.scale).toBeCloseTo(520 / (2000 * 20), 6);
    expect(tall.rows[tall.rows.length - 1]!.y + tall.rows[tall.rows.length - 1]!.h).toBeCloseTo(
      tall.panelH,
      3,
    );
    // omitting the character width (or a font not resolved / NaN) leaves the plain
    // stretch alone — that is the documented fallback, not a silent second mode
    for (const w of [undefined, 0, NaN, -2]) {
      const fallback = buildMinimapModel("aaaa bbbb\nbb cc dddd", { panelH: 520, lineHeightPx: 20, charWidthPx: w });
      expect(fallback.scale).toBeCloseTo(520 / 40, 6);
    }
  });
});

describe("FR-ed-08 scroll <-> minimap mapping", () => {
  it("maps the slider proportionally to the real viewport", () => {
    // 600px viewport in a 3000px doc, in a 400px column
    const r = sliderRect(0, 600, 3000, 400);
    expect(r.y).toBeCloseTo(0, 6);
    expect(r.h).toBeCloseTo((600 / 3000) * 400, 6);
    // half-way down
    const mid = sliderRect(1200, 600, 3000, 400);
    expect(mid.y).toBeCloseTo(0.5 * (400 - r.h), 6);
    // bottom: the slider hugs the panel
    const end = sliderRect(2400, 600, 3000, 400);
    expect(end.y + end.h).toBeCloseTo(400, 6);
  });

  it("clamps the slider so a million-line document is still grabbable", () => {
    const r = sliderRect(0, 600, 1_000_000, 400);
    expect(r.h).toBe(MINIMAP_SLIDER_MIN_H);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.y + r.h).toBeLessThanOrEqual(400);
    // a viewport taller than the content fills the column
    const all = sliderRect(0, 600, 300, 400);
    expect(all.h).toBeCloseTo(400, 6);
    expect(all.y).toBeCloseTo(0, 6);
  });

  it("never lets the slider leave the column, whatever the inputs", () => {
    for (const [st, ch, ct] of [
      [-10, 600, 3000],
      [9e9, 600, 3000],
      [0, 0, 3000],
      [0, 600, 0],
      [500, 600, 550],
    ] as const) {
      const r = sliderRect(st, ch, ct, 400);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.h).toBeLessThanOrEqual(400);
      expect(r.y + r.h).toBeLessThanOrEqual(400 + 1e-6);
    }
  });

  it("inverts the layout: panel y -> scroll-space y -> the line rendered there", () => {
    const m = buildMinimapModel(DOC, { panelH: 400, lineHeightPx: 20 });
    expect(scrollYAtPanelY(m, 0)).toBeCloseTo(0, 6);
    expect(scrollYAtPanelY(m, 400)).toBeCloseTo(m.contentH, 6);
    // 20px editor row = 40 panel px at this scale
    expect(lineAtPanelY(m, 0)).toBe(1);
    expect(lineAtPanelY(m, 39)).toBe(1);
    expect(lineAtPanelY(m, 41)).toBe(2);
    expect(lineAtPanelY(m, 399)).toBe(10);
    // out-of-column clicks clamp instead of running off the document
    expect(lineAtPanelY(m, -100)).toBe(1);
    expect(lineAtPanelY(m, 5000)).toBe(10);
  });

  it("lands inside a wrapped line, which is where a line-count map would drift", () => {
    const m = buildMinimapModel("one\ntwo\nthree", { panelH: 220, heights: [20, 60, 20] });
    // line 2 occupies scroll y 20..80; the panel maps that to 44..176 of 220
    expect(lineAtPanelY(m, 44)).toBe(2);
    expect(lineAtPanelY(m, 100)).toBe(2);
    expect(lineAtPanelY(m, 175)).toBe(2);
    expect(lineAtPanelY(m, 180)).toBe(3);
    // binary search agrees with the linear scan for every pixel of the column
    for (let y = 0; y <= m.panelH; y += 3) {
      expect(lineAtPanelY(m, y)).toBe(lineAtScrollY(m, scrollYAtPanelY(m, y)));
    }
  });

  it("maps a slider drag to scrollTop without the slider jumping under the pointer", () => {
    const panelH = 400;
    const sliderH = 80;
    const maxScroll = 2400;
    // the slider's top follows the pointer minus where inside it the grab happened,
    // and scrollTop is proportional to that top over the free track (400-80 = 320)
    expect(scrollTopFromSliderDrag(30, 30, panelH, sliderH, maxScroll)).toBe(0);
    expect(scrollTopFromSliderDrag(190, 30, panelH, sliderH, maxScroll)).toBeCloseTo(maxScroll / 2, 6);
    expect(scrollTopFromSliderDrag(350, 30, panelH, sliderH, maxScroll)).toBeCloseTo(maxScroll, 6);
    // a grab in the middle of the slider therefore never teleports the viewport
    expect(scrollTopFromSliderDrag(70, 40, panelH, sliderH, maxScroll)).toBeCloseTo((30 / 320) * maxScroll, 6);
    // clamps, and a column with no room to slide cannot scroll
    expect(scrollTopFromSliderDrag(-50, 0, panelH, sliderH, maxScroll)).toBe(0);
    expect(scrollTopFromSliderDrag(900, 0, panelH, sliderH, maxScroll)).toBe(maxScroll);
    expect(scrollTopFromSliderDrag(200, 0, 80, 80, maxScroll)).toBe(0);
    expect(scrollTopFromSliderDrag(200, 0, panelH, sliderH, 0)).toBe(0);
  });
});

describe("FR-ed-08 glyph picture of prose (the minimap is a scaled *picture*, not blocks)", () => {
  it("lights exactly the columns a line's glyphs occupy, leaving whitespace as gaps", () => {
    const m = glyphMask("ab cd");
    expect(Array.from(m.slice(0, 5))).toEqual([1, 1, 0, 1, 1]); // the space stays empty
    expect(Array.from(m.slice(5))).toEqual(new Array(MINIMAP_COLS - 5).fill(0));
    // leading whitespace positions the picture exactly like the editor's indent
    expect(Array.from(glyphMask("  xy").slice(0, 4))).toEqual([0, 0, 1, 1]);
    expect(glyphMask("\tz")[4]).toBe(1); // a tab is four cells, like the editor
    // ruling 60 (round two): a wide glyph advances two columns and lights **both**, because
    // ink fills the advance. A mask that lit only one of the two rasterizes the same Chinese
    // line as a 2-column-period comb — pixel-for-pixel indistinguishable from letters split
    // inside a word, which is the defect this round removes.
    expect(Array.from(glyphMask("漢a").slice(0, 4))).toEqual([1, 1, 1, 0]);
    expect(glyphMask("漢漢")[3]).toBe(1); // the second glyph fills columns 2 and 3
    expect(glyphMask("漢 漢")[2]).toBe(0); // …and the space between them still opens a seam
    // and the mask can never overflow the column
    const wide = glyphMask("a".repeat(500));
    expect(wide.reduce((n, v) => n + v, 0)).toBe(MINIMAP_COLS);
    // 50 Latin characters advance 50 of the 82 columns — the resolution this round buys is
    // exactly the headroom that lets a prose line (~76 characters) stay inside the column
    expect(glyphMask("a".repeat(50)).reduce((n, v) => n + v, 0)).toBe(50);
  });

  it("reads a Chinese paragraph as a dense block, not a comb — and still not a saturated row", () => {
    // 20 CJK characters advance 40 of the 82 columns and fill all 40, so the row is one dense
    // block: honest, because Chinese carries no inter-word daylight. Sublime reads the same
    // way. What the row must **not** be is a comb (20 lit, 20 dark, uniform period) or a
    // saturated bar — the last case is what a long Chinese paragraph must still avoid.
    const dense = glyphMask("中".repeat(20));
    const lit = dense.reduce((n, v) => n + v, 0);
    expect(lit).toBe(40);
    expect(Array.from(dense.slice(0, 6))).toEqual([1, 1, 1, 1, 1, 1]);
    // 40 of 82 columns: the paragraph is dense but the row is not full, so the ragged right
    // edge — the only per-line signal a thumbnail has left for CJK — survives.
    expect(lit).toBeLessThan(MINIMAP_COLS);
    // negative control, spelled out: the round-two lattice (1 of every 2 columns) on the same
    // 20 glyphs reads as a uniform 2-period comb — the exact texture the live page showed and
    // the user rejected. Without this the assertion above could pass for the wrong reason.
    const comb = new Uint8Array(MINIMAP_COLS);
    for (let i = 0; i < 20; i++) comb[2 * i] = 1;
    const combLit = comb.reduce((n, v) => n + v, 0);
    expect(combLit).toBe(20);
    let periods = 0;
    for (let i = 2; i < 40; i++) if (comb[i] !== comb[i - 2]) periods++;
    expect(periods, "负控必须是严格 2 周期的梳齿").toBe(0);
    // and the shipped mask is not: it has no period at all inside the run
    let denseGaps = 0;
    for (let i = 0; i < 40; i++) if (dense[i] === 0) denseGaps++;
    expect(denseGaps).toBe(0);
  });

  it("buckets carry the *union* of their member lines' pictures", () => {
    // panelH 4 / contentH 80 -> merge 2: lines 1-2 bucket together, lines 3-4 together
    const m = buildMinimapModel("ab\n  cd\nef\n  gh", { panelH: 4, lineHeightPx: 20 });
    expect(m.merge).toBe(2);
    expect(m.rows.length).toBe(2);
    // neither member line lights all four columns on its own ...
    expect(glyphMask("ab").slice(0, 4).reduce((a, b) => a + b, 0)).toBe(2);
    expect(glyphMask("  cd").slice(0, 4).reduce((a, b) => a + b, 0)).toBe(2);
    // ... the bucket's picture is the OR, so a run of text reads denser than one line
    expect(m.rows[0]!.glyph!.slice(0, 4).reduce((a, b) => a + b, 0)).toBe(4);
    expect(Array.from(m.rows[1]!.glyph!.slice(0, 6))).toEqual([1, 1, 1, 1, 0, 0]);
  });

  it("paints prose as one blob per **word**, with a real seam at each space", () => {
    const model = buildMinimapModel("ab cd", { panelH: 300, lineHeightPx: 20 });
    const m = ink(model.panelH);
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, m);
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    // "ab cd" lights columns 0,1 and 3,4 → **two** rects, one per word. Coalescing the run is
    // the whole fix: per-column strokes are what made a word a picket fence.
    expect(marks.length).toBe(2);
    for (const f of marks) {
      expect(f.x).toBeGreaterThanOrEqual(m.padX);
      expect(f.x + f.w).toBeLessThanOrEqual(m.canvasW - m.padX);
    }
    // Each rect is exactly its word's advance, edge to edge: two columns at 1× is 2 device px.
    expect(marks[0]!.x).toBe(cellEdge(m, 0));
    expect(marks[0]!.w).toBe(cellEdge(m, 2) - cellEdge(m, 0));
    expect(marks[1]!.x).toBe(cellEdge(m, 3));
    expect(marks[1]!.w).toBe(cellEdge(m, 5) - cellEdge(m, 3));
    // The gap is the whole point, and it is provably daylight: the space cell keeps a whole
    // device pixel whatever the rounding. The rejected lattices made this unassertable — one
    // because the second stroke began before the first ended, the other because the seam
    // existed only by also cutting inside every word.
    for (let i = 1; i < marks.length; i++) {
      expect(marks[i]!.x - (marks[i - 1]!.x + marks[i - 1]!.w)).toBeGreaterThanOrEqual(1);
    }
  });

  it("keeps that seam and that geometry at every devicePixelRatio", () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const m = ink(300, dpr);
      const model = buildMinimapModel("ab cd ef", { panelH: 300, lineHeightPx: 20, metrics: m });
      const { ctx, fills } = recorder();
      paintMinimapInk(ctx, model, colors, m);
      const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
      // three words ⇒ three rects, at every scaling. If a fractional step let neighbouring
      // cells drift apart, this became 6 rects (the fence); if it let a space round away, the
      // gap assertion below caught it.
      expect(marks.length, `dpr ${dpr}`).toBe(3);
      for (const f of marks) {
        expect(Number.isInteger(f.w), `dpr ${dpr} width`).toBe(true); // a fractional rect blurs
        expect(Number.isInteger(f.x), `dpr ${dpr} column x`).toBe(true);
        expect(f.w, `dpr ${dpr} ink thinner than a pixel`).toBeGreaterThanOrEqual(1);
      }
      for (let i = 1; i < marks.length; i++) {
        expect(marks[i]!.x - (marks[i - 1]!.x + marks[i - 1]!.w), `dpr ${dpr} gap`).toBeGreaterThanOrEqual(1);
      }
      // the lattice is a CSS-px decision: the step scales with the display, so the picture
      // keeps the same 82 columns and a HiDPI screen buys crispness, not a different shape
      expect(m.cellW).toBeCloseTo(MINIMAP_CELL_CSS_PX * m.dpr, 10);
      expect(m.cols).toBe(MINIMAP_COLS);
      const w2 = ink(300, 2);
      const model2 = buildMinimapModel("ab cd ef", { panelH: 300, lineHeightPx: 20, metrics: w2 });
      const r2 = recorder();
      paintMinimapInk(r2.ctx, model2, colors, w2);
      const marks2 = r2.fills.slice(1).filter((f) => f.style === colors.ink.text);
      expect(marks2.length, "2× buys resolution, not a different picture").toBe(marks.length);
      for (let i = 0; i < marks.length; i++) {
        expect(marks2[i]!.w).toBeGreaterThanOrEqual(marks[i]!.w);
      }
    }
  });

  /**
   * The assertion class that would have caught the comb. `worstRun ≤ dpr+1` and
   * `narrowestGap ≥ x` are both satisfied by a uniform 2px-period fence, which is exactly how
   * the round-two gate went green on a look the user rejected in minutes. Ink must **vary with
   * the text**: a row of `iiii` and a row of a long word cannot cost the same ink.
   */
  it("makes ink density vary with the text — a uniform comb cannot pass", () => {
    const inkOf = (text: string, dpr = 1) => {
      const m = ink(300, dpr);
      const model = buildMinimapModel(text, { panelH: 300, lineHeightPx: 20, metrics: m });
      const r = recorder();
      paintMinimapInk(r.ctx, model, colors, m);
      return r.fills.slice(1).filter((f) => f.style === colors.ink.text);
    };
    const covered = (marks: { x: number; w: number }[]) =>
      marks.reduce((n, f) => n + f.w, 0);
    // Same column count used, same number of lines, very different text ⇒ very different ink.
    const shortLine = inkOf("a\nb\nc\nd\ne");
    const longLine = inkOf("extraordinarily\n\ndeliberately\n\nuncharacteristically");
    expect(covered(longLine)).toBeGreaterThan(covered(shortLine) * 3);
    // And the texture differs: many short runs vs few long ones. A lattice whose duty cycle is
    // fixed by construction gives both rows the same histogram, which is the comb.
    const runs = (marks: { w: number }[]) => marks.map((f) => f.w);
    expect(Math.max(...runs(longLine))).toBeGreaterThan(Math.max(...runs(shortLine)));
    // Words of different length read as different widths, in the same row.
    const mixed = inkOf("a ab abc abcd abcde");
    expect(runs(mixed)).toEqual(runs(mixed).slice().sort((a, b) => a - b));
    expect(new Set(runs(mixed)).size).toBe(mixed.length);
  });

  it("still paints one mark even when a text row carries no glyph picture", () => {
    // hand-built: the fallback only shows for rows the builder cannot annotate
    const model: MinimapModel = {
      lines: [],
      rows: [{ y: 0, h: 2, kind: "text", level: 0, col0: 0, colW: 1, from: 0, to: 0 }],
      panelH: 2,
      contentH: 2,
      scale: 1,
      merge: 1,
      lineCount: 1,
      blankSkipped: 0,
      cols: MINIMAP_COLS,
    };
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, ink(model.panelH));
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    // the fallback is a hairline: no glyph picture means there is nothing to coalesce, so the
    // row is a `markW` tick rather than an invented slab (ruling 60: markW is a hairline)
    expect(marks.length).toBe(1);
    expect(marks[0]!.w).toBe(MINIMAP_MARK_CSS_PX);
    expect(marks[0]!.h).toBeGreaterThanOrEqual(1);
  });

  // B67 / FUNCTIONAL.md §10.4 quoted the shipped exe's ink-run *lengths* off
  // shots/v1028-map3.txt, which pinned the old lattice (a 1.8367px step painted 2px
  // wide, so a k-column run was ⌈k·1.8367⌉ device px and a word gap was a "1px 暗缝").
  // Ruling 60 replaces that lattice twice over, so those run lengths are no longer what
  // the code produces — asserting them would certify a renderer that no longer exists.
  // What the fixture can still witness is the shape both revisions are about: no run spans
  // two tokens (the slab), and no row saturates or repeats a fixed period (the comb). The
  // exe-side re-measurement lives in tests/p11-minimap-texture.probe.e2e.test.ts, which
  // reads real pixels off real Chromium.
  it("keeps the §10.4 fixture readable: word runs, seams and a ragged right edge", () => {
    const runsOf = (mask: Uint8Array) => {
      const s = Array.from(mask, (v) => (v ? "#" : ".")).join("");
      const first = s.indexOf("#");
      const last = s.lastIndexOf("#");
      return {
        first,
        last,
        runs: Array.from(s.slice(first, last + 1).matchAll(/[^.]+/g), (m) => m[0].length),
        lit: s.split("#").length - 1,
      };
    };
    // Vite `?raw`, same convention as the doc-contract tests: the fixture whose pixel
    // review produced the old figures is read as text, so the pairing cannot go stale.
    const fixture = (pixelcheckRaw as string).split(/\r?\n/);
    /** the widest contiguous advance in a line: a run may not exceed it, or two tokens
     *  have fused across a space (which is exactly what the old lattice did) */
    const longestToken = (raw: string) => {
      let best = 0;
      for (const tok of raw.trim().split(/\s+/)) {
        let n = 0;
        for (const ch of tok) n += ch.codePointAt(0)! >= 0x2e80 ? 2 : 1;
        best = Math.max(best, n);
      }
      return best;
    };
    for (const line of [3, 7, 9, 11, 13, 15, 63]) {
      const raw = fixture[line - 1]!;
      const shape = runsOf(glyphMask(raw));
      expect(shape.first, `line ${line} starts at the left edge`).toBeGreaterThanOrEqual(0);
      expect(shape.last, `line ${line} stays inside the column`).toBeLessThan(MINIMAP_COLS);
      expect(Math.max(...shape.runs), `line ${line} fused two tokens`).toBeLessThanOrEqual(
        longestToken(raw),
      );
      // and there is always daylight left on the row
      expect(shape.lit, `line ${line} saturates the column`).toBeLessThan(MINIMAP_COLS);
    }
    // the ragged right edge is real information, not an artefact of one shared width
    expect(runsOf(glyphMask(fixture[10]!)).last).toBeLessThan(runsOf(glyphMask(fixture[6]!)).last);
    // indentation still shifts the picture right (line 15 is the four-space paragraph)
    expect(runsOf(glyphMask(fixture[14]!)).first).toBe(4);
  });
});

describe("FR-ed-08 paint pass", () => {
  it("fills the background first, then paints structured ink per bucket row", () => {
    const model: MinimapModel = buildMinimapModel("# H\np1\np2", { panelH: 300, lineHeightPx: 20 });
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, ink(model.panelH));
    // background stays the invariant the DOM-order contract tests look for
    expect(fills[0]).toEqual({ style: "#bg", x: 0, y: 0, w: MINIMAP_WIDTH_PX, h: 300 });
    // the thumbnail uses texture, so there may be more than one rect per row, but
    // every bucket row must be represented and nothing leaves the column
    expect(fills.length, "at least one ink rect per row").toBeGreaterThanOrEqual(model.rows.length + 1);
    const inkStyles = new Set(fills.slice(1).map((f) => f.style));
    for (const row of model.rows) {
      expect(inkStyles.has(colors.ink[row.kind]), `row kind ${row.kind} left unpainted`).toBe(true);
    }
    for (const f of fills.slice(1)) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x + f.w).toBeLessThanOrEqual(MINIMAP_WIDTH_PX);
      expect(f.y).toBeGreaterThanOrEqual(0);
      expect(f.y + f.h).toBeLessThanOrEqual(model.panelH + 0.5);
      expect(f.h, "no ink may round away to nothing").toBeGreaterThanOrEqual(1);
    }
  });

  it("colours by kind, so headings / code / lists read differently", () => {
    const model = buildMinimapModel("# H\n\n```\nc\n```\n\n- i\n> q", {
      panelH: 600,
      lineHeightPx: 20,
      blockKinds: ["heading", "blank", "code", "code", "code", "blank", "list", "quote"],
    });
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, ink(model.panelH));
    const styles = fills.slice(1).map((f) => f.style);
    expect(styles).toContain("#h");
    expect(styles).toContain("#c");
    expect(styles).toContain("#l");
    expect(styles).toContain("#q");
  });

  it("indents the ink to follow the document's structure", () => {
    const flat = buildMinimapModel("top level", { panelH: 200, lineHeightPx: 20 });
    const deep = buildMinimapModel("        nested", { panelH: 200, lineHeightPx: 20 });
    expect(deep.rows[0]!.col0).toBeGreaterThan(flat.rows[0]!.col0);
  });

  it("paints a heading as a hairline the length of its own text, not a full-width slab", () => {
    // The blue slabs in the reported screenshot were this branch: `bh = 7 - level` tall
    // and `maxRight - left` wide at alpha 0.8 — a near-opaque band per heading. The level
    // indent is the information a heading row carries; a saturated band destroys it.
    const short = buildMinimapModel("# H1", { panelH: 300, lineHeightPx: 20 });
    const long = buildMinimapModel("# A heading with rather more text in it", {
      panelH: 300,
      lineHeightPx: 20,
    });
    const m = ink(300);
    const bar = (model: MinimapModel) => {
      const { ctx, fills } = recorder();
      paintMinimapInk(ctx, model, colors, m);
      return fills.slice(1).filter((f) => f.style === colors.ink.heading);
    };
    const a = bar(short);
    const b = bar(long);
    expect(a.length).toBe(1);
    expect(b.length).toBe(1);
    // length follows the text, and nothing spans the column
    expect(b[0]!.w).toBeGreaterThan(a[0]!.w);
    expect(a[0]!.w).toBeLessThan(m.canvasW - 2 * m.padX);
    // one device pixel of hairline for a deep level, two for the top of the outline
    const h3 = bar(buildMinimapModel("### deep", { panelH: 300, lineHeightPx: 20 }));
    expect(h3[0]!.h).toBeLessThanOrEqual(a[0]!.h);
    expect(h3[0]!.h).toBe(1);
    // deeper levels start further right, which is the whole point of the row
    const h3row = buildMinimapModel("### deep", { panelH: 300, lineHeightPx: 20 }).rows[0]!;
    expect(h3row.col0).toBeGreaterThan(short.rows[0]!.col0);
  });

  /**
   * Ruling 60 (round three) — the vertical axis. The first three rounds ruled the *step and
   * the stroke* along x and never asked how tall a stripe is, so nothing here measured it.
   *
   * The model says a bucket is as tall as the content it covers (that is what the click
   * mapping needs and it is the truth about the document). The paint pass then filled the
   * whole band. At `scale = 1` — a short document in a tall window, which is the welcome
   * file on first launch — a prose band is a whole editor line box (measured 21 CSS px) and
   * the stripe came out 42 device px tall on a 2× display: bars taller than they are wide,
   * stacked edge to edge. That is 「缩略图怎么越来越高了」, and every previous gate passed it
   * because all of them scan along x.
   *
   * The fix that followed capped the stripe at an absolute 3 CSS px, and was rejected too
   * (间隔比例完全不对) — measured on the live page the stripes were 6 device px separated by
   * gaps of 103/78/36, an ink:gap of 1:6 where the shipped editor paints 13 CSS px of ink
   * inside a 21 CSS px line box. Two rejections, opposite directions, one cause: **height
   * alone is not a perceptual quantity.** What the reader compares is ink against pitch, and
   * pitch is the only vertical quantity invariant under scaling. So the rule is a ratio of
   * the band, and the gate has to be a ratio too — a check phrased as "at most N px" is
   * satisfied by both rejected lattices (the band at scale ≪ 1, the cap always) and so cannot
   * be what keeps them out.
   */
  it("paints ink at the document's own ink:box ratio, not at an absolute height", () => {
    // Five 20px lines in a column exactly as tall as the content ⇒ scale 1. That is the regime
    // the report came from: the component always measures CodeMirror's real metrics, and when
    // the document fits the column `scrollHeight === clientHeight`, so scale is 1 and no more.
    const model = buildMinimapModel("aaaa bbbb\nbb cc dddd\neeee f\nff gg\ndddd eeee ffff", {
      panelH: 100,
      lineHeightPx: 20,
    });
    expect(model.scale).toBe(1);
    // the model keeps telling the truth about the band it covers — the stripe is a paint
    // decision, not the model lying about the document
    for (const r of model.rows) expect(r.h).toBe(20);

    const m = ink(100);
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, m);
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    expect(marks.length).toBeGreaterThan(0);
    for (const f of marks) {
      const band = 20 * m.dpr;
      const ratio = f.h / band;
      // The frozen fraction, read off the editor's own metrics (13 CSS px of ink in a 21 CSS
      // px line box = 0.619, CJK 0.667; the lower of the two is what is frozen). Both
      // rejected lattices fail this: band-fill gives ratio 1, the absolute cap gives
      // 3/20 = 0.15 — which is why the gate is a ratio and not a maximum.
      expect(ratio, "ink is no longer the document's ink:box ratio").toBeCloseTo(
        MINIMAP_INK_BAND_FRACTION,
        2,
      );
      expect(ratio, "a band again: taller than the frozen fraction").toBeLessThan(1);
      expect(ratio, "back to the absolute cap").toBeGreaterThan(
        MINIMAP_INK_STRIPE_MIN_CSS_PX / 20 + 0.01,
      );
      expect(f.h, "no ink may round away to nothing").toBeGreaterThanOrEqual(1);
      // 40% of the pitch stays background: that daylight is the rhythm the reader reads
      expect(band - f.h).toBeGreaterThanOrEqual(0.35 * band);
    }
    // centered in its own band, so the rhythm follows the document's lines rather than
    // piling every stripe against the top edge of its band
    const rows = model.rows;
    for (const f of marks) {
      const row = rows.find((r) => {
        const top = Math.round(r.y * m.dpr);
        const bot = top + Math.max(1, Math.round(r.h * m.dpr));
        return f.y >= top && f.y + f.h <= bot;
      });
      expect(row, "stripe left its own band").toBeTruthy();
      const mid = (row!.y + row!.h / 2) * m.dpr;
      expect(mid).toBeGreaterThanOrEqual(f.y);
      expect(mid).toBeLessThanOrEqual(f.y + f.h);
    }
  });

  it("keeps the ratio — not a height — at every devicePixelRatio and every scale", () => {
    // A 2× screen buys crispness, not a thicker stripe, and a taller document must not buy a
    // thinner one: pinning either the stripe or the band in absolute pixels makes the picture
    // depend on the monitor or on how much prose happens to be open.
    //
    // The assertion is therefore made in **CSS** space. In device space the rounding of a
    // fractional stripe (18 CSS px × 1.25 = 22.5) moves the painted height by a whole pixel, so
    // a device-space ratio can never be exact — and a gate that is only satisfiable by not
    // rounding is a gate that will be "fixed" by dropping the rounding.
    const text = "aaaa bbbb\ncc dd ee\nffff gg hh\nii jj";
    for (const dpr of [1, 1.25, 1.5, 2]) {
      for (const panelH of [120, 300, 900]) {
        const m = ink(panelH, dpr);
        const model = buildMinimapModel(text, { panelH, lineHeightPx: 20, metrics: m });
        const { ctx, fills } = recorder();
        paintMinimapInk(ctx, model, colors, m);
        const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
        expect(marks.length).toBeGreaterThan(0);
        for (const f of marks) {
          const row = model.rows.find((r) => {
            const top = Math.round(r.y * m.dpr);
            const bot = top + Math.max(1, Math.round(r.h * m.dpr));
            return f.y >= top && f.y + f.h <= bot;
          })!;
          expect(row, `dpr ${dpr}, panel ${panelH}: stripe left its own band`).toBeTruthy();
          // the stripe may never outgrow the band it pictures, at any rounding
          expect(f.h).toBeLessThanOrEqual(Math.max(1, Math.round(row.h * m.dpr)));
          // the painted height *is* the rule, rounded once — nothing else set it
          expect(
            f.h,
            `dpr ${dpr}, panel ${panelH}: painted height is not the frozen rule`,
          ).toBe(Math.max(1, Math.round(stripeCssPx(row.h) * m.dpr)));
          if (row.h >= MINIMAP_INK_STRIPE_MIN_CSS_PX / MINIMAP_INK_BAND_FRACTION) {
            // an unclamped band: in CSS space the fraction is the whole story, exactly
            expect(stripeCssPx(row.h) / row.h).toBeCloseTo(MINIMAP_INK_BAND_FRACTION, 9);
          }
        }
      }
    }
    // Same text, same CSS geometry, different monitor: the picture's proportions must not move.
    const one = ink(300, 1);
    const two = ink(300, 2);
    const at = (m: MinimapInkMetrics) => {
      const model = buildMinimapModel(text, { panelH: 300, lineHeightPx: 20, metrics: m });
      const { ctx, fills } = recorder();
      paintMinimapInk(ctx, model, colors, m);
      return fills
        .slice(1)
        .filter((f) => f.style === colors.ink.text)
        .map((f) => +(f.h / m.dpr).toFixed(1));
    };
    expect(at(two)).toEqual(at(one));
  });

  it("leaves the compressed regime alone — where a band is already thinner than the floor", () => {
    // 500 lines of 20px in a 300px column ⇒ scale 0.03, buckets at the legibility floor
    // (~2.4 CSS px). The fraction is a ceiling: a bucket that thin no longer fills its own
    // band (round three's stacked slabs), it paints 0.6 of it — so the compressed picture is
    // separated hairlines, not stacked bars.
    const text = Array.from({ length: 500 }, (_, i) => `line ${i} of prose`).join("\n");
    const model = buildMinimapModel(text, { panelH: 300, lineHeightPx: 20 });
    const m = ink(300);
    const bands = model.rows.filter((r) => r.kind === "text");
    // every bucket sits at or below the min row height, so the band is thin…
    expect(Math.max(...bands.map((r) => r.h))).toBeLessThanOrEqual(MINIMAP_MIN_ROW_H * 1.5);
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, m);
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    expect(marks.length).toBeGreaterThan(1);
    // …but the stripe is the fraction of the band, never the whole band, and never below the
    // one-device-pixel floor
    for (const f of marks) {
      expect(f.h, "ink may not round away to nothing").toBeGreaterThanOrEqual(1);
      // no stripe may be as tall as its band: that is the stacked-slab defect again
      expect(f.h).toBeLessThanOrEqual(Math.round(stripeCssPx(Math.max(...bands.map((b) => b.h))) * m.dpr));
    }
    // per row: painted height is exactly the frozen rule, rounded once
    for (const r of bands) {
      const expectH = Math.max(1, Math.round(stripeCssPx(r.h) * m.dpr));
      const got = fills
        .filter((f) => f.style === colors.ink.text)
        .some((f) => f.h === expectH);
      expect(got, `band ${r.h} should paint ${expectH} px, not fill it`).toBe(true);
    }
  });

  it("keeps every extent mark at the block's extent — only ink is striped", () => {
    // The code rail, the quote bar, the html brackets and the table grid are marks whose
    // *length* is the information: they say how far a block runs. Shrinking them to a stripe
    // would throw that away.
    //
    // The check is that **both heights coexist** in one pass per construct: some fill spans its
    // band, some fill is the stripe, and the two numbers differ. Identifying a mark by its shape
    // would not work — a one-column word run is legitimately 1 px wide and 45 px tall, so the
    // shape a rail has is a shape ink has too. Asserting per construct rather than by grepping
    // the source for a word is deliberate: a comment survives a change that breaks the mark.
    const cases: {
      label: string;
      text: string;
      blockKinds: BlockType[];
      style: keyof typeof colors.ink;
    }[] = [
      {
        label: "code gutter rail",
        text: "```\ncode here\nmore code\n```",
        blockKinds: ["code", "code", "code", "code"],
        style: "code",
      },
      {
        label: "quote margin bar",
        text: "> quoted text here\n> more of the quote\n> and more",
        blockKinds: ["quote", "quote", "quote"],
        style: "quote",
      },
      {
        label: "html brackets",
        text: "<div>\ninner markup here\n</div>",
        blockKinds: ["html", "html", "html"],
        style: "html",
      },
    ];
    for (const c of cases) {
      const model = buildMinimapModel(c.text, {
        panelH: 300,
        lineHeightPx: 20,
        blockKinds: c.blockKinds,
      });
      const m = ink(300);
      const { ctx, fills } = recorder();
      paintMinimapInk(ctx, model, colors, m);
      const paint = fills
        .slice(1)
        .filter((f) => f.style === (colors.ink as Record<string, string>)[c.style]);
      expect(paint.length, `${c.label}: nothing painted`).toBeGreaterThan(1);
      // every row in these fixtures is one line tall, so the band is one number
      const band = Math.round(model.rows[0]!.h * m.dpr);
      const stripe = Math.max(1, Math.round(stripeCssPx(model.rows[0]!.h) * m.dpr));
      expect(stripe, `${c.label}: the fixture cannot tell a mark from ink`).toBeLessThan(band);
      expect(
        paint.some((f) => f.h === band),
        `${c.label} lost its band — striped like ink`,
      ).toBe(true);
      expect(
        paint.some((f) => f.h === stripe),
        `${c.label}: its ink is no longer a stripe`,
      ).toBe(true);
      // and nothing invents a third height: every fill is one of the two
      for (const f of paint) {
        expect([band, stripe], `${c.label}: a height neither rule allows`).toContain(f.h);
      }
    }
  });
});
