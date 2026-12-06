import { describe, it, expect } from "vitest";
// Vite `?raw` (same convention as m7-minimap-contract / m7-palette-contract): the test
// reads the shipped files with no Node-only APIs — this project's tsconfig deliberately
// has no @types/node. Ruling 19's caveat stands and was re-probed this round: `?raw` on a
// *stylesheet* (direct import or `import.meta.glob(..., {query:"?raw"})`) resolves to an
// empty string under this project's vitest config (`css:false`), so nothing here reads
// app.css. Two consequences, both deliberate:
//   - the panel's half of the chain (module -> inline custom properties) is asserted here;
//   - the stylesheet's half is asserted where the stylesheet actually exists: the built
//     `dist/assets/index-*.css` is grepped in the exe smoke (M7.md §2 #143), and the
//     rendered DOM carries the published properties in m7-outline-follow-app.test.tsx.
import doc from "../docs/design/00-设计需求文档.md?raw";
import panelSrc from "../src/panels/outline.tsx?raw";
import adapterSrc from "../src/editor/outlineFollow.ts?raw";
import * as geom from "../src/panels/outlineGeometry";
import { OUTLINE_FOLLOW_DEBOUNCE_MS, OUTLINE_FOLLOW_JUMP_SUPPRESS_MS } from "../src/editor/md/outlineFollow";

/**
 * §5.1's 大纲 row is a contract and the design doc is the source of truth
 * (ruling 19, applied unchanged from B58/B59): the numbers live in
 * `panels/outlineGeometry.ts`, the panel publishes them as inline custom
 * properties, and `app.css` reads those properties with the same literal as a
 * fallback. A stylesheet-only figure is what let B58's「最多 12 行」drift into a
 * lie, so the row must parse, the module must agree with it number for number,
 * and the consumers must provably not restate it.
 *
 * The row also states the two *behavioural* numbers (80 ms debounce, 350 ms jump
 * window) and the invariant that makes the window worth having
 * (`window > debounce`) — those come from `editor/md/outlineFollow.ts`, the pure
 * model, because behaviour that only exists in a timeout literal cannot be
 * asserted from the DOM.
 */

const row = doc.split(/\r\n|\n/).find((l: string) => /^\|\s*大纲\s*\|/.test(l));
if (!row) throw new Error("design doc has no 大纲 geometry row");

const docRowH = Number(row.match(/行高\s*(\d+)px/)![1]!);
const docPad = Number(row.match(/左内边距\s*(\d+)px/)![1]!);
const docIndent = Number(row.match(/缩进\s*(\d+)px\/级/)![1]!);
const docTwist = Number(row.match(/抓取列宽\s*(\d+)px/)![1]!);
const docBar = Number(row.match(/强调条\s*`inset\s*(\d+)px`/)![1]!);
const docDebounce = Number(row.match(/跟随去抖\s*\*\*(\d+)ms\*\*/)![1]!);
const docWindow = Number(row.match(/跳转抑制窗\s*\*\*(\d+)ms\*\*/)![1]!);

/** the FR-nav-01 row's own claims, so the two rows cannot disagree with each other */
const frRow = doc.split(/\r\n|\n/).find((l: string) => /^\|\s*FR-nav-01\s*\|/.test(l));
if (!frRow) throw new Error("design doc has no FR-nav-01 row");

