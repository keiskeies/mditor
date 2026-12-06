import { describe, it, expect } from "vitest";
// Vite `?raw` (same convention as m1-tabcap-contract / m4-config-contract): the
// test reads the shipped files with no Node-only APIs — this project's tsconfig
// deliberately has no @types/node.
import doc from "../docs/design/00-设计需求文档.md?raw";
import geomSrc from "../src/panels/paletteGeometry.ts?raw";
import paletteSrc from "../src/panels/commandPalette.tsx?raw";

/**
 * §5.1's 命令面板 row is a contract and the design doc is the source of truth:
 * 「顶部 20% 处居中，宽 640px（60vw 上限），输入 34px，结果行 30px，最多 12 行内滚」.
 *
 * The numbers live in `panels/paletteGeometry.ts` and are applied by the component
 * as inline styles, because a stylesheet constant can drift out of sync with the
 * row height the rows actually have — that drift is how 「最多 12 行」 quietly
 * became a truncated list (B58). So the checks here are: the doc parses, the module
 * agrees with the doc, and the component provably consumes the module.
 */

function num(src: string, name: string): number {
  const m = src.match(new RegExp(`export const ${name} = (\\d+)`));
  if (!m) throw new Error(`${name} not found as a numeric constant`);
  return Number(m[1]);
}

const row = doc.split(/\r\n|\n/).find((l: string) => /^\|\s*命令面板\s*\|/.test(l));
if (!row) throw new Error("design doc has no 命令面板 geometry row");

const docTop = Number(row.match(/顶部\s*(\d+)%/)![1]!);
const docWidth = Number(row.match(/宽\s*(\d+)px/)![1]!);
const docVw = Number(row.match(/(\d+)vw\s*上限/)![1]!);
const docInput = Number(row.match(/输入\s*(\d+)px/)![1]!);
const docRowH = Number(row.match(/结果行\s*(\d+)px/)![1]!);
const docMaxRows = Number(row.match(/最多\s*(\d+)\s*行内滚/)![1]!);

describe("command palette geometry (§5.1 命令面板 row)", () => {
  it("the doc row still parses, so this test cannot decay into a no-op", () => {
    expect(docTop).toBeGreaterThan(0);
    expect(docTop).toBeLessThan(50);
    expect(docWidth).toBeGreaterThan(0);
    expect(docVw).toBeGreaterThan(0);
    expect(docInput).toBeGreaterThan(0);
    expect(docRowH).toBeGreaterThan(0);
    expect(docMaxRows).toBeGreaterThan(1);
  });

  it("paletteGeometry.ts agrees with the doc, number for number", () => {
    expect(num(geomSrc, "PALETTE_TOP_VH")).toBe(docTop); // 1vh == 1% of viewport height
    expect(num(geomSrc, "PALETTE_WIDTH_PX")).toBe(docWidth);
    expect(num(geomSrc, "PALETTE_WIDTH_VW")).toBe(docVw);
    expect(num(geomSrc, "PALETTE_INPUT_H")).toBe(docInput);
    expect(num(geomSrc, "PALETTE_ROW_H")).toBe(docRowH);
    expect(num(geomSrc, "PALETTE_MAX_ROWS")).toBe(docMaxRows);
  });

  it("the list cap is derived from the row height, so 「内滚」 can't become a render cap", () => {
    expect(geomSrc).toMatch(
      /PALETTE_LIST_MAX_H = PALETTE_MAX_ROWS \* PALETTE_ROW_H/,
    );
  });

  it("the component consumes the geometry module rather than restating numbers", () => {
    for (const name of [
      "PALETTE_TOP_VH",
      "PALETTE_WIDTH_PX",
      "PALETTE_WIDTH_VW",
      "PALETTE_INPUT_H",
      "PALETTE_ROW_H",
      "PALETTE_LIST_MAX_H",
      "PALETTE_MAX_ROWS",
    ]) {
      expect(paletteSrc, `commandPalette must use ${name}`).toContain(name);
    }
    // no second copy of the §5.1 figures hidden in the component
    for (const lit of ["640", "360", "20vh", "60vw", "34px", "30px"]) {
      expect(paletteSrc.includes(lit), `component restates a §5.1 number: ${lit}`).toBe(false);
    }
  });
});
