/**
 * Token integrity (优化设计文档 §6.1 "令牌完整性", F-01 / F-15 / 技术债 1–2).
 *
 * These tests assert against the *source text* of the theme files, the component CSS
 * and the CodeMirror theme factories. That is deliberate: vitest runs with
 * `css: false`, which empties imported stylesheets, so the only way to see what a
 * component actually references is to read the file. The failure being guarded
 * against — an unresolved `var()` invalidating one declaration — is exactly the kind
 * that stays invisible until a human looks at a screenshot; F-01 shipped that way.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SEMANTIC_TOKENS,
  SEMANTIC_GROUPS,
  PRIMITIVES,
  RUNTIME_TOKENS,
  LOCAL_LAYOUT_TOKENS,
  FORBIDDEN_TOKENS,
  THEME_INVARIANT_SEMANTIC,
} from "../src/theme/tokenContract";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const TOKENS_CSS = read("../src/theme/tokens.css");
const LIGHT_CSS = read("../src/theme/light.css");
const DARK_CSS = read("../src/theme/dark.css");
const HLJS_CSS = read("../src/theme/hljs.css");
const APP_CSS = read("../src/app.css");
const PREVIEW_CSS = read("../src/preview/preview.css");
const CM_THEME_TS = read("../src/editor/cmTheme.ts");
const LIVE_PREVIEW_TS = read("../src/editor/livePreview.ts");
const settingsRaw = read("../src/app/settings.ts");
const minimapRaw = read("../src/editor/Minimap.tsx");
const outlineGeomRaw = read("../src/panels/outlineGeometry.ts");
const welcomeLayoutRaw = read("../src/app/welcomeLayout.ts");
const settingsLayoutRaw = read("../src/app/settingsLayout.ts");
const mobileLayoutRaw = read("../src/panels/mobileLayout.ts");
const paletteRaw = read("../src/panels/commandPalette.tsx");
const previewPaneRaw = read("../src/preview/PreviewPane.tsx");

/** `:root { … }` blocks only — comments are stripped so a token named in prose
 *  (or a commented-out rule) cannot masquerade as a definition. */
function declaredIn(css: string): Set<string> {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Set<string>();
  for (const m of body.matchAll(/(--[a-z][a-z0-9-]*)\s*:/g)) out.add(m[1]!);
  return out;
}

const DARK = declaredIn(TOKENS_CSS);
const LIGHT = declaredIn(LIGHT_CSS);

/** Strips comments and string-free region so a `var(--x)` mentioned in a comment
 *  is not counted as a consumer. */
function consumedIn(src: string, ts = false): Set<string> {
  const body = ts ? src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "") : src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Set<string>();
  for (const m of body.matchAll(/var\((--[a-z][a-z0-9-]*)/g)) out.add(m[1]!);
  return out;
}

const CSS_CONSUMERS: [name: string, tokens: Set<string>][] = [
  ["src/app.css", consumedIn(APP_CSS)],
  ["src/preview/preview.css", consumedIn(PREVIEW_CSS)],
  ["src/theme/hljs.css", consumedIn(HLJS_CSS)],
  ["src/editor/cmTheme.ts", consumedIn(CM_THEME_TS, true)],
  ["src/editor/livePreview.ts", consumedIn(LIVE_PREVIEW_TS, true)],
];

const ALL_CONSUMED = new Set<string>(CSS_CONSUMERS.flatMap(([, s]) => [...s]));

/**
 * What a consumer may reference: the theme layer, what a component publishes at
 * runtime, and the layout constants app.css declares for itself.
 */
const RESOLVABLE = new Set<string>([...DARK, ...RUNTIME_TOKENS, ...LOCAL_LAYOUT_TOKENS]);

