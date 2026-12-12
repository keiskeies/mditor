/**
 * F-07 契约 — 一份文档在两个阅读面上是同一种声音（《01》§3.2 F-07 / §5.2.3 / §5.3.2 / §5.3.5）。
 *
 * F-07 的原始症状是「同一份文档在两种阅读态下字形不同，切换时产生明显跳动」。三种模式里只有
 * 两个是阅读面：双栏预览与导出的单文件。直出（live）不是 —— 《01》§5.2.3 明确把正文钉在等宽
 * 网格上（CodeMirror 的光标/选区对齐），并且 §6.3 把「Live 阅读排版实验」连同「光标/选区不跳」
 * 的验收一起放进了 Phase 2。所以本文件同时锁住**两边**：
 *
 *   - 两个阅读面必须共用 §5.3.2 那一行字面量（字体栈）与同一套标题度量；
 *   - 直出必须仍然没有 `font-family` 覆盖，否则实验会在没有 §6.5 回归的情况下偷偷上线。
 *
 * 字体栈是 primitive（与 `--font-ui` / `--font-mono` 同类）：换主题换的是墨色不是字形，
 * `tests/p0-theme-tokens.test.ts` 因此断言 light.css 绝不覆盖它。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  HEADING_MARGIN_BOTTOM_EM,
  HEADING_MARGIN_TOP_EM,
  HEADING_SCALE_EM,
  HEADING_WEIGHT,
  READING_FONT_STACK,
} from "../src/preview/readingLayout.js";
import { builtinCss } from "../src/fs/exportHtmlModel.js";
import { PRIMITIVES } from "../src/theme/tokenContract.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const TOKENS_CSS = read("../src/theme/tokens.css");
const LIGHT_CSS = read("../src/theme/light.css");
const PREVIEW_CSS = read("../src/preview/preview.css");
const LIVE_TS = read("../src/editor/livePreview.ts");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");

const LINES = DOC01.split(/\r\n|\n/);

/** A §5.3.2 typography-table row by its 用途 cell. */
function specRow(usage: string): string {
  const line = LINES.find((l) => l.startsWith(`| ${usage} |`));
  if (!line) throw new Error(`《01》§5.3.2 no longer has a 「${usage}」 row`);
  return line;
}

/** The three backticked cells of a row, in order. */
function cells(row: string): string[] {
  return row
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());
}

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

const ALL_RULES = rules(PREVIEW_CSS);

