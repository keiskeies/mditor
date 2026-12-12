/**
 * C-04 —— 打印/PDF 排版（《04》§5.2 / §9.3 / 裁决 54 / §7 验收清单第 6 条）。
 *
 * §5.2 的规格是确立的一组 CSS：`@page { size: A4; margin: 20mm 18mm; }` 与
 * `@media print` 内的标题断页、孤儿行、块不拆页；§7 验收清单第 6 条要求打印探针
 * （两页文档、页码位置与计数器名确认后才默认开启）；§5.2「为什么页码单独处理」
 * 要求页码默认关闭、由探针决定。
 *
 * 本文件钉两件事（各司其职，与 p3-reading-layout-contract 的「这里钉值」分工相同）：
 *   1. `readingLayout.ts` 的 PAGE_* 常量 = §5.2 的数值，且出处注释存在（裁决 19）；
 *   2. `builtinCss()` 真的把这些常量插值进 @page/@media print —— 样式表里的数字
 *      与 TypeScript 里的数字一源，探针（p9-print-probe）负责真实引擎侧。
 *
 * 「preview.css 与导出模板读到同一组数」由 p1-preview-reading-contract.test.ts 的镜像
 * 负责；「打印规则随文件交付」的意图由 m9 系列与 p2-print-entry 断言。
 */
import { describe, it, expect } from "vitest";
import {
  PAGE_BREAK_AFTER_AVOID_HEADINGS,
  PAGE_BREAK_INSIDE_AVOID,
  PAGE_MARGIN_MM,
  PAGE_ORPHANS,
  PAGE_SIZE_A4_MM,
  PAGE_WIDOWS,
} from "../src/preview/readingLayout.js";
import { builtinCss } from "../src/fs/exportHtmlModel.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const LAYOUT_SRC = read("../src/preview/readingLayout.ts");
const MODEL_SRC = read("../src/fs/exportHtmlModel.ts");
const CSS = builtinCss("light");

describe("C-04《04》§5.2 打印常量 = 规格数值，且出处注释存在（裁决 19）", () => {
  it("PAGE_SIZE_A4_MM = { 210, 297 }（ISO 216 A4；§5.2「size: A4」的毫米展开）", () => {
    expect(PAGE_SIZE_A4_MM).toEqual({ width: 210, height: 297 });
  });

  it("PAGE_MARGIN_MM = { top:20, right:18, bottom:20, left:18 }（§5.2「20mm 18mm」上下/左右）", () => {
    expect(PAGE_MARGIN_MM).toEqual({ top: 20, right: 18, bottom: 20, left: 18 });
    // 不对称是刻意执行 §5.2 原值：上下持握留白 > 左右装订边距，见常量处注释。
    expect(PAGE_MARGIN_MM.top).toBeGreaterThan(PAGE_MARGIN_MM.left);
    // 上 = 下、左 = 右：四向各成数，「上下相同、左右相同」不是退化成均匀。
    expect(PAGE_MARGIN_MM.top).toBe(PAGE_MARGIN_MM.bottom);
    expect(PAGE_MARGIN_MM.left).toBe(PAGE_MARGIN_MM.right);
  });

  it("PAGE_ORPHANS = PAGE_WIDOWS = 2（§5.2「`p, li { orphans: 2; widows: 2; }`」）", () => {
    expect(PAGE_ORPHANS).toBe(2);
    expect(PAGE_WIDOWS).toBe(2);
  });

  it("PAGE_BREAK_AFTER_AVOID_HEADINGS = h1..h4（§5.2「h1,h2,h3,h4」；h5/h6 与正文同字号不参与）", () => {
    expect(PAGE_BREAK_AFTER_AVOID_HEADINGS).toEqual(["h1", "h2", "h3", "h4"]);
  });

  it("PAGE_BREAK_INSIDE_AVOID = pre/blockquote/table/figure（§5.2 原集）", () => {
    expect(PAGE_BREAK_INSIDE_AVOID).toEqual(["pre", "blockquote", "table", "figure"]);
  });

  it("每条常量都带出处注释（裁决 19）：layout 源码里能找到 §5.2 / 裁决 54 字样", () => {
    expect(LAYOUT_SRC).toContain("§5.2");
    expect(LAYOUT_SRC).toContain("裁决 54");
  });
});

describe("C-04 builtinCss：@page 与 @media print 从常量插值，一源", () => {
  it("@page 声明了 A4 毫米尺寸 + 20mm 18mm 边距，数值来自 PAGE_* 常量", () => {
    expect(CSS).toContain("@page{size:210mm 297mm;margin:20mm 18mm 20mm 18mm}");
    // 常量还在 model 源码里被引用：样式表数字不是另写一份字面量
    expect(MODEL_SRC).toContain("PAGE_SIZE_A4_MM.width");
    expect(MODEL_SRC).toContain("PAGE_MARGIN_MM.top");
    expect(MODEL_SRC).toContain("PAGE_MARGIN_MM.left");
  });

  it("@media print 保留去底色/去边距规则，并携带 §5.2 的断页规则", () => {
    expect(CSS).toContain("@media print");
    // 去底色、去边距（main padding:0 —— §5.2「权衡」接受的可见行为变更，裁决 54）
    expect(CSS).toContain("body{background:#fff;color:#000}");
    expect(CSS).toContain("main{max-width:none;padding:0}");
    // §5.2 三条：标题 break-after / 孤儿行 widows / 块 break-inside（现代属性）
    expect(CSS).toContain("h1,h2,h3,h4{break-after:avoid}");
    expect(CSS).toContain("p,li{orphans:2;widows:2}");
    expect(CSS).toContain("pre,blockquote,table,figure{break-inside:avoid}");
  });

  it("不再声明 page-break-inside 别名：裁决见 readingLayout 注释（单一拼写防漂移）", () => {
    // §9.3 记载别名是 CSS 2.1 时代旧拼写；导出/打印接收端是 Chromium 158 现代引擎。
    // 在 model 源码（注释之外的代码面）与产出样式表里都不得出现旧拼写。
    const codeOnly = MODEL_SRC
      .split("\n")
      .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//"))
      .join("\n");
    expect(codeOnly).not.toContain("page-break-inside");
    expect(CSS).not.toContain("page-break-inside");
  });

  it("页码默认关闭：产出样式表不声明任何 @page 边距盒（@bottom-center 等）", () => {
    // §5.2「页码默认关闭、探针验证后再开」+ §9.3 未收口：计数器名（counter(page) vs
    // counter(pageNumber)）未收口。
    // 注意：builtinCss 的行内注释把「宿主确认后的一行翻转」写成完整示例
    // `@bottom-center{content:counter(page)}`（决策文档的一部分），它**不是规则**。
    // 所以先把注释剥掉，再对**真声明面**断言声明形状：
    // `@bottom-center {`（边距盒规则）与 `content: counter(...)`（真页码声明）。
    const rulesOnly = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rulesOnly).not.toMatch(/@bottom-center\s*\{/);
    expect(rulesOnly).not.toMatch(/content\s*:\s*counter(?:Page|page)?\s*\(/);
  });

  it("dark/light 两套主题下打印块一致：打印墨色固定黑 on 白，与主题无关", () => {
    const dark = builtinCss("dark");
    const light = builtinCss("light");
    const printOf = (c: string) => c.slice(c.indexOf("@page"));
    expect(printOf(dark)).toBe(printOf(light));
  });
});
