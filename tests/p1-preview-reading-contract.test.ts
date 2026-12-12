/**
 * F-06 契约 — 预览阅读排版与表格（《01》§3.2 F-06 / §5.2.2 / §5.3.2 / §5.3.5）。
 *
 * F-06 的三个数字决定的是*文档能不能读*：40em 是 WCAG 1.4.8 对 CJK 行宽的上限，520px 是
 * 内边距让位点，480px 是表格从「横向滚动」翻成「堆叠行」的点。和 F-05 一样，它们必须是
 * TypeScript 里的数字（裁定 19：`css:false` 让只在样式表里的数字对 vitest 完全不可见）。
 *
 * 本文件因此读四样东西：
 *   1. 《01》的 F-06 段与 §5.2.2 / §5.3.2 行 —— 阈值以文档为准，改写措辞就在这里报错；
 *   2. `readingLayout.ts` 的常量 —— 与文档一致，并且被导出样式表真正插值使用；
 *   3. `preview.css` 的文本 —— 承载容器查询、40em、`.table-scroll` 与标题左规则；
 *   4. `exportHtmlModel.builtinCss()` —— 导出的单文件必须与 app 内阅读宽度一致。
 *
 * 自 C-01（《04》§5.1）起第 3、4 项还覆盖垂直节奏的四项（段距 / 标题间距 / hr / 页面
 * 内边距）：预览样式表无法 import 常量，所以它写的是字面量镜像，本文件把两边的文本
 * 都读出来互相钉死——任何一侧单独改数都会在这里先红（变异验证见末尾一节）。
 *
 * DOM 侧（包裹节点、`data-md-col`、装饰器幂等）在 tests/p1-preview-reading-dom.test.ts。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BLOCK_GAP_EM,
  DOC_PADDING,
  HEADING_MARGIN_BOTTOM_EM,
  HEADING_MARGIN_TOP_EM,
  HR_MARGIN_EM,
  READING_MEASURE_EM,
  READING_WIDE_MIN_PX,
  TABLE_STACK_MAX_PX,
} from "../src/preview/readingLayout.js";
import { builtinCss } from "../src/fs/exportHtmlModel.js";
import { DEFAULT_SETTINGS } from "../src/app/settings.js";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const PREVIEW_CSS = read("../src/preview/preview.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC00 = read("../docs/design/00-设计需求文档.md");

/* ------------------------------------------------------------------ */
/* the document's own numbers, parsed rather than restated             */
/* ------------------------------------------------------------------ */

const LINES = DOC01.split(/\r\n|\n/);

