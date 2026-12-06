/**
 * F-05 契约 — 预览工具条的折叠阈值与分组样式（《01》§3.2 F-05 / 《02》artboard 3）。
 *
 * F-05 的原文是算术问题：「窄于 420px 时折叠为图标，窄于 320px 收进 ⋯」。这两个数字决定
 * 的是*哪些控件出现在行里*，不是它们的宽度 —— 标签不可能靠 CSS 搬进另一个元素的弹层，
 * 所以决策必须发生在 TypeScript 里（裁定 19：只在 CSS 里的数字对 vitest 不可见）。
 *
 * 本文件因此读三样东西：
 *   1. 《01》F-05 的 **建议** 行 —— 阈值以文档为准，文档改了就在这里报错；
 *   2. `previewToolbarLayout.ts` 的纯函数 —— 边界值与「未测量」这一支；
 *   3. `preview.css` 里承载分组的规则 —— `css:false` 让组件测试看不到声明，
 *      所以样式契约只能在文本层面证明（运行时 computed style 属于 §6.5 Playwright）。
 *
 * 渲染层面（三个 band 各自渲染出什么、弹层开关）在 tests/p1-preview-toolbar-dom.test.tsx。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  TOOLBAR_LABELS_MIN_PX,
  TOOLBAR_MENU_MAX_PX,
  fontPercent,
  toolbarBand,
} from "../src/preview/previewToolbarLayout.js";
import { PREVIEW_MIN_WIDTH_PX } from "../src/preview/previewLayout.js";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const PREVIEW_CSS = read("../src/preview/preview.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC02 = read("../docs/design/02-页面设计稿.md");

/* ------------------------------------------------------------------ */
/* the document's own numbers, parsed rather than restated             */
/* ------------------------------------------------------------------ */