describe("token contract: both themes declare the same semantic layer", () => {
  it.each(Object.entries(SEMANTIC_GROUPS))("%s group is non-empty", (_group, list) => {
    expect(list.length).toBeGreaterThan(0);
  });

  it("declares every semantic token in dark (tokens.css :root)", () => {
    const missing = SEMANTIC_TOKENS.filter((t) => !DARK.has(t));
    expect(missing, "tokens.css is missing: " + missing.join(", ")).toEqual([]);
  });

  it("declares every semantic token in light", () => {
    const missing = SEMANTIC_TOKENS.filter((t) => !LIGHT.has(t));
    expect(missing, "light.css is missing: " + missing.join(", ")).toEqual([]);
  });

  it("dark and light declare exactly the same semantic keys", () => {
    const darkSemantic = SEMANTIC_TOKENS.filter((t) => DARK.has(t)).sort();
    const lightSemantic = [...LIGHT].filter((t) => SEMANTIC_TOKENS.includes(t)).sort();
    expect(lightSemantic).toEqual(darkSemantic);
  });

  it("gives every semantic token a distinct value between the two themes", () => {
    // A token identical in both themes is a forgotten override — the palette looks
    // half-switched, which is how the old light theme ended up with white-on-white.
    const value = (css: string, name: string) => {
      const m = css.match(new RegExp("(?:^|\\n)\\s*" + name + "\\s*:\\s*([^;]+);"));
      return m?.[1]?.trim();
    };
    const same = SEMANTIC_TOKENS.filter((t) => {
      if (THEME_INVARIANT_SEMANTIC.includes(t)) return false;
      const d = value(TOKENS_CSS, t);
      const l = value(LIGHT_CSS, t);
      return d !== undefined && d === l;
    });
    expect(same, "same value in dark and light: " + same.join(", ")).toEqual([]);
  });

  it("keeps primitives theme-invariant (light.css overrides the semantic layer only)", () => {
    const restyled = PRIMITIVES.filter((t) => LIGHT.has(t));
    expect(restyled, "light.css must not override: " + restyled.join(", ")).toEqual([]);
    const missing = PRIMITIVES.filter((t) => !DARK.has(t));
    expect(missing, "tokens.css is missing: " + missing.join(", ")).toEqual([]);
  });

  it("never re-declares a runtime token inside a theme file", () => {
    // A theme entry for these is dead weight at best and a race with the runtime
    // writer at worst (settings.ts owns --ed-*, the panels own their geometry).
    const clash = RUNTIME_TOKENS.filter((t) => LIGHT.has(t));
    expect(clash, "light.css overrides runtime tokens: " + clash.join(", ")).toEqual([]);
  });
});

describe("token contract: no consumer references an undeclared token", () => {
  it.each(CSS_CONSUMERS.map(([name, set]) => [name, [...set]] as const))(
    "%s resolves every var() it uses",
    (_name, list) => {
      const unresolved = list.filter((t) => !RESOLVABLE.has(t));
      expect(
        unresolved,
        "undeclared tokens (F-01 class of bug): " + unresolved.join(", "),
      ).toEqual([]);
    },
  );

  it("no consumer uses the bare --bg token", () => {
    for (const [name, set] of CSS_CONSUMERS) {
      const hits = FORBIDDEN_TOKENS.filter((t) => set.has(t));
      expect(hits, name + " still uses " + hits.join(", ")).toEqual([]);
    }
  });
});

describe("token contract: CodeMirror colours always carry a fallback", () => {
  // This is the precise F-01 mechanism: with no fallback an unresolved var() drops
  // the declaration, and the syntax colour becomes the inherited body colour.
  const SOURCES: [name: string, src: string][] = [
    ["src/editor/cmTheme.ts", CM_THEME_TS],
    ["src/editor/livePreview.ts", LIVE_PREVIEW_TS],
  ];

  it.each(SOURCES)("%s has no var() without a fallback", (name, src) => {
    const body = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    const bare: string[] = [];
    for (const m of body.matchAll(/var\((--[a-z][a-z0-9-]*)([^)]*)\)/g)) {
      if (!m[2]?.trim()) bare.push(m[1]!);
    }
    expect(bare, name + " has fallback-less var(): " + bare.join(", ")).toEqual([]);
  });
});

