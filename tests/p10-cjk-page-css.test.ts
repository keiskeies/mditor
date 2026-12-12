/**
 * C-05 (《04》§5.3 / 裁决 55) —— CJK 排版三项的**页面级契约**。
 *
 * 裁决 55 把三项各自的落位写死了：`line-break: strict` 必做（预览 + 导出两边），
 * `text-autospace: normal` 探针通过才做（两边，探针见 p10-cjk-autospace.probe），
 * `text-wrap: pretty` **仅导出**（预览里不加）。三项的值都来自
 * `preview/readingLayout.ts` 的 `CJK_*` / `EXPORT_*` 常量（裁决 19：css:false 让只
 * 在样式表里的数字对 vitest 不可见）；preview.css 因 `@container` 条件拒绝 var() 读
 * 不到常量，只能写字面镜像——所以本文件像 p1 的 C-01 一节那样，把 `preview.css`
 * 文本、`builtinCss()` 产出、`readingLayout.ts` 常量**三边互钉**：
 *
 *   - 预览侧 `.preview-doc` 必须声明 line-break 与 text-autospace 的字面镜像；
 *   - 导出侧 `body` 必须插值同一个值（同一裁决下的相同含义，值不许单边漂移）；
 *   - 「仅导出」prettier 的反面也要钉：预览侧（preview.css）**不得**出现
 *     `text-wrap` —— 性能代价（官方明说 favors better layout over speed）是
 *     裁决 55 把 pretty 限在导出的一次性路径上的原因，这一条不允许日后被搬进预览。
 *
 * 负控：任一边改值 / 预览擅自加了 text-wrap / 导出把 pretty 也删了，都在这里红。
 *
 * 引擎行为（间距是否真的出现、pretty 是否真的改末行）不在这份契约里——那是
 * `scripts/*.mjs` + `p10-*-probe.e2e.test.ts` 的取证面；本文件只钉「代码状态」。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BLOCK_GAP_EM,
  CJK_AUTOSPACE_VALUE,
  CJK_LINE_BREAK_VALUE,
  DOC_PADDING,
  EXPORT_TEXT_WRAP_PRETTY,
  HEADING_MARGIN_BOTTOM_EM,
  HEADING_MARGIN_TOP_EM,
  HR_MARGIN_EM,
} from "../src/preview/readingLayout.js";
import { builtinCss } from "../src/fs/exportHtmlModel.js";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const PREVIEW_CSS = read("../src/preview/preview.css");

/* ------------------------------------------------------------------ */
/* a small CSS reader (same shape as tests/p1-preview-reading-contract) */
/* ------------------------------------------------------------------ */