/** The F-06 section body, up to the next heading — a reworded doc fails loudly here. */
const F06_BODY = (() => {
  const head = LINES.findIndex((l) => l.startsWith("#### F-06"));
  if (head < 0) throw new Error("《01》 no longer has an F-06 heading");
  const rest = LINES.slice(head + 1);
  const next = rest.findIndex((l) => /^#{2,4} /.test(l));
  return rest.slice(0, next < 0 ? rest.length : next).join("\n");
})();

/** The §5.2.2 (双栏模式) bullet list, which is where the two thresholds are normative. */
const S522 = (() => {
  const head = LINES.findIndex((l) => l.startsWith("#### 5.2.2"));
  if (head < 0) throw new Error("《01》 no longer has a §5.2.2 heading");
  const rest = LINES.slice(head + 1);
  const next = rest.findIndex((l) => /^#{2,4} /.test(l));
  return rest.slice(0, next < 0 ? rest.length : next);
})();

/** A §5.2.2 bullet by its leading label, so a moved paragraph is still found. */
function bullet(label: string): string {
  const line = S522.find((l) => l.startsWith(`- ${label}：`));
  if (!line) throw new Error(`《01》§5.2.2 no longer has a 「${label}：」 bullet`);
  return line;
}

const docWideMin = Number(/容器窄于\s*(\d+)px/.exec(bullet("预览正文"))![1]);
const docStackMax = Number(/容器\s*<(\d+)px/.exec(bullet("表格"))![1]);
/** §5.3.2 「| 行宽 | 正文 `max-width: 40em` | …」 */
const docMeasure = Number(
  (LINES.find((l) => l.startsWith("| 行宽 |")) ?? "").match(/max-width:\s*(\d+)em/)?.[1] ??
    (() => {
      throw new Error("《01》§5.3.2 no longer states the 行宽 max-width");
    })(),
);
/** F-06's own 建议 line repeats the measure; the two must not disagree. */
const docF06Measure = Number(/默认\s*`max-width:\s*(\d+)em`/.exec(F06_BODY)![1]);

/* ------------------------------------------------------------------ */
/* a small CSS reader (same shape as tests/p0-target-size.test.ts)     */
/* ------------------------------------------------------------------ */

interface Rule {
  /** `@container md-preview (…) { … }` prefixes the inner selectors with the at-rule. */
  selector: string;
  at: string;
  props: Map<string, string>;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Top-level rules, with `@media` / `@container` bodies re-scanned and labelled.
 *
 * A regex over `selector{body}` mis-parses nested blocks — it reads an inner rule as
 * a sibling, which is exactly the mistake a *container query* contract cannot afford:
 * the narrow-pane override must not be readable as the base value.
 */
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

const ALL_RULES = rules(PREVIEW_CSS);

/** The winning declaration of `prop` for `selector`, optionally inside one at-rule. */
function decl(selector: string, prop: string, at?: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of ALL_RULES) {
    if (r.selector !== want) continue;
    if (at !== undefined && !r.at.startsWith(at)) continue;
    if (at === undefined && r.at !== "") continue;
    const v = r.props.get(prop);
    if (v !== undefined) found = v;
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* 1. the numbers are the document's                                   */
/* ------------------------------------------------------------------ */

describe("F-06 reading numbers are the document's", () => {
  it("uses the §5.3.2 40em measure everywhere", () => {
    expect(docMeasure).toBe(40);
    expect(docF06Measure).toBe(docMeasure);
    expect(READING_MEASURE_EM).toBe(docMeasure);
  });

  it("uses 《01》§5.2.2's 520px padding handover", () => {
    expect(docWideMin).toBe(520);
    expect(READING_WIDE_MIN_PX).toBe(docWideMin);
  });

  it("uses 《01》§5.2.2's 480px table stacking point", () => {
    expect(docStackMax).toBe(480);
    expect(TABLE_STACK_MAX_PX).toBe(docStackMax);
  });

  it("orders the bands so both are reachable inside the pane's split floor", () => {
    // `previewLayout.ts` lets the pane get as narrow as min(320px, 40%); if the
    // stacking point ever dropped below that floor, 「堆叠行」 would be dead code.
    expect(TABLE_STACK_MAX_PX).toBeGreaterThan(320);
    expect(TABLE_STACK_MAX_PX).toBeLessThan(READING_WIDE_MIN_PX);
    expect(READING_MEASURE_EM * 16).toBeGreaterThan(READING_WIDE_MIN_PX);
    // …and 40em really is ≈40 汉字 at the doc's own 16px reading size (§5.3.2).
    expect(docStackMax).toBeLessThan(READING_MEASURE_EM * 16);
  });

  it("keeps 《00》's superseded 46em out of the shipped layers", () => {
    // 《00》:476 still says 「最大行宽 46em」; 《01》§5.3.2 and 《02》 both say 40em and are
    // the later authority. Pinned so nobody "fixes" the code back to the old number.
    expect(DOC00).toContain("最大行宽 46em");
    expect(PREVIEW_CSS).not.toMatch(/max-width:\s*46em/);
  });

  it("ships the measure as the default, not as an opt-in", () => {
    // 「默认最大宽度 `40em` 居中」 (§5.2.2) and P1 「预览正文默认 40em」. WCAG 1.4.8 is a
    // requirement, not a preference, so a fresh install must already read at 40em —
    // 「the switch exists」 is not the same contract as 「the measure is on」.
    expect(bullet("预览正文")).toContain("默认最大宽度");
    expect(DEFAULT_SETTINGS.previewNarrow).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 2. preview.css carries the shapes the numbers describe              */
/* ------------------------------------------------------------------ */

describe("F-06 shapes ship in preview.css", () => {
  it("makes the scroll body the query container", () => {
    // Split hands the pane half a window, so the reading shape must follow the pane.
    // jsdom cannot evaluate this — §6.5 (Playwright) verifies it at runtime.
    expect(decl(".preview-pane__body", "container-type")).toBe("inline-size");
    expect(decl(".preview-pane__body", "container-name")).toBe("md-preview");
    expect(PREVIEW_CSS).toContain("@container md-preview");
  });

  it("caps the centred column at the published measure", () => {
    // The cap and the centring are one decision, so both live on the 「居中排版」 class;
    // `max-width` without `margin-inline:auto` would just left-align a short column.
    expect(decl(".preview-doc--narrow", "max-width")).toBe(`${READING_MEASURE_EM}em`);
    expect(decl(".preview-doc--narrow", "margin-inline")).toBe("auto");
    expect(decl(".preview-doc", "max-width")).toBe("100%");
  });

  it("shrinks the gutters under the handover width", () => {
    // 《01》 complains that 「固定 padding: 24px 48px 96px 吃掉近 100px」; the wide values
    // are 《00》's (§7.4.3), the narrow ones are this step's answer.
    const wide = decl(".preview-doc", "padding")!;
    const narrow = decl(".preview-doc", "padding", `@container md-preview (max-width: ${READING_WIDE_MIN_PX - 1}px)`)!;
    expect(wide).toBe("24px 48px 96px");
    const px = (v: string): number[] => v.split(/\s+/).map((n) => Number.parseInt(n, 10));
    const [nTop, nX] = px(narrow);
    const [wTop, wX] = px(wide);
    expect(narrow).not.toBe(wide);
    expect(nX!).toBeLessThan(wX!);
    expect(nTop!).toBeLessThanOrEqual(wTop!);
  });

  it("gives the table a scroll wrapper instead of scrolling the table itself", () => {
    // The bug: `table{display:block;overflow:auto}` both scrolls *and* squeezes CJK
    // columns to 2–3 glyphs (《01》 图 9 的「构/造」). The wrapper scrolls; the table
    // refuses to shrink below its content.
    expect(decl(".preview-doc .table-scroll", "overflow-x")).toBe("auto");
    expect(decl(".preview-doc table", "min-width")).toBe("max-content");
    expect(decl(".preview-doc table", "display")).not.toBe("block");
    expect(decl(".preview-doc th", "white-space")).toBe("nowrap");
  });

  it("stacks the rows into 列名：值 cards under the stacking width", () => {
    const at = `@container md-preview (max-width: ${TABLE_STACK_MAX_PX - 1}px)`;
    expect(decl(".preview-doc tr", "display", at)).toBe("block");
    // The header row leaves the layout but stays in the accessible tree.
    expect(decl(".preview-doc thead", "position", at)).toBe("absolute");
    expect(decl(".preview-doc thead", "clip-path", at)).toBe("inset(50%)");
    // 「每行显示"列名：值"」 — the label comes from the decorator's data attribute.
    expect(decl(".preview-doc td::before", "content", at)).toBe('attr(data-md-col) "："');
    // Stacked cards have no column to squeeze, so the nowrap that protects the wide
    // table must be released or a long cell would overflow its card.
    expect(decl(".preview-doc td", "white-space", at)).toBe("normal");
    expect(decl(".preview-doc .table-scroll", "overflow-x", at)).toBe("visible");
  });

  it("stops painting h1/h2 like links", () => {
    // 《01》§5.3.5 「标题不再等于链接色；h1/h2 可加 2px accent 左规则」. The heading colour is
    // asserted, not merely absent: the group rule at the top of the sheet must state
    // 「the body colour」, otherwise a future theme could re-tint headings via `inherit`.
    expect(decl(".preview-doc h1", "color")).toBe("var(--fg)");
    expect(decl(".preview-doc h2", "color")).toBe("var(--fg)");
    expect(decl(".preview-doc .mditor-h", "color")).toBe("var(--fg)");
    // The old separator: an underline is a link affordance, and with the shared
    // `margin:1.2em 0 .5em` it also pulled the heading closer to the text below it.
    expect(decl(".preview-doc h1", "border-bottom")).toBeUndefined();
    expect(decl(".preview-doc h2", "border-bottom")).toBeUndefined();
    // 《01》's 2px, not 《02》's 3px: 《02》:121 has no matching CSS in mockups/index.html, so
    // its own precedence rule sends the decision back here — and F-06 separately objects
    // to a 3px accent bar at the text edge reading as a caret sitting in the heading.
    expect(decl(".preview-doc h1", "border-left")).toBe("2px solid var(--accent)");
    expect(decl(".preview-doc h2", "border-left")).toBe("2px solid var(--accent)");
    expect(decl(".preview-doc h1", "padding-left")).toBe("0.4em");
    // A left rule replaces the underline, it does not stack on top of one.
    expect(decl(".preview-doc h3", "border-left")).toBeUndefined();
  });

  it("keeps the active heading a wash, not a竖线", () => {
    // 《01》 F-06's last bullet + §5.2.2 「预览内不画蓝竖线」.
    const active = ".preview-doc .mditor-h.is-active";
    expect(decl(active, "box-shadow")).toBeUndefined();
    expect(decl(active, "border-left")).toBeUndefined();
    expect(decl(active, "background")).toContain("color-mix");
  });

  it("never reintroduces the F-06 complaints", () => {
    expect(PREVIEW_CSS).not.toMatch(/border-bottom:\s*1px solid var\(--border\);\s*\n\s*padding-bottom/);
    // A heading must not be painted with the link token anywhere in this sheet.
    expect(PREVIEW_CSS).not.toMatch(/h[1-6][^}]*color:\s*var\(--syn-link\)/s);
  });
});

/* ------------------------------------------------------------------ */
/* 3. C-01 — 垂直节奏单一真源（《04》§5.1），两边文本互为镜像        */
/* ------------------------------------------------------------------ */

describe("C-01 vertical rhythm ships as one source, mirrored twice", () => {
  it("preview.css mirrors the four rhythm constants as literals", () => {
    // The stylesheet cannot import readingLayout.ts (`@container` rejects var()),
    // so it repeats the numbers and the mirror is proved here by cross-asserting
    // against the constants — not by restating the literals a second time.
    expect(decl(".preview-block + .preview-block", "margin-top")).toBe(`${BLOCK_GAP_EM}em`);
    const headingMargin = decl(".preview-doc h1", "margin")!;
    expect(headingMargin).toBe(`${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em`);
    expect(decl(".preview-doc hr", "margin")).toBe(`${HR_MARGIN_EM}em 0`);
    expect(decl(".preview-doc", "padding")).toBe(
      `${DOC_PADDING.top}px ${DOC_PADDING.x}px ${DOC_PADDING.bottom}px`,
    );
  });

  it("h5/h6 grade by colour after the size scale flattens at h4 (C-03)", () => {
    // 《04》§3 C-03: h4 (1.1em) is only 1.6px above the 16px body, so the weakest
    // levels must split by ink — h5 → --fg-dim, h6 → --fg-faint (both tokens are
    // declared in tokens.css/light.css; contrast is pinned in p0-contrast.test.ts).
    expect(decl(".preview-doc h5", "color")).toBe("var(--fg-dim)");
    expect(decl(".preview-doc h6", "color")).toBe("var(--fg-faint)");
  });

  it("the export interpolates the same four constants", () => {
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      expect(css).toContain(`padding:${DOC_PADDING.top}px ${DOC_PADDING.x}px ${DOC_PADDING.bottom}px`);
      expect(css).toContain(`margin:${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em`);
      expect(css).toContain(`margin:0 0 ${BLOCK_GAP_EM}em`);
      expect(css).toContain(`margin:${HR_MARGIN_EM}em 0`);
    }
  });

  it("fails if preview.css and the export drift apart (negative control)", () => {
    // The mirror is proven by reading the value on each side and comparing them —
    // not by re-asserting a literal, which would silently bless a symmetric drift.
    // The same `rules()` reader parses both texts, so the comparison is apples to
    // apples. A change to one copy and not the other fails here.
    const exportRules = (theme: "dark" | "light") => rules(builtinCss(theme));
    const exportDecl = (theme: "dark" | "light", selector: string, prop: string) => {
      const want = norm(selector);
      let found: string | undefined;
      for (const r of exportRules(theme)) {
        if (r.selector !== want) continue;
        if (r.at !== "") continue; // the @media print main{padding:0} is a print-only override, not a drift
        const v = r.props.get(prop);
        if (v !== undefined) found = v;
      }
      return found;
    };
    for (const theme of ["dark", "light"] as const) {
      expect(exportDecl(theme, "main", "padding")).toBe(
        `${DOC_PADDING.top}px ${DOC_PADDING.x}px ${DOC_PADDING.bottom}px`,
      );
      // the comma group is split by the reader, so read one member of the group —
      // the same way the preview side reads `.preview-doc h1` for its margin.
      expect(exportDecl(theme, "h1", "margin")).toBe(
        `${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em`,
      );
      expect(exportDecl(theme, "p", "margin")).toBe(`0 0 ${BLOCK_GAP_EM}em`);
      expect(exportDecl(theme, "hr", "margin")).toBe(`${HR_MARGIN_EM}em 0`);
    }
    const previewValues = {
      headingMargin: decl(".preview-doc h1", "margin")!,
      hrMargin: decl(".preview-doc hr", "margin")!,
      blockGap: decl(".preview-block + .preview-block", "margin-top")!,
      docPadding: decl(".preview-doc", "padding")!,
    };
    const exportValues = {
      headingMargin: exportDecl("light", "h1", "margin")!,
      hrMargin: exportDecl("light", "hr", "margin")!,
      blockGap: exportDecl("light", "p", "margin")!,
      docPadding: exportDecl("light", "main", "padding")!,
    };
    expect(previewValues.headingMargin).toBe(exportValues.headingMargin);
    expect(previewValues.hrMargin).toBe(exportValues.hrMargin);
    // block gap: the preview states `margin-top: <gap>` and the export states
    // `margin: 0 0 <gap>` — different declaration shapes (one axis vs the shorthand),
    // so the *figure* (the last token of the export value) is what must not drift.
    expect(previewValues.blockGap).toBe(exportValues.blockGap.split(" ").pop());
    expect(previewValues.docPadding).toBe(exportValues.docPadding);
  });
});

/* ------------------------------------------------------------------ */
/* 4. the exported single file agrees with the app                     */
/* ------------------------------------------------------------------ */

describe("F-06 measure reaches the exported document", () => {
  it("exports the same 40em measure", () => {
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      expect(css).toContain(`main{max-width:${READING_MEASURE_EM}em;margin:0 auto`);
      // Self-contained, as FR-pv-06 requires.
      expect(css).not.toMatch(/@import|https?:/);
    }
  });

  it("exports headings with the accent left rule, not an underline", () => {
    const css = builtinCss("light");
    expect(css).toContain("h1{font-size:1.9em;margin-top:0;border-left:2px solid");
    expect(css).not.toMatch(/h[12]\{[^}]*border-bottom/);
    // 「标题不再等于链接色」: the heading colour is the body colour token value, not the link's.
    expect(css).toMatch(/h1,h2,h3,h4,h5,h6\{[^}]*color:#24292f/);
  });

  it("keeps exported table cells from stacking CJK glyphs", () => {
    // The export has no `.table-scroll` wrapper (it is a preview-DOM decoration), so
    // nowrap is what protects a `<table>` that still scrolls as a block.
    expect(builtinCss("light")).toMatch(/th,td\{[^}]*white-space:nowrap/);
  });
});