/** The F-05 section body, up to the next `####` — so a reworded doc fails loudly here. */
const F05_BODY = (() => {
  const lines = DOC01.split(/\r\n|\n/);
  const head = lines.findIndex((l) => l.startsWith("#### F-05"));
  if (head < 0) throw new Error("《01》 no longer has an F-05 heading");
  const rest = lines.slice(head + 1);
  const next = rest.findIndex((l) => /^#{2,4} /.test(l));
  return rest.slice(0, next < 0 ? rest.length : next).join("\n");
})();

/** The sentence that fixes the two thresholds. */
const F05_THRESHOLDS = (() => {
  const line = F05_BODY.split(/\r\n|\n/).find((l) => l.includes("时折叠为图标"));
  if (!line) throw new Error("F-05 no longer states the 420px collapse threshold");
  return line;
})();

const docLabelsMin = Number(/窄于\s*(\d+)px\s*时折叠为图标/.exec(F05_THRESHOLDS)![1]);
const docMenuMax = Number(/窄于\s*(\d+)px\s*收进/.exec(F05_THRESHOLDS)![1]);
/** 《01》§5.1.3 row + 《02》 artboard-3 spec table both state the bar height. */
const docBarHeight = Number(
  (DOC01.split(/\r\n|\n/).find((l) => l.startsWith("| 工具条（预览） |")) ?? "").match(/(\d+)px/)![1],
);

/* ------------------------------------------------------------------ */
/* a small CSS reader (same shape as tests/p0-target-size.test.ts)     */
/* ------------------------------------------------------------------ */

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

function rules(css: string): { selectors: string[]; props: Map<string, string> }[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { selectors: string[]; props: Map<string, string> }[] = [];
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
      if (prelude.startsWith("@media")) out.push(...rules(body));
    } else if (prelude) {
      const props = new Map<string, string>();
      for (const raw of body.split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const p = norm(raw.slice(0, k));
        const v = norm(raw.slice(k + 1));
        if (p && v) props.set(p, v);
      }
      out.push({
        selectors: prelude
          .split(",")
          .map(norm)
          .filter(Boolean),
        props,
      });
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/** The winning declaration of `prop` for an exact selector (cascade order). */
function decl(selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of rules(PREVIEW_CSS)) {
    if (r.selectors.includes(want)) {
      const v = r.props.get(prop);
      if (v !== undefined) found = v;
    }
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* 1. the thresholds come from the document                            */
/* ------------------------------------------------------------------ */

describe("F-05 collapse thresholds are the document's numbers", () => {
  it("matches 《01》 F-05's 420px / 320px", () => {
    expect(docLabelsMin).toBe(420);
    expect(docMenuMax).toBe(320);
    expect(TOOLBAR_LABELS_MIN_PX).toBe(docLabelsMin);
    expect(TOOLBAR_MENU_MAX_PX).toBe(docMenuMax);
  });

  it("collapses the icon row exactly where the pane's split floor is", () => {
    // The toolbar only has to cope with widths the pane can actually be given, and
    // that floor is `previewLayout.ts`'s. If the floor ever moves below the collapse
    // point, the `menu` band would be unreachable — this is the link between them.
    expect(TOOLBAR_MENU_MAX_PX).toBe(PREVIEW_MIN_WIDTH_PX);
  });

  it("maps a measured width onto the three bands, boundaries included", () => {
    expect(toolbarBand(10_000)).toBe("wide");
    expect(toolbarBand(TOOLBAR_LABELS_MIN_PX)).toBe("wide"); // 420 still has labels
    expect(toolbarBand(TOOLBAR_LABELS_MIN_PX - 1)).toBe("icon");
    expect(toolbarBand(TOOLBAR_MENU_MAX_PX)).toBe("icon"); // 320 keeps the icon row
    expect(toolbarBand(TOOLBAR_MENU_MAX_PX - 1)).toBe("menu");
  });

  it("treats an unmeasured width as wide, not as collapsed", () => {
    // jsdom (and a detached node) has no layout, so 0 is "unknown". Collapsing on an
    // unknown would hide controls the user can see in a real browser.
    expect(toolbarBand(0)).toBe("wide");
    expect(toolbarBand(-1)).toBe("wide");
    expect(toolbarBand(Number.NaN)).toBe("wide");
  });

  it("shows the font scale as a whole percentage", () => {
    // 《02》: 「A− / 100% / A+」. The setting is a factor, so 1.1 must not read 1.1.
    expect(fontPercent(1)).toBe(100);
    expect(fontPercent(1.1)).toBe(110);
    expect(fontPercent(0.7)).toBe(70);
    // float noise from the ±0.1 stepping must not leak into the readout
    expect(fontPercent(0.7 + 0.1 + 0.1)).toBe(90);
  });
});

/* ------------------------------------------------------------------ */
/* 2. the stylesheet carries the grouping the band markup points at    */
/* ------------------------------------------------------------------ */

describe("F-05 grouping styles ship in preview.css", () => {
  it("keeps the bar at the §5.1.3 height", () => {
    expect(decl(".preview-pane__bar", "height")).toBe(`${docBarHeight}px`);
    expect(docBarHeight).toBe(32);
  });

  it("keeps the bar's horizontal overflow, because the popup no longer needs it released", () => {
    // The escape hatch used to be `.preview-pane__bar[data-more="open"] { overflow: visible }`,
    // needed while the popup was a child of this scroll container. `.preview-more` is `fixed`
    // now — outside the clipping box — so the hatch is gone, and the B64 scroll has nothing left
    // to contradict it. This asserts the *absence*: a re-added hatch would silently re-clip the
    // row's own controls at the narrowest band.
    expect(decl(".preview-pane__bar", "overflow-x")).toBe("auto");
    expect(decl(".preview-pane__bar", "overflow-y")).toBe("hidden");
    expect(PREVIEW_CSS).not.toMatch(/\[data-more="open"\]/);
  });

  it("makes a group a fixed-size box, so a CJK label can never stack", () => {
    // The regression this pins is B64: flex items shrink by default, and 「跟随滚动」
    // has no break opportunity except between characters.
    expect(decl(".preview-pane__group", "flex")).toBe("0 0 auto");
    expect(decl(".preview-pane__group", "display")).toBe("flex");
    expect(decl(".preview-pane__bar button", "flex")).toBe("0 0 auto");
    expect(decl(".preview-pane__bar button", "white-space")).toBe("nowrap");
  });

  it("draws the tick box that replaces colour-only state (SC 1.4.1)", () => {
    // F-05: 「开关仅用文字变蓝表示开启」. The box needs its own border (it is the whole
    // control in the icon band) and a checked state that is not a colour swap alone.
    expect(decl(".preview-pane__box", "border")).toContain("var(--border-strong)");
    expect(decl(".preview-pane__switch.is-on .preview-pane__box", "background")).toBe("var(--accent)");
    expect(decl(".preview-pane__switch.is-on .preview-pane__box::after", "content")).toBe('""');
    expect(PREVIEW_CSS).toMatch(/\.preview-pane__switch\s*\{[^}]*align-items:\s*center/);
  });

  it("leaves the popup's position to the placement module, not to CSS", () => {
    // `popupPlacement.ts` writes viewport coordinates onto the element, so the sheet states only
    // that the popup floats and how it looks. A `top`/`right` here would be a second authority
    // over where the menu goes, and the two disagree the moment the popup must flip above the ⋯.
    expect(decl(".preview-more", "position")).toBe("fixed");
    expect(decl(".preview-pane__more", "position")).toBeUndefined();
    expect(Number(decl(".preview-more", "z-index"))).toBeGreaterThanOrEqual(40);
    expect(PREVIEW_CSS).not.toMatch(/\.preview-more\s*\{[^}]*\b(top|right|bottom|left):/);
  });
});

/* ------------------------------------------------------------------ */
/* 3. the page design keeps the same story                             */
/* ------------------------------------------------------------------ */

describe("《02》 still describes this toolbar", () => {
  it("groups 字号步进 / 跟随滚动 / 居中 / 更多 and hides the bare counter", () => {
    const line = DOC02.split(/\r\n|\n/).find((l) => l.includes("工具条 32px，分组为"));
    expect(line ?? "").toBeTruthy();
    expect(line).toContain("字号步进");
    expect(line).toContain("更多");
    expect(line).toContain("`0/21` 内部指标不再裸露");
    // The switch must not be colour-only there either.
    expect(DOC02).toContain("勾选框形状 + 文本，避免只靠颜色");
  });
});