describe("token contract: syntax layer is single-sourced", () => {
  it("component CSS and CodeMirror reference --syn-*, never the retired --cm-*", () => {
    // --cm-* survived only as an internal alias set; components reading it meant
    // the preview and the editor could disagree about the same token (§5.3.3).
    for (const [name, set] of CSS_CONSUMERS) {
      const legacy = [...set].filter((t) => t.startsWith("--cm-"));
      expect(legacy, name + " still uses legacy tokens: " + legacy.join(", ")).toEqual([]);
    }
  });

  it("drops the retired alias tokens from both themes", () => {
    for (const legacy of ["--cm-url", "--cm-emphasis-marker", "--sel"]) {
      expect(DARK.has(legacy), "tokens.css still declares " + legacy).toBe(false);
      expect(LIGHT.has(legacy), "light.css still declares " + legacy).toBe(false);
    }
  });

  it("defines every markdown syntax role the highlight style paints with", () => {
    const used = consumedIn(CM_THEME_TS, true);
    const markdown = [...used].filter((t) => t.startsWith("--syn-"));
    const missing = markdown.filter((t) => !SEMANTIC_TOKENS.includes(t));
    expect(missing, "cmTheme paints undeclared syntax tokens: " + missing.join(", ")).toEqual([]);
    // F-01 regressed precisely here: the style existed but painted nothing distinct.
    expect(markdown.length >= SEMANTIC_GROUPS.markdown.length - 1).toBe(true);
  });
});

describe("token contract: contrast-critical roles exist as real colours", () => {
  const hex = (css: string, name: string) => {
    const m = css.match(new RegExp("(?:^|\\n)\\s*" + name + "\\s*:\\s*(#[0-9a-fA-F]{3,8})\\s*;"));
    return m?.[1] ?? null;
  };

  it.each(["dark", "light"] as const)("exposes --fg-on-accent as a hex in %s", (theme) => {
    const css = theme === "dark" ? TOKENS_CSS : LIGHT_CSS;
    expect(hex(css, "--fg-on-accent"), theme + " needs a concrete --fg-on-accent").toBeTruthy();
  });

  it("declares every background/ink pair the contrast audit in 附录 A measures", () => {
    const required = [
      "--bg-window", "--bg-editor", "--bg-side", "--bg-tabs", "--bg-activity",
      "--fg", "--fg-dim", "--fg-faint", "--accent", "--fg-on-accent",
    ];
    for (const t of required) {
      expect(hex(TOKENS_CSS, t), "dark " + t + " must be a hex for the audit").toBeTruthy();
      expect(hex(LIGHT_CSS, t), "light " + t + " must be a hex for the audit").toBeTruthy();
    }
  });

  it("keeps dark.css a theme marker rather than a palette (no duplicate values)", () => {
    // tokens.css is dark; a second copy of the palette would be a drift generator.
    expect(declaredIn(DARK_CSS).size).toBeLessThanOrEqual(1);
    expect(DARK_CSS).toContain('data-theme="dark"');
  });
});

describe("token contract: consumers stay honest about what they publish", () => {
  it("every runtime token is actually published somewhere in src", () => {
    // A runtime token nobody publishes is an undeclared token wearing a disguise.
    const publishers = [
      settingsRaw,
      minimapRaw,
      outlineGeomRaw,
      welcomeLayoutRaw,
      settingsLayoutRaw,
      mobileLayoutRaw,
      paletteRaw,
      previewPaneRaw,
      CM_THEME_TS,
    ].join("\n");
    const unclaimed = RUNTIME_TOKENS.filter(
      (t) => !publishers.includes(`"${t}"`) && !publishers.includes(`'${t}'`) && !publishers.includes(t),
    );
    expect(unclaimed, "no publisher for: " + unclaimed.join(", ")).toEqual([]);
  });

  it("declares every local layout token in app.css", () => {
    // The exemption above is only legitimate while app.css really defines them —
    // otherwise it is an undeclared token with a permission slip (F-01).
    const appDeclared = declaredIn(APP_CSS);
    const missing = LOCAL_LAYOUT_TOKENS.filter((t) => !appDeclared.has(t));
    expect(missing, "app.css consumes but never declares: " + missing.join(", ")).toEqual([]);
    const themed = LOCAL_LAYOUT_TOKENS.filter((t) => DARK.has(t) || LIGHT.has(t));
    expect(themed, "layout constants do not belong to a palette: " + themed.join(", ")).toEqual([]);
  });

  it("every consumed token is either theme-declared, runtime-published, or a deliberate default", () => {
    const stray = [...ALL_CONSUMED].filter((t) => !RESOLVABLE.has(t));
    expect(stray, "stray tokens: " + stray.join(", ")).toEqual([]);
  });
});