interface Rule {
  selector: string;
  at: string;
  props: Map<string, string>;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

function rules(css: string, at = ""): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  let i = 0;
  let preludeStart = 0;
  while (i < src.length) {
    if (src[i] !== "{") {
      i++;
      continue;
    }
    const prelude = norm(src.slice(preludeStart, i));
    let j = i + 1;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      j++;
    }
    const body = src.slice(i + 1, Math.max(i + 1, j - 1));
    if (prelude.startsWith("@")) {
      if (prelude.startsWith("@media") || prelude.startsWith("@container")) out.push(...rules(body, prelude));
    } else if (prelude) {
      const props = new Map<string, string>();
      for (const raw of body.split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const p = norm(raw.slice(0, k));
        const v = norm(raw.slice(k + 1));
        if (p && v) props.set(p, v);
      }
      for (const selector of prelude.split(",").map(norm).filter(Boolean)) out.push({ selector, at, props });
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/** The winning declaration of `prop` for `selector` (top-level rules only). */
function decl(selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of rules(PREVIEW_CSS)) {
    if (r.selector !== want) continue;
    if (r.at !== "") continue;
    const v = r.props.get(prop);
    if (v !== undefined) found = v;
  }
  return found;
}

/** The winning declaration of `prop` for `selector` inside an exported sheet. */
function exportDecl(theme: "dark" | "light", selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of rules(builtinCss(theme))) {
    if (r.selector !== want) continue;
    if (r.at !== "") continue; // the @media print block is a print-only override, not a drift
    const v = r.props.get(prop);
    if (v !== undefined) found = v;
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* C-05: 预览↔导出两侧对钉 + 「仅导出」反面                       */
/* ------------------------------------------------------------------ */

describe("C-05 CJK 排版三项 §5.3 / 裁决 55", () => {
  it("line-break: strict 是必做项，预览与导出两侧都是 strict（《04》§5.3「先做」）", () => {
    expect(CJK_LINE_BREAK_VALUE).toBe("strict");
    // 预览：.preview-doc 字面镜像（@container 拒绝 var()，样式表读不到常量）
    expect(decl(".preview-doc", "line-break")).toBe(CJK_LINE_BREAK_VALUE);
    // 导出：body 插值同值
    for (const theme of ["dark", "light"] as const) {
      expect(exportDecl(theme, "body", "line-break")).toBe(CJK_LINE_BREAK_VALUE);
    }
  });

  it("text-autospace: normal 在预览与导出两侧同值（探针通过后才交付）", () => {
    // 值本身是裁决 55 拟裁决意见的 A 方案；「探针是否通过、代码是否带」由
    // scripts/autospace-probe.mjs + tests/p10-cjk-autospace.probe.e2e.test.ts 判定，
    // 这里只钉两侧镜像不能漂移。
    expect(CJK_AUTOSPACE_VALUE).toBe("normal");
    expect(decl(".preview-doc", "text-autospace")).toBe(CJK_AUTOSPACE_VALUE);
    for (const theme of ["dark", "light"] as const) {
      expect(exportDecl(theme, "body", "text-autospace")).toBe(CJK_AUTOSPACE_VALUE);
    }
  });

  it("text-wrap: pretty 仅导出：preview.css 不得出现 text-wrap（性能代价是裁决把它限在导出的一次性路径上的原因）", () => {
    expect(EXPORT_TEXT_WRAP_PRETTY).toBe("pretty");
    for (const theme of ["dark", "light"] as const) {
      expect(exportDecl(theme, "body", "text-wrap")).toBe("pretty");
    }
    // 反面钉死：预览是实时渲染面，pretty 的「favors better layout over speed」
    // （官方原话）不该出现。整份样式表任何 selector 都不得有 text-wrap。
    expect(PREVIEW_CSS).not.toMatch(/text-wrap/);
  });

  it("C-05 的值经 readingLayout.ts 常量发射到导出（裁决 19：css:false 下只活在样式表里的值不可见）", () => {
    const css = builtinCss("dark");
    expect(css).toContain(`line-break:${CJK_LINE_BREAK_VALUE}`);
    expect(css).toContain(`text-autospace:${CJK_AUTOSPACE_VALUE}`);
    expect(css).toContain(`text-wrap:${EXPORT_TEXT_WRAP_PRETTY}`);
  });

  it("负控：两侧镜像若漂移（改 preview 或改常量单边），这里必须红", () => {
    // 同 p1 的 C-01 负控：读两侧文本互相比，而不是各自重述字面量——
    // 否则「两侧各自改成同一个错值」也会被双份字面量放过。
    const previewMirror = {
      lineBreak: decl(".preview-doc", "line-break")!,
      autospace: decl(".preview-doc", "text-autospace")!,
    };
    const exportMirror = {
      lineBreak: exportDecl("light", "body", "line-break")!,
      autospace: exportDecl("light", "body", "text-autospace")!,
    };
    expect(previewMirror.lineBreak).toBe(exportMirror.lineBreak);
    expect(previewMirror.autospace).toBe(exportMirror.autospace);
    // 值与常量一致（防「两侧一起漂移」：常量是唯一真源）
    expect(previewMirror.lineBreak).toBe(CJK_LINE_BREAK_VALUE);
    expect(previewMirror.autospace).toBe(CJK_AUTOSPACE_VALUE);
    expect(exportMirror.lineBreak).toBe(CJK_LINE_BREAK_VALUE);
    expect(exportMirror.autospace).toBe(CJK_AUTOSPACE_VALUE);
  });

  it("既有垂直节奏常量仍在（C-05 的追加不回收 C-01 的真源）", () => {
    expect(decl(".preview-block + .preview-block", "margin-top")).toBe(`${BLOCK_GAP_EM}em`);
    expect(decl(".preview-doc", "padding")).toBe(
      `${DOC_PADDING.top}px ${DOC_PADDING.x}px ${DOC_PADDING.bottom}px`,
    );
    expect(decl(".preview-doc h1", "margin")).toBe(
      `${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em`,
    );
    expect(decl(".preview-doc hr", "margin")).toBe(`${HR_MARGIN_EM}em 0`);
    for (const theme of ["dark", "light"] as const) {
      expect(exportDecl(theme, "p", "margin")).toBe(`0 0 ${BLOCK_GAP_EM}em`);
    }
  });
});
