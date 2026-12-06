/**
 * F-01 acceptance: source mode must actually paint markdown (§6.1 "编辑器令牌",
 * §7 P0 rows 1–2).
 *
 * `HighlightStyle.define()` turns a spec into a tag matcher, so the original failure
 * — fifteen perfectly-shaped rules pointing at tokens no theme defined — survived
 * compilation, typecheck, and a green test suite. These assertions work on the spec
 * as data (`MD_SYNTAX_SPEC`) crossed with the real theme text, which is the earliest
 * point at which "the heading will be the same colour as the paragraph" is detectable.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tags as t } from "@lezer/highlight";
import { HighlightStyle } from "@codemirror/language";
import { MD_SYNTAX_SPEC, mdSyntaxHighlight, fontTheme, editorTheme } from "../src/editor/cmTheme";
import { tokensFromCss, parseHex, contrastRatio } from "../src/theme/contrastModel";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const DARK = tokensFromCss(read("../src/theme/tokens.css"));
const LIGHT = tokensFromCss(read("../src/theme/light.css"));

interface Rule {
  tag: unknown;
  color?: string;
  [key: string]: unknown;
}

const rules = MD_SYNTAX_SPEC as unknown as Rule[];

/** `var(--syn-heading, #61afef)` → `{ token, fallback }`. */
function splitVar(value: string | undefined): { token: string; fallback: string } | null {
  if (!value) return null;
  const m = /^var\((--[a-z0-9-]+)\s*,\s*(.+)\)$/.exec(value.trim());
  return m ? { token: m[1]!, fallback: m[2]!.trim() } : null;
}

const colored = rules.filter((r) => r.color);

describe("F-01: every markdown role the spec paints resolves to a real token", () => {
  it("paints a colour for each role named in the P0 acceptance row", () => {
    const painted = new Set(rules.filter((r) => r.color).map((r) => r.tag));
    const required: [string, unknown][] = [
      ["标题", t.heading1],
      ["标题 h2", t.heading2],
      ["标题 h3", t.heading3],
      ["加粗", t.strong],
      ["斜体", t.emphasis],
      ["行内代码", t.monospace],
      ["链接", t.link],
      ["引用", t.quote],
      ["列表标记", t.list],
      ["分隔线", t.contentSeparator],
      ["标记/处理指令", t.processingInstruction],
    ];
    const missing = required.filter(([, tag]) => !painted.has(tag)).map(([label]) => label);
    expect(missing, "no colour rule for: " + missing.join(", ")).toEqual([]);
  });

  it("uses a var()+fallback form everywhere", () => {
    const bad = colored.filter((r) => splitVar(r.color) === null);
    expect(bad, "colour is neither var(token, fallback): " + bad.map((b) => b.color).join(", ")).toEqual([]);
  });

  it("every painted token exists in both themes", () => {
    const missing: string[] = [];
    for (const r of colored) {
      const v = splitVar(r.color)!;
      if (!DARK.has(v.token)) missing.push("dark " + v.token);
      if (!LIGHT.has(v.token)) missing.push("light " + v.token);
    }
    expect(missing, "highlight style paints undefined tokens (this is F-01): " + missing.join(", ")).toEqual([]);
  });

  it("keeps each fallback identical to the dark palette value", () => {
    // A fallback that disagrees with the palette is a second hidden theme: it only
    // shows up while a stylesheet is still loading, and then looks like a colour bug.
    const drift: string[] = [];
    for (const r of colored) {
      const v = splitVar(r.color)!;
      const themeValue = DARK.get(v.token);
      if (!themeValue) continue;
      const a = parseHex(v.fallback);
      const b = parseHex(themeValue);
      if (!a || !b) continue; // rgba()/var() fallbacks are not comparable as hex
      if (a.r !== b.r || a.g !== b.g || a.b !== b.b) {
        drift.push(`${v.token}: fallback ${v.fallback} vs palette ${themeValue}`);
      }
    }
    expect(drift, "fallback/palette drift:\n  " + drift.join("\n  ")).toEqual([]);
  });
});