/** The winning base-level declaration of `prop` for `selector`. */
function decl(selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of ALL_RULES) {
    if (r.selector !== want || r.at !== "") continue;
    const v = r.props.get(prop);
    if (v !== undefined) found = v;
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* 1. the reading stack is the document's, in one place                */
/* ------------------------------------------------------------------ */

describe("F-07 reading font is the document's own stack", () => {
  it("is §5.3.2 「预览正文」 verbatim", () => {
    // The stack is a contract, not a taste call: it is what makes 思源/Noto/YaHei the
    // agreed reading faces, with `system-ui` before the generic `sans-serif` so a
    // machine with none of them still gets a *proportional* face rather than Chrome's
    // default (which is what makes a fallback look like 「跳动」 in the first place).
    const font = cells(specRow("预览正文"))[1] ?? "";
    expect(font).toContain("`");
    expect(font.replace(/`/g, "")).toBe(READING_FONT_STACK);
  });

  it("ships as the --font-read token the preview consumes", () => {
    const declared = new RegExp("--font-read\\s*:\\s*([^;]+);").exec(TOKENS_CSS)?.[1]?.trim();
    expect(declared, "tokens.css must declare --font-read").toBeTruthy();
    expect(declared).toBe(READING_FONT_STACK);
    expect(decl(".preview-doc", "font-family")).toBe("var(--font-read)");
  });

  it("is a primitive: theme-invariant like the other two stacks", () => {
    // A palette switch recolours ink; it must never retypeface prose.
    expect(PRIMITIVES).toContain("--font-read");
    expect(LIGHT_CSS).not.toContain("--font-read");
    expect(READING_FONT_STACK).not.toMatch(/var\(--/); // a stack cannot be defined by another stack
  });

  it("stays distinct from the UI stack it replaced", () => {
    // F-07's complaint is literally 「双栏预览使用 UI 无衬线字体」. If --font-read ever
    // converges on --font-ui the fix is silently undone, and no screenshot test in this
    // repo (`css:false`) would notice.
    const ui = new RegExp("--font-ui\\s*:\\s*([^;]+);").exec(TOKENS_CSS)?.[1]?.trim() ?? "";
    expect(ui).not.toBe(READING_FONT_STACK);
    expect(READING_FONT_STACK).toContain("Source Han Sans SC");
  });
});

/* ------------------------------------------------------------------ */
/* 2. one heading scale, asserted where it is written twice            */
/* ------------------------------------------------------------------ */

describe("F-07 heading scale is one scale", () => {
  it("is §5.3.2 「预览标题」", () => {
    const [, , sizes, weight] = cells(specRow("预览标题"));
    expect(sizes).toContain(`h1 ${HEADING_SCALE_EM.h1}em`);
    expect(sizes).toContain(`h2 ${HEADING_SCALE_EM.h2}em`);
    expect(sizes).toContain(`h3 ${HEADING_SCALE_EM.h3}em`);
    expect(sizes).toContain(`h4 ${HEADING_SCALE_EM.h4}em`);
    expect(weight).toContain(String(HEADING_WEIGHT));
  });

  it("descends monotonically and never drops below the body size", () => {
    const list = Object.values(HEADING_SCALE_EM);
    expect(list[0]).toBeGreaterThan(list[1]!);
    for (let i = 1; i < list.length; i++) expect(list[i]!).toBeLessThanOrEqual(list[i - 1]!);
    // h5/h6 hold the body size and signal level by colour/weight — shrinking body text
    // for the sake of a hierarchy is how a document stops being readable.
    expect(list[list.length - 1]).toBe(1);
    expect(HEADING_WEIGHT).toBe(600);
  });

  it("preview.css mirrors the published scale", () => {
    for (const [tag, size] of Object.entries(HEADING_SCALE_EM)) {
      expect(decl(`.preview-doc ${tag}`, "font-size"), `${tag} drifted from HEADING_SCALE_EM`).toBe(`${size}em`);
    }
    expect(decl(".preview-doc .mditor-h", "font-weight")).toBe(String(HEADING_WEIGHT));
  });

  it("the exported document mirrors the same scale", () => {
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      // C-01（《04》§5.1）: heading margins now come from the same source the preview
      // mirrors, so the export asserts the constants, not a stale literal.
      expect(css).toContain(`h1,h2,h3,h4,h5,h6{line-height:1.3;margin:${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em;font-weight:${HEADING_WEIGHT}`);
      for (const [tag, size] of Object.entries(HEADING_SCALE_EM)) {
        expect(css, `${tag} drifted in the export`).toContain(`${tag}{font-size:${size}em`);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* 3. reading means prose in, code and the mono grid out               */
/* ------------------------------------------------------------------ */

describe("F-07 keeps the exceptions that are not typography drift", () => {
  it("inline and block code stay monospaced in the preview", () => {
    // §5.3.2 「预览代码 | 等宽字体」. Applying the reading face to `code` would be the
    // same class of mistake in the opposite direction.
    expect(decl(".preview-doc code", "font-family")).toBe("var(--font-mono)");
    expect(PREVIEW_CSS).toMatch(/\.preview-doc pre code\s*\{[^}]*font-size:\s*inherit/);
  });

  it("live mode still owns no font-family, so the grid cannot move", () => {
    // 《01》§5.2.3 「正文保持等宽以维持光标网格（CodeMirror 限制）」 + §6.3 puts the live
    // reading-font experiment behind 「仅在确认光标、选区、表格对齐不跳后开启」. Until
    // §6.5 proves that, a `font-family` in the live theme is an unverified experiment
    // shipped to every user — so it is asserted absent, not merely unasserted.
    expect(specRow("预览正文")).not.toContain("等宽");
    for (const m of LIVE_TS.matchAll(/\.cm-line\.md-live-h\d"?\s*:\s*\{([^}]*)\}/g)) {
      expect(m[1], "live heading rule must not set font-family: " + m[1]).not.toMatch(/fontFamily/);
    }
    expect(LIVE_TS).toMatch(/md-live-h1"?\s*:\s*\{\s*fontSize:\s*"1\.6em"/); // live scales by size + weight
  });

  it("source mode keeps its syntax language, including a heading hue", () => {
    // F-07 mentions that the editor's heading blue and the preview's heading are
    // 「同源」 but differ in every other axis. That is deliberate and asymmetric: in the
    // editor a heading is a *thing you are editing* and needs to stand out from the
    // prose around the caret; in the preview it is a *place in a document* and reads as
    // ink + weight (§5.3.5 「标题不再等于链接色」). Unifying the colour would cost one of
    // the two modes its affordance, so the shared contract is the *scale*, not the hue.
    expect(TOKENS_CSS).toMatch(/--syn-heading\s*:/);
    expect(decl(".preview-doc h1", "color")).toBe("var(--fg)");
  });
});

/* ------------------------------------------------------------------ */
/* 4. the exported page reads with the same face as the app            */
/* ------------------------------------------------------------------ */

describe("F-07 reading face reaches the exported document", () => {
  it("bodies the reading stack, still self-contained", () => {
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      // `font:16px/1.7 <stack>` — the §5.3.2 reading size and leading in one shorthand.
      // The body line also carries the C-05 CJK reading declarations
      // (`line-break`/`text-autospace`/`text-wrap`, 《04》§5.3 / 裁决 55) after the
      // shorthand, so the font claim is pinned with a lookahead (`;` = declarations
      // continue; `}` = the shorthand is the last one on the line) rather than by
      // assuming it terminates the body rule.
      expect(css).toMatch(
        new RegExp(`font:16px/1\\.7 ${READING_FONT_STACK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=;|})`),
      );
      expect(css).not.toMatch(/@import|https?:/);
      expect(css).not.toMatch(/url\(/); // FR-pv-06: no font file may be fetched
    }
  });

  it("keeps exported code monospaced", () => {
    expect(builtinCss("light")).toMatch(/code\{font:0\.9em\/1\.5 [^}]*monospace/);
  });
});