describe("FR-nav-01 outline geometry (§5.1 大纲 row)", () => {
  it("the doc row still parses, so this test cannot decay into a no-op", () => {
    expect(docRowH).toBeGreaterThan(10);
    expect(docPad).toBeGreaterThanOrEqual(0);
    expect(docIndent).toBeGreaterThan(0);
    expect(docTwist).toBeGreaterThan(0);
    expect(docBar).toBeGreaterThan(0);
    expect(docDebounce).toBeGreaterThan(0);
    expect(docWindow).toBeGreaterThan(docDebounce);
  });

  it("outlineGeometry.ts agrees with the doc, number for number", () => {
    expect(geom.OUTLINE_ROW_H_PX).toBe(docRowH);
    expect(geom.OUTLINE_PAD_PX).toBe(docPad);
    expect(geom.OUTLINE_INDENT_PX).toBe(docIndent);
    expect(geom.OUTLINE_TWIST_W_PX).toBe(docTwist);
    expect(geom.OUTLINE_ACTIVE_BAR_PX).toBe(docBar);
  });

  it("the indent helper produces the doc's per-level rule, level 1 included", () => {
    // 「左内边距 6px + 缩进 12px/级」— level 1 must be the bare padding, so the
    // helper's own off-by-one in either direction is caught here rather than by a
    // screenshot
    expect(geom.outlineIndent(1)).toBe(docPad);
    expect(geom.outlineIndent(2)).toBe(docPad + docIndent);
    expect(geom.outlineIndent(6)).toBe(docPad + 5 * docIndent);
    // a malformed level never produces a negative padding (which would push a row
    // under the twist column)
    expect(geom.outlineIndent(0)).toBe(docPad);
    expect(geom.outlineIndent(Number.NaN)).toBe(docPad);
  });

  it("the behaviour numbers agree with the doc and keep the window > debounce", () => {
    expect(OUTLINE_FOLLOW_DEBOUNCE_MS).toBe(docDebounce);
    expect(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS).toBe(docWindow);
    // stated in the doc as a hard requirement: a window shorter than the debounce
    // would let the flush caused by the jump's own scroll land after the window
    // closed, making the "a jump keeps its mark" guarantee vacuous
    expect(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS).toBeGreaterThan(OUTLINE_FOLLOW_DEBOUNCE_MS);
  });

  it("the panel consumes the module rather than restating numbers", () => {
    for (const name of ["OUTLINE_CSS_VARS", "outlineIndent"]) {
      expect(panelSrc, `outline.tsx must use ${name}`).toContain(name);
    }
    // the panel hands the whole object to React, so no per-property literal can be
    // re-derived inside the JSX
    expect(panelSrc).toContain("style={OUTLINE_CSS_VARS}");
    // no second copy of the §5.1 figures hidden inside the JSX
    for (const lit of ["paddingLeft: 6 +", "height: 21", "21px", "14px", "inset 2px"]) {
      expect(panelSrc.includes(lit), `panel restates a §5.1 number: ${lit}`).toBe(false);
    }
    // the module defines exactly the three custom properties the §5.1 row names
    expect(Object.keys(geom.OUTLINE_CSS_VARS).sort()).toEqual(
      ["--ol-active-bar", "--ol-row-h", "--ol-twist-w"].sort(),
    );
    for (const v of ["--ol-row-h", "--ol-twist-w", "--ol-active-bar"]) {
      expect(row, `§5.1 row must name ${v}`).toContain(v);
    }
    expect(geom.OUTLINE_CSS_VARS["--ol-row-h"]).toBe(`${docRowH}px`);
    expect(geom.OUTLINE_CSS_VARS["--ol-twist-w"]).toBe(`${docTwist}px`);
    expect(geom.OUTLINE_CSS_VARS["--ol-active-bar"]).toBe(`${docBar}px`);  });

  it("the row forbids layout-changing active styling (the mark must not move labels)", () => {
    // 「用 inset shadow 而非 border」 is stated in the doc precisely because a border
    // or a font change on the active row would shift every row's label when the
    // highlight arrives, i.e. the highlight itself would change layout. The
    // stylesheet rule itself is checked on the built CSS in the exe smoke.
    expect(row).toContain("inset shadow 而非 border");
    expect(row).toContain("活动行强调条");
  });

  it("the FR row and the §5.1 row make the same claims", () => {
    expect(frRow).toContain("已实装（v1.0.16，B60）");
    expect(frRow).toContain("outlineGeometry.ts");
    expect(frRow).toContain("outlineFollow.ts");
    // both rows state the same durations; if one is edited the contract breaks
    // rather than leaving two different figures in one document
    expect(Number(frRow.match(/(\d+)\s*ms 抑制窗/)![1]!)).toBe(docWindow);
    expect(frRow.match(/同一个\s*(\d+)\s*ms 去抖/)![1]).toBe(String(docDebounce));
    // and the §7.4.2 follow section names the same single authority the FR row does
    const sec = doc.split(/\r\n|\n/).find((l: string) => l.startsWith("1. **谁在测**"));
    if (!sec) throw new Error("design doc has no §7.4.2 follow section");
    expect(frRow).toContain("裁决 28");
    expect(sec).toContain("scrollDOM");
    expect(sec).toContain("updateListener");
  });
});

// ---------------------------------------------------------------------------
// B60-6: the *coordinate space* of the follow edge is part of the contract
// ---------------------------------------------------------------------------

/** §7.4.2 item 2 — the sentence that states what the follower measures */
const measureRow = doc.split(/\r\n|\n/).find((l: string) => l.startsWith("2. **测什么**"));
if (!measureRow) throw new Error("design doc has no §7.4.2 '测什么' row");

describe("FR-nav-01 follow edge coordinate space (§7.4.2 item 2, B60-6)", () => {
  it("the doc names documentPadding.top, in document coordinates", () => {
    // the smoke test on the packaged exe found the first implementation mixing
    // two coordinate spaces; the doc now states the right one *and* names the
    // wrong one as the trap, so the contract is the measurement rule itself
    expect(measureRow).toContain("documentPadding.top");
    expect(measureRow).toContain("文档坐标");
    expect(measureRow).toContain("B60-6");
    // the screen-space formula must not survive anywhere in the doc
    expect(measureRow.includes("scrollTop - view.documentTop")).toBe(false);
    // ...and the row still names the block source it selects from
    expect(measureRow).toContain("viewportLineBlocks");
    expect(measureRow).toContain("defaultLineHeight");
  });

  it("the adapter computes exactly what the doc says", () => {
    // source text, because jsdom cannot produce real CodeMirror geometry: this is
    // the only place the *expression* is asserted against the doc's sentence
    expect(adapterSrc).toContain("scroller.scrollTop - view.documentPadding.top");
    expect(adapterSrc.includes("scrollTop - view.documentTop")).toBe(false);
    // the interface must expose the document-space padding, not the screen top
    expect(adapterSrc).toContain("documentPadding: { top: number; bottom: number };");
    // the reason stays in the code, not only in the doc: `documentTop` is named
    // there as the rejected half, and only in comments
    expect(adapterSrc).toContain("B60-6");
    const code = adapterSrc
      .split(/\r\n|\n/)
      .filter((l: string) => !/^\s*(\*|\/\*|\/\/)/.test(l))
      .join("\n");
    expect(code.includes("documentTop")).toBe(false);
  });
});