describe("F-01 acceptance: a heading must not read as body text", () => {
  // The measurable form of "源码模式标题/加粗/链接/代码/标记颜色 ≠ 正文".
  const BODY = { dark: DARK.get("--fg")!, light: LIGHT.get("--fg")! };

  for (const themeName of ["dark", "light"] as const) {
    const palette = themeName === "dark" ? DARK : LIGHT;

    it(`no syntax role collapses onto the body colour in ${themeName}`, () => {
      const body = palette.get("--fg")!;
      const same: string[] = [];
      for (const r of colored) {
        const v = splitVar(r.color)!;
        const value = palette.get(v.token);
        if (value && value.toLowerCase() === body.toLowerCase()) same.push(v.token);
      }
      expect(same, `${themeName} roles equal to --fg: ` + same.join(", ")).toEqual([]);
    });

    it(`every syntax role clears AA against the editor surface in ${themeName}`, () => {
      const bg = parseHex(palette.get("--bg-editor")!)!;
      const weak: string[] = [];
      for (const r of colored) {
        const v = splitVar(r.color)!;
        const fg = parseHex(palette.get(v.token) ?? "");
        if (!fg) continue;
        const ratio = contrastRatio(fg, bg);
        if (ratio < 4.5) weak.push(`${v.token}=${round(ratio)}`);
      }
      expect(weak, `${themeName} syntax below 4.5:1: ` + weak.join(", ")).toEqual([]);
    });
  }

  it("gives headings a size or weight cue as well as a colour (§5.3.6)", () => {
    const heads = rules.filter((r) => r.tag === t.heading1 || r.tag === t.heading2 || r.tag === t.heading3);
    expect(heads.length).toBe(3);
    for (const h of heads) {
      const emphasised = Number(String(h.fontWeight ?? 0)) >= 700 && typeof h.fontSize === "string";
      expect(emphasised, "heading needs weight + size, not hue alone").toBe(true);
    }
  });

  it("keeps the body colour itself out of the syntax spec", () => {
    // --fg is the body ink; if a syntax token ever points back at it the role vanishes.
    const tokens = colored.map((r) => splitVar(r.color)!.token);
    expect(tokens).not.toContain("--fg");
  });

  it("BODY constant is a real hex (guards the assertions above)", () => {
    expect(parseHex(BODY.dark)).not.toBeNull();
    expect(parseHex(BODY.light)).not.toBeNull();
  });
});

describe("editor state colours are wired to the --editor-* layer", () => {
  const css = fontTheme(14, 1.5, undefined);
  const chrome = editorTheme;
  const styleText = collectThemeCss(css) + collectThemeCss(chrome);

  it("drives caret/selection/active-line/gutter from editor-state tokens", () => {
    for (const token of [
      "--editor-caret",
      "--editor-selection",
      "--editor-selection-blur",
      "--editor-active-line",
      "--editor-gutter-fg",
    ]) {
      expect(styleText, "fontTheme must consume " + token).toContain(token);
    }
  });

  it("paints search hits from tokens rather than a literal colour", () => {
    expect(styleText).toContain("--editor-search-match");
    expect(styleText).toContain("--editor-search-current");
    // The rule targets the *hit* rules specifically. F-01's second half was
    // `.cm-editor .cm-searchMatch { background: rgba(97,175,239,.25) }` sitting in
    // app.css — a hit colour no theme could change.
    const appCss = read("../src/app.css");
    const hitRule = /\.cm-editor \.cm-searchMatch\s*\{([^}]*)\}/.exec(appCss);
    expect(hitRule, "the in-editor hit rule must still exist").not.toBeNull();
    expect(hitRule![1]!, "hit colour must come from a token").toContain("var(--editor-search-match)");
  });

  it("exposes a mounted selection with an opaque background", () => {
    // The old theme left `.cm-activeLine` at rgba(0,0,0,0) because the token was
    // undefined; assert the declaration survived parsing into the theme spec.
    expect(styleText).toMatch(/\.cm-activeLine[^]*?--editor-active-line/);
    expect(styleText).toMatch(/\.cm-selectionBackground[^]*?--editor-selection-blur/);
  });

  it("the highlight style itself is a usable extension (no throw on mount-time build)", () => {
    expect(mdSyntaxHighlight).toBeInstanceOf(HighlightStyle);
    // `style` is the class-name emitter CodeMirror calls per token span.
    expect(typeof (mdSyntaxHighlight as unknown as { style: unknown }).style).toBe("function");
  });
});

/** `EditorView.theme()` keeps its spec internally; render what we can see of it. */
function collectThemeCss(theme: unknown): string {
  const seen: string[] = [];
  const walk = (value: unknown, depth = 0) => {
    if (depth > 4 || value == null) return;
    if (typeof value === "string" || typeof value === "number") {
      seen.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1);
      return;
    }
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        seen.push(k);
        walk(v, depth + 1);
      }
    }
  };
  walk(theme);
  return seen.join("\n");
}

function round(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}
