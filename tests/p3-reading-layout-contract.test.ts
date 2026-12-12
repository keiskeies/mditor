/**
 * C-01 常量契约 — 垂直节奏的数字钉死为《04》§5.1 定义的数值（《04》/ §5.1 新增常量段）。
 *
 * 这些数字的唯一权威是设计文档（裁决 19：「数字带理由」——readingLayout.ts 每条常量都
 * 带出处注释）。本文件把文档 §5.1 的数值逐条抄成字面量断言，防止常量被「顺手微调」；
 * 而「preview.css 与导出模板真的读到同一组数」由 p1-preview-reading-contract.test.ts
 * 的文本镜像与变异验证负责——两边各司其职：这里钉值，那边钉漂移。
 */
import { describe, it, expect } from "vitest";
import {
  BLOCK_GAP_EM,
  DOC_PADDING,
  HEADING_MARGIN_BOTTOM_EM,
  HEADING_MARGIN_TOP_EM,
  HR_MARGIN_EM,
} from "../src/preview/readingLayout.js";

describe("C-01《04》§5.1 四个间距常量的数值不变", () => {
  it("BLOCK_GAP_EM === 1（段距/块距收敛值；AA 口径，不追 1.4.8 AAA 段距条款）", () => {
    expect(BLOCK_GAP_EM).toBe(1);
  });

  it("HEADING_MARGIN_TOP_EM === 1.6（标题上方留白，1.6:0.6 ≈ 2.7 接近 Obsidian --heading-spacing）", () => {
    expect(HEADING_MARGIN_TOP_EM).toBe(1.6);
  });

  it("HEADING_MARGIN_BOTTOM_EM === 0.6（标题下方留白）", () => {
    expect(HEADING_MARGIN_BOTTOM_EM).toBe(0.6);
  });

  it("HR_MARGIN_EM === 1.75（分隔线居中于导出侧 2em 与预览侧 1.4em）", () => {
    expect(HR_MARGIN_EM).toBe(1.75);
  });

  it("DOC_PADDING === { top: 24, x: 48, bottom: 96 }（上 24 / 左右 48 / 下 96，以预览为准）", () => {
    expect(DOC_PADDING).toEqual({ top: 24, x: 48, bottom: 96 });
    // 四向各自成数：不是同一数复用，也不是上/左右互换的旧导出写法
    expect(DOC_PADDING.top).not.toBe(DOC_PADDING.x);
    expect(DOC_PADDING.bottom).not.toBe(DOC_PADDING.top);
  });

  it("标题间距保持「上大下小」：下方留白严格小于上方，标题与其后段落更贴近", () => {
    expect(HEADING_MARGIN_BOTTOM_EM).toBeLessThan(HEADING_MARGIN_TOP_EM);
  });

  it("块距与标题下方留白、上方留白之间保持文档 §5.1 的比例关系", () => {
    // 1.6 : 0.6 ≈ 2.67（接近 Obsidian --heading-spacing ≈ 2.5×段距，文档原话）；
    // 0.6 < 1（标题下方靠段落更近）是为「归属感」服务，防止视觉上倒退成 0.9em 时代。
    expect(HEADING_MARGIN_TOP_EM / HEADING_MARGIN_BOTTOM_EM).toBeGreaterThan(2);
    expect(HEADING_MARGIN_BOTTOM_EM).toBeLessThan(BLOCK_GAP_EM);
  });
});
