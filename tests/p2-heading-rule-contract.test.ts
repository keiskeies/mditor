/**
 * F-16 标题规则 contract (《01》 §3.2 F-16「建立 MDitor 品牌层：字标、单一强调色、**标题规则**、
 * 空状态插画」、§5.3.5、§6.3、《02》 画板 3 「标题语义」).
 *
 * The brand's heading signature is three things: the body ink, a weight, and — on h1/h2
 * only — a short accent rule at the left edge. It exists because of F-06's original
 * symptom (《01》 §3.2 「标题使用与链接相同的蓝色，h1/h2 又有下边框，"标题"读起来像超链接」):
 * a heading must read as *a place in a document*, not as something clickable.
 *
 * What was actually broken here is narrower than the symptom, and invisible in the same
 * way F-01 was: the rule existed on all three surfaces, but its own two figures — `2px`
 * and the indent — were written as independent literals, and the exported sheet spelled
 * the identical number a third way (`.4em`). Nothing rendered wrong until someone changed
 * one of them; 裁决 19 says a layout number lives in TypeScript, so both are published
 * from `readingLayout.ts` now and this file proves the mirror.
 *
 * Also stated here, as an assertion rather than a comment, is the documents' disagreement
 * about heading *colour*. 《00》 §6.4 still describes the live heading as 「行内联字号 1.6em
 * 加粗 accent 色」; 《01》 §5.3.5 「标题不再等于链接色」 and 《02》:106 「不再使用链接蓝」 are the
 * later ruling. The reconciliation is that accent survives as the **rule**, never as the
 * **ink** — which is exactly what "accent 色" cannot mean on a surface whose link colour is
 * a different token. See 《01》 §5.3.5 rows 标题/链接.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  HEADING_RULE_INDENT_EM,
  HEADING_RULE_PX,
  HEADING_SCALE_EM,
  HEADING_WEIGHT,
} from "../src/preview/readingLayout.js";
import { builtinCss } from "../src/fs/exportHtmlModel.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const PREVIEW_CSS = read("../src/preview/preview.css");
const LIVE_TS = read("../src/editor/livePreview.ts");
const MODEL_TS = read("../src/fs/exportHtmlModel.ts");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC00 = read("../docs/design/00-设计需求文档.md");
const DOC02 = read("../docs/design/02-页面设计稿.md");

/* ------------------------------------------------------------------ */
/* the documents' own numbers, parsed rather than restated             */
/* ------------------------------------------------------------------ */

const L01 = DOC01.split(/\r\n|\n/);

/** §5.3.5 「| 标题 | `--fg` + 600 | `--fg` + 600 | …h1/h2 可加 2px accent 左规则 |」 */
function semanticRow(element: string): string {
  const line = L01.find((l) => l.startsWith(`| ${element} |`));
  if (!line) throw new Error(`《01》§5.3.5 no longer has a 「${element}」 row`);
  return line;
}

const HEADING_ROW = semanticRow("标题");
const LINK_ROW = semanticRow("链接");

/** The 说明 cell (4th), where the two figures live. */
const headingNote = HEADING_ROW.split("|").slice(1, -1).map((c) => c.trim())[3] ?? "";

const docRulePx = Number(/(\d+)px\s+accent/.exec(headingNote)?.[1] ?? NaN);

/** 《00》 §6.4 row 1 — the live-mode heading, which is where the size ladder is normative. */
function doc00Row(element: string): string {
  const line = DOC00.split(/\r\n|\n/).find((l) => l.startsWith(`| \`${element}\` |`));
  if (!line) throw new Error(`《00》 §6.4 no longer has a 「${element}」 row`);
  return line;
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

/** Every base-level `.preview-doc hN` that carries an accent left rule. */
function previewRuledLevels(): string[] {
  return ALL_RULES.filter(
    (r) => r.at === "" && /^\.preview-doc h[1-6]$/.test(r.selector) && (r.props.get("border-left") ?? "").includes("accent"),
  )
    .map((r) => r.selector.slice(-1))
    .sort();
}

/** The live theme's heading rules, keyed by level: `.cm-line.md-live-h1` → body. */
function liveHeadingRules(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of LIVE_TS.matchAll(/"\.cm-line\.md-live-h([1-6])":\s*\{([^}]*)\}/g)) out.set(m[1]!, m[2]!);
  return out;
}

