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
import {
  MINIMAP_COLS,
  MINIMAP_MARK_W,
  MINIMAP_MAX_ROWS,
  MINIMAP_MIN_ROW_H,
  MINIMAP_PAD_X,
  MINIMAP_ROW_FLOOR,
  MINIMAP_SLIDER_MIN_H,
  MINIMAP_SLIDER_OPACITY_HOVER,
  MINIMAP_SLIDER_OPACITY_IDLE,
  MINIMAP_STYLE,
  MINIMAP_WIDTH_PX,
  cellW,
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
  it("freezes the §5.1 column width and derives the cell metrics from it", () => {
    expect(MINIMAP_WIDTH_PX).toBe(90);
    // 90px between 4px padding on each side = 82px of ink at a 2px cell = 41 cells
    expect(MINIMAP_PAD_X).toBe(4);
    expect(MINIMAP_MARK_W).toBe(2);
    expect(MINIMAP_COLS).toBe(41);
    expect(cellW()).toBeCloseTo(90 / (2 * MINIMAP_PAD_X + MINIMAP_COLS), 6);
    // an ink cell must never be wider than the mark width, or the padding maths lies
    expect(cellW()).toBeLessThanOrEqual(MINIMAP_MARK_W + 1e-9);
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
      expect(r.x).toBeGreaterThanOrEqual(MINIMAP_PAD_X);
      expect(r.x + r.w).toBeLessThanOrEqual(MINIMAP_WIDTH_PX - MINIMAP_PAD_X + 0.5);
      expect(r.w).toBeGreaterThanOrEqual(cellW() - 1e-9);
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
    paintMinimapInk(ctx, m, colors, MINIMAP_WIDTH_PX);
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
    // a wide glyph spans two columns, so it lights both
    expect(Array.from(glyphMask("漢a").slice(0, 3))).toEqual([1, 1, 1]);
    // and the mask can never overflow the column
    const wide = glyphMask("a".repeat(50));
    expect(wide.reduce((n, v) => n + v, 0)).toBe(MINIMAP_COLS);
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

  it("paints prose as separate column marks with real gaps, not one solid bar", () => {
    const model = buildMinimapModel("ab cd", { panelH: 300, lineHeightPx: 20 });
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, MINIMAP_WIDTH_PX);
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    // "ab cd" lights columns 0,1,3,4 — four marks, and the paint pass does not
    // merge them into one row-wide rect the way the old block rendering did
    expect(marks.length).toBe(4);
    for (const f of marks) {
      expect(f.w).toBe(MINIMAP_MARK_W);
      expect(f.x).toBeGreaterThanOrEqual(MINIMAP_PAD_X);
      expect(f.x + f.w).toBeLessThanOrEqual(MINIMAP_WIDTH_PX);
    }
    // the gap is the whole point: one skipped column of daylight between words
    expect(marks[1]!.x).toBeCloseTo(MINIMAP_PAD_X + 1 * cellW(), 6);
    expect(marks[2]!.x).toBeCloseTo(MINIMAP_PAD_X + 3 * cellW(), 6);
  });

  it("still paints one mark even when a text row carries no glyph picture", () => {
    // hand-built: the fallback only shows for rows the builder cannot annotate
    const model: MinimapModel = {
      lines: [],
      rows: [{ y: 0, h: 2, kind: "text", level: 0, x: MINIMAP_PAD_X, w: cellW(), from: 0, to: 0 }],
      panelH: 2,
      contentH: 2,
      scale: 1,
      merge: 1,
      lineCount: 1,
      blankSkipped: 0,
    };
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, MINIMAP_WIDTH_PX);
    const marks = fills.slice(1).filter((f) => f.style === colors.ink.text);
    expect(marks.length).toBe(1);
    expect(marks[0]!.w).toBe(MINIMAP_MARK_W);
    expect(marks[0]!.h).toBeGreaterThanOrEqual(1);
  });

  // B67 / FUNCTIONAL.md §10.4: the numbers that round's pixel review quotes about the
  // shipped exe are pinned here against the *model*, so the report's figures cannot
  // drift away from what the code actually computes. `observed` is the ink-run length
  // in device px measured off shots/v1028-map3.txt (canvas left x=825, PAD_X=4); the
  // model side is glyphMask -> column runs -> px. They must agree to <=1px, which is
  // the only tolerance a 1.8367px cell can produce at 1:1.
  it("the model's picture predicts the exe's ink runs, so §10.4's figures are checkable", () => {
    const cw = cellW();
    const runsOf = (mask: Uint8Array) => {
      const s = Array.from(mask, (v) => (v ? "#" : ".")).join("");
      const first = s.indexOf("#");
      const last = s.lastIndexOf("#");
      return {
        first,
        last,
        runs: Array.from(s.slice(first, last + 1).matchAll(/[^.]+/g), (m) => m[0].length),
      };
    };
    /** columns -> the device-px ink runs the paint pass will leave on screen */
    const toPx = (mask: Uint8Array) => {
      const { runs } = runsOf(mask);
      return runs.map((k) => Math.ceil(k * cw));
    };
    // Vite `?raw`, same convention as the doc-contract tests: the fixture whose pixel
    // review produced these numbers is read as text, so the pairing cannot go stale.
    const fixture = (pixelcheckRaw as string).split(/\r?\n/);
    const rows: { line: number; observedRuns: number[]; observedFirstCol: number; observedLastCol: number }[] =
      [
        { line: 3, observedRuns: [13, 14, 47], observedFirstCol: 0, observedLastCol: 40 },
        { line: 7, observedRuns: [65, 10], observedFirstCol: 0, observedLastCol: 40 },
        { line: 9, observedRuns: [6, 10, 10, 6, 10, 9, 6, 8, 3], observedFirstCol: 0, observedLastCol: 40 },
        { line: 11, observedRuns: [12], observedFirstCol: 0, observedLastCol: 5 },
        { line: 13, observedRuns: [76], observedFirstCol: 0, observedLastCol: 40 },
        { line: 15, observedRuns: [69], observedFirstCol: 4, observedLastCol: 40 },
        { line: 63, observedRuns: [76], observedFirstCol: 0, observedLastCol: 40 },
      ];
    for (const { line, observedRuns, observedFirstCol, observedLastCol } of rows) {
      const mask = glyphMask(fixture[line - 1]!);
      const shape = runsOf(mask);
      expect(shape.first, `line ${line} first lit column`).toBe(observedFirstCol);
      expect(shape.last, `line ${line} last lit column`).toBe(observedLastCol);
      const px = toPx(mask);
      expect(px.length, `line ${line} ink run count`).toBe(observedRuns.length);
      px.forEach((p, i) => {
        expect(Math.abs(p - observedRuns[i]!), `line ${line} run ${i}: model ${p}px vs exe ${observedRuns[i]}px`).toBeLessThanOrEqual(1);
      });
    }
    // the ragged right edge is real information, not an artefact of one shared width:
    // the short line ends 9 columns short of a full-width prose bucket
    const short = runsOf(glyphMask(fixture[10]!));
    const long = runsOf(glyphMask(fixture[6]!));
    expect(short.last).toBeLessThan(long.last);
  });
});

describe("FR-ed-08 paint pass", () => {
  it("fills the background first, then paints structured ink per bucket row", () => {
    const model: MinimapModel = buildMinimapModel("# H\np1\np2", { panelH: 300, lineHeightPx: 20 });
    const { ctx, fills } = recorder();
    paintMinimapInk(ctx, model, colors, MINIMAP_WIDTH_PX);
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
    paintMinimapInk(ctx, model, colors, MINIMAP_WIDTH_PX);
    const styles = fills.slice(1).map((f) => f.style);
    expect(styles).toContain("#h");
    expect(styles).toContain("#c");
    expect(styles).toContain("#l");
    expect(styles).toContain("#q");
  });

  it("indents the ink to follow the document's structure", () => {
    const flat = buildMinimapModel("top level", { panelH: 200, lineHeightPx: 20 });
    const deep = buildMinimapModel("        nested", { panelH: 200, lineHeightPx: 20 });
    expect(deep.rows[0]!.x).toBeGreaterThan(flat.rows[0]!.x);
  });
});