/* ------------------------------------------------------------------ */
/* WCAG contrast, read for the export's own muted ink, not for tokens  */
/* ------------------------------------------------------------------ */

/** sRGB channel → linear (WCAG 2.x). The export has no theme layer, so its h6
 * muted ink is a flat GitHub-tone hex interpolated by builtinCss(); its
 * contrast against the exported background is measured here. Token contrast is
 * tests/p0-contrast.test.ts's job — that suite reads the tokens' own surfaces. */
function lin(c: string): number {
  const n = parseInt(c, 16) / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

const luminance = (hex: string): number =>
  0.2126 * lin(hex.slice(1, 3)) + 0.7152 * lin(hex.slice(3, 5)) + 0.0722 * lin(hex.slice(5, 7));

const contrast = (fg: string, bg: string): number =>
  (Math.max(luminance(fg), luminance(bg)) + 0.05) / (Math.min(luminance(fg), luminance(bg)) + 0.05);

/** h6's `color` as emitted by builtinCss() — the ink the AA floor is read on. */
const mutedOf = (css: string) => /h6\{font-size:1em;color:(#[0-9a-f]{6})\}/.exec(css)?.[1] ?? "";

/** the exported `body` background — the surface that ink is actually read on. */
const bgOf = (css: string) => /body\{[^}]*?background:(#[0-9a-f]{6})/.exec(css)?.[1] ?? "";

/* ------------------------------------------------------------------ */
/* 1. the rule's numbers are published, not restated                   */
/* ------------------------------------------------------------------ */

describe("标题规则的度量只有一份 (裁决 19)", () => {
  it("is 《01》§5.3.5 的 2px, not 《02》 的 3px", () => {
    expect(docRulePx).toBe(2);
    expect(HEADING_RULE_PX).toBe(docRulePx);
    // 《02》:121 「预览 H1 | 26px + 左侧 3px accent 规则」 — the mockup states no CSS of its
    // own, so its precedence rule sends the number back to 《01》. Pinned so the difference
    // stays a recorded decision rather than an accident someone "fixes" toward the mockup.
    expect(DOC02).toMatch(/左侧 3px accent 规则/);
    expect(HEADING_RULE_PX).not.toBe(3);
    // 《02》:121 states a fixed 「26px」 for the mockup's own h1, which is not a second
    // normative figure: every surface declares headings in `em`, so the size follows the
    // reader's A−/A+ scale rather than a painted pixel count. Asserting "no px heading size
    // anywhere" is the honest version of "the mockup number is a measurement".
    for (const [name, css] of [["preview.css", PREVIEW_CSS], ["export", builtinCss("dark") + builtinCss("light")]] as const) {
      expect(css, `${name} pins a heading to pixels`).not.toMatch(/h[1-6][^{}]{0,40}\{[^}]*font-size:[^;}]*px/);
    }
  });

  it("publishes the indent 《01》 does not state, so the two surfaces cannot spell it apart", () => {
    // The document fixes the rule's width but not its gutter. That is what drifted: the
    // preview wrote `0.4em` and the export wrote `.4em` — the same value, so no test could
    // fail, until one of them was edited.
    expect(HEADING_RULE_INDENT_EM).toBe(0.4);
    expect(String(HEADING_RULE_INDENT_EM)).toMatch(/^0\./);
  });

  it("preview.css mirrors both figures as literals it must keep in step", () => {
    // `@container` rejects `var()` in its condition and the preview sheet is not generated,
    // so the sheet repeats the numbers (same arrangement as READING_MEASURE_EM) and the
    // mirror is proved by reading the text.
    expect(decl(".preview-doc h1", "border-left")).toBe(`${HEADING_RULE_PX}px solid var(--accent)`);
    expect(decl(".preview-doc h2", "border-left")).toBe(`${HEADING_RULE_PX}px solid var(--accent)`);
    expect(decl(".preview-doc h1", "padding-left")).toBe(`${HEADING_RULE_INDENT_EM}em`);
    expect(decl(".preview-doc h2", "padding-left")).toBe(`${HEADING_RULE_INDENT_EM}em`);
  });

  it("the exported sheet renders byte-identical figures", () => {
    // The export is string-interpolated, so this is the interpolation's *output*: it must
    // agree with the app sheet character for character, `.4em` would not have.
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      expect(css).toContain(`border-left:${HEADING_RULE_PX}px solid`);
      expect(css).toContain(`padding-left:${HEADING_RULE_INDENT_EM}em`);
      expect(css).not.toMatch(/padding-left:\.\d+em/);
    }
    // and the sheet builds them from the constants, not from a literal that can drift
    const fn = MODEL_TS.slice(MODEL_TS.indexOf("export function builtinCss"));
    expect(fn).toContain("${HEADING_RULE_PX}");
    expect(fn).toContain("${HEADING_RULE_INDENT_EM}");
    expect(MODEL_TS).toContain("HEADING_RULE_PX,");
    expect(MODEL_TS).toMatch(/border-left:\$\{HEADING_RULE_PX\}px/);
    expect(MODEL_TS).not.toMatch(/border-left:2px/);
  });
});

/* ------------------------------------------------------------------ */
/* 2. the rule is on h1/h2 and nowhere else                            */
/* ------------------------------------------------------------------ */

describe("强调规则只标 h1/h2", () => {
  it("marks exactly two levels in the preview", () => {
    expect(previewRuledLevels()).toEqual(["1", "2"]);
    for (const level of ["3", "4", "5", "6"]) {
      expect(decl(`.preview-doc h${level}`, "border-left"), `h${level} grew a rule`).toBeUndefined();
    }
    // Four stacked bars is a rail, not an emphasis — and 《01》§5.2.2 separately forbids a
    // 竖线 in the preview, so the sync-highlight may not add a third one either.
    expect(decl(".preview-doc .mditor-h.is-active", "border-left")).toBeUndefined();
  });

  it("marks exactly two headings in the exported file", () => {
    const css = builtinCss("light");
    const ruled = Array.from(css.matchAll(/(h[1-6])\{([^}]*)\}/g))
      .filter((m) => (m[2] ?? "").includes("border-left"))
      .map((m) => m[1]!);
    expect(ruled).toEqual(["h1", "h2"]);
  });

  it("leaves the live surface no rule at all", () => {
    // 《00》 §6.4 gives the live heading an inline size, not a margin decoration, and
    // 《01》 §5.2.3 pins live to the CodeMirror grid: a line-decoration border-left shifts
    // the text off the caret column that every other line still sits on.
    const live = liveHeadingRules();
    expect([...live.keys()].sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
    for (const [level, body] of live) {
      expect(body, `live h${level} grew a border`).not.toMatch(/borderLeft|paddingLeft/);
    }
  });

  it("keeps the live emphasis where 《00》 §6.4 puts it: size + weight + a faded marker", () => {
    const live = liveHeadingRules();
    // 《00》 §6.4 row 1 is the normative ladder for live, and it is *not* 《01》's preview
    // ladder (1.6/1.4 vs 1.9/1.5) — live text is monospaced and wider, so a smaller step
    // keeps the biggest line inside the same pane width. Both ladders are pinned; neither
    // may be "unified" onto the other.
    const docLadder = doc00Row("# H1")
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim())[1]!;
    const sizes = Array.from(docLadder.matchAll(/(\d+(?:\.\d+)?)em/g), (m) => Number(m[1]));
    // H5/H6 share the last entry, so the document's five figures are six levels.
    expect(sizes).toEqual([1.6, 1.4, 1.25, 1.1, 1]);
    const ladder = [...sizes.slice(0, 4), sizes[4]!, sizes[4]!];
    for (const [level, size] of ladder.entries()) {
      const body = live.get(String(level + 1)) ?? "";
      expect(body, `live h${level + 1} drifted from 《00》 §6.4`).toContain(`fontSize: "${size}em"`);
      expect(body).toContain('fontWeight: "700"');
    }
    // `#` 以淡化色显示 — the marker keeps the line editable-looking without competing with
    // the text it announces.
    expect(LIVE_TS).toMatch(/"\.md-live-mark":\s*\{\s*opacity:/);
  });
});

/* ------------------------------------------------------------------ */
/* 3. accent is a rule, never heading ink                              */
/* ------------------------------------------------------------------ */

describe("标题墨色不是强调色 (《01》§5.3.5 覆盖《00》§6.4「accent 色」)", () => {
  it("states the conflict in the documents it belongs to", () => {
    // 《00》 §6.4 row 1 still says 「加粗 accent 色」 for the live heading, and 《00》 §6.4 row 1
    // also says 「H5/H6 1em+强调色」. 《01》 §5.3.5 is the later ruling: the heading is `--fg`
    // + 600 and the 说明 column says so in as many words.
    expect(doc00Row("# H1")).toContain("accent 色");
    expect(headingNote).toContain("标题不再等于链接色");
    expect(HEADING_ROW).toContain("`--fg`");
    expect(HEADING_ROW).toContain(String(HEADING_WEIGHT));
    // 《01》 keeps links on their own token, which is what makes 「accent 色」 for a heading
    // ambiguous rather than informative: heading and link must not answer to one colour.
    expect(LINK_ROW).toContain("`--syn-link`");
  });

  it("paints no preview heading with the accent or the link token", () => {
    for (const level of ["1", "2", "3", "4", "5", "6"]) {
      const color = decl(`.preview-doc h${level}`, "color") ?? decl(".preview-doc .mditor-h", "color");
      expect(color, `h${level} has no declared heading colour`).toBeTruthy();
      expect(color, `h${level} is painted with the emphasis hue`).not.toMatch(/--accent|--syn-link|--syn-heading/);
    }
    expect(decl(".preview-doc .mditor-h", "color")).toBe("var(--fg)");
    // C-03（《04》§3/§5.1）：h5/h6 在字号压平后用颜色继续分级——h6 从 --fg-dim 再降一级
    // 到 --fg-faint，与 h5 保持可辨差；对比度由 p0-contrast.test.ts 同族断言（暗 4.88、
    // 亮 4.55，均 ≥ AA）。
    expect(decl(".preview-doc h6", "color")).toBe("var(--fg-faint)");
    expect(decl(".preview-doc h5", "color")).toBe("var(--fg-dim)");
  });

  it("paints no exported heading with the accent constant", () => {
    const pairs = Array.from(
      MODEL_TS.matchAll(/const (\w+) = dark \? "(#[0-9a-f]{6})" : "(#[0-9a-f]{6})"/g),
      (m) => ({ name: m[1]!, dark: m[2]!, light: m[3]! }),
    );
    const accent = pairs.find((p) => p.name === "accent")!;
    const fg = pairs.find((p) => p.name === "fg")!;
    for (const css of [builtinCss("dark"), builtinCss("light")]) {
      const group = /h1,h2,h3,h4,h5,h6\{([^}]*)\}/.exec(css)?.[1] ?? "";
      expect(group).toContain(`color:${css.includes("color-scheme:dark") ? fg.dark : fg.light}`);
      expect(group).not.toContain(accent.dark);
      expect(group).not.toContain(accent.light);
    }
  });

  it("grades the weakest exported headings with the theme's own ink, not a new hex (C-03)", () => {
    // C-03（《04》§3/§5.1）: the preview splits h5 → --fg-dim and h6 → --fg-faint; the
    // export has no theme layer to inherit tokens from, so it dims only the single
    // weakest step (h6) with its own flat `muted` ink — no export-local colour beyond
    // the two audited palettes, which is why h5 carries no extra colour of its own.
    const dark = builtinCss("dark");
    const light = builtinCss("light");
    expect(light).toMatch(/h6\{font-size:1em;color:#6e7781\}/);
    expect(dark).toMatch(/h6\{font-size:1em;color:#8b949e\}/);
    expect(light).toMatch(/h5\{font-size:1em\}/);
    expect(dark).toMatch(/h5\{font-size:1em\}/);
    // the exported muted ink is not the theme's ink nor an invented colour: it is
    // builtinCss()'s own flat GitHub-tone muted hex, one per theme (dark #8b949e,
    // light #6e7781), because the export has no token layer to inherit from. The
    // light value coincides with light.css's --fg-faint, but that is template-against-
    // token coincidence, not a shared pipeline — semantics are independent. Contrast
    // is measured on the ink and background the export actually emits, both floors
    // ≥ AA 4.5 against whatever the template's flat muted tones are.
    expect(contrast(mutedOf(light), bgOf(light))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mutedOf(dark), bgOf(dark))).toBeGreaterThanOrEqual(4.5);
  });

  it("paints no live heading with the accent or a syntax token", () => {
    // This is the surface 《00》 §6.4 literally calls 「accent 色」, so it is the one that has
    // to be asserted rather than assumed. Source mode keeps its heading *hue* (`--syn-heading`)
    // — that is a different mode, pinned in tests/p1-reading-type-contract.test.ts.
    for (const [level, body] of liveHeadingRules()) {
      expect(body, `live h${level} reads the emphasis hue`).not.toMatch(/--accent|--syn-/);
      expect(body).toMatch(/--fg(-dim)?,/);
    }
  });
});
