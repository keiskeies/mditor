/**
 * F-16 品牌层 contract (《01》 §3.2 F-16「建立 MDitor 品牌层：字标、单一强调色、标题规则、
 * 空状态插画」、§6.3、§7 验收「品牌字标与空状态视觉统一」).
 *
 * Two diseases, both invisible to TypeScript and to `css: false` vitest:
 *
 *  1. **The brand was whatever each file decided today.** Welcome drew a literal `M` next
 *     to `t("welcome.title")`, the status bar printed the literal `MDitor`, and 关于 passed
 *     the literal to the host dialog — three sources, so the wordmark could (and did) drift
 *     in size and spelling per surface. `BRAND_NAME` is the one source now; this file fails
 *     the moment a second copy of the name reappears in a panel.
 *
 *  2. **There were two emphasis colours.** `--accent-2` was byte-identical to `--success` in
 *     *both* themes, so 「单一强调色」 was a sentence about a palette with a duplicate in it.
 *     A retired token has to stay retired: re-declaring it in one theme only would also be
 *     the exact shape of the F-01 class of bug (a `var()` that resolves in dark and not in
 *     light, or vice versa).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SEMANTIC_GROUPS, SEMANTIC_TOKENS } from "../src/theme/tokenContract";
import { BRAND_GLYPH, BRAND_NAME } from "../src/app/brand";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const TOKENS_CSS = read("../src/theme/tokens.css");
const LIGHT_CSS = read("../src/theme/light.css");
const APP_CSS = read("../src/app.css");
const EXPORT_TS = read("../src/fs/exportHtmlModel.ts");
const I18N_TS = read("../src/i18n/index.ts");
const BRANDMARK_TSX = read("../src/panels/BrandMark.tsx");
const WELCOME_TSX = read("../src/panels/welcome.tsx");
const STATUSBAR_TSX = read("../src/panels/statusbar.tsx");

/** Declarations outside comments — a token named in prose is not a definition. */
function declaredIn(css: string): Set<string> {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return new Set(Array.from(body.matchAll(/(--[a-z][a-z0-9-]*)\s*:/g), (m) => m[1]!));
}

function consumedIn(src: string): Set<string> {
  const body = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return new Set(Array.from(body.matchAll(/var\((--[a-z][a-z0-9-]*)/g), (m) => m[1]!));
}

function rule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[2]?.replace(/\s+/g, " ").trim() ?? "";
}

/** Every `.x { … }` block whose *last* compound is this class, so a nested rule counts. */
function blocksFor(css: string, cls: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const last = sel.split(/[\s>]+/).filter(Boolean).pop() ?? "";
      if (last.replace(/^\./, "").replace(/:[a-z-]+(\(.*)?$/, "") === cls) {
        out.push(`${sel} { ${(m[2] ?? "").replace(/\s+/g, " ").trim()} }`);
      }
    }
  }
  return out;
}

const DARK = declaredIn(TOKENS_CSS);
const LIGHT = declaredIn(LIGHT_CSS);

describe("单一强调色 (《01》 F-16)", () => {
  it("retires --accent-2 from the contract, both themes and every consumer", () => {
    expect(SEMANTIC_TOKENS).not.toContain("--accent-2");
    expect([...SEMANTIC_GROUPS.status]).not.toContain("--accent-2");
    expect(DARK.has("--accent-2"), "tokens.css still declares it").toBe(false);
    expect(LIGHT.has("--accent-2"), "light.css still declares it").toBe(false);
    for (const [name, src] of [["src/app.css", APP_CSS], ["src/fs/exportHtmlModel.ts", EXPORT_TS]] as const) {
      expect(consumedIn(src).has("--accent-2"), `${name} still reads it`).toBe(false);
    }
  });

  it("leaves exactly one --accent declaration per theme file", () => {
    // Two accents is the disease; a theme that grows a second `--accent*` shortcut is the
    // same bug wearing a new name, and no `var()` check would notice.
    for (const [name, css] of [["tokens.css", TOKENS_CSS], ["light.css", LIGHT_CSS]] as const) {
      const accents = [...declaredIn(css)].filter((t) => t.startsWith("--accent"));
      expect(accents, `${name} emphasis tokens`).toEqual(["--accent"]);
    }
  });

  it("routes the two former --accent-2 consumers to what they actually mean", () => {
    // A success toast is a status, so it takes the status colour. The primary CTA is
    // emphasis, so it stays on --accent and only brightens — the house idiom
    // (`.dirtyask__btn--go:hover`) rather than a hue hop.
    expect(rule(APP_CSS, ".toast--success")).toContain("var(--success)");
    const hover = rule(APP_CSS, ".welcome__btn--primary:hover");
    expect(hover, ".welcome__btn--primary:hover is gone").not.toBe("");
    expect(hover).not.toMatch(/--(success|warn|error|accent-2)/);
    expect(hover).toMatch(/filter:\s*brightness\(1\.08\)/);
    // and the base button is still the accent-filled one 《02》 artboard 1 asks for
    expect(rule(APP_CSS, ".welcome__btn--primary")).toContain("background: var(--accent)");
  });

  it("keeps the exported document to one accent too", () => {
    // The exported HTML is the same brand at reading width; a second emphasis hue there
    // would re-import the duplicate through a door no stylesheet test watches. Every
    // colour in this stylesheet is a `const x = dark ? … : …`, so enumerate them and ask
    // which ones carry the accent pair — the one thing that must appear once.
    const pairs = Array.from(
      EXPORT_TS.matchAll(/const (\w+) = dark \? "(#[0-9a-f]{6})" : "(#[0-9a-f]{6})"/g),
      (m) => ({ name: m[1]!, dark: m[2]!, light: m[3]! }),
    );
    expect(pairs.length).toBeGreaterThan(3);
    const accent = pairs.find((p) => p.name === "accent");
    expect(accent, "the exported sheet needs an `accent` constant").toBeTruthy();
    const clones = pairs.filter((p) => p.name !== "accent" && p.dark === accent!.dark);
    expect(clones.map((p) => p.name), "a second constant with the accent value").toEqual([]);
    // h1, h2 and links are the emphasis sites; all three read the one constant.
    expect((EXPORT_TS.match(/\$\{accent\}/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe("字标：一份名字，一个组件", () => {
  it("is the product name, spelled once in the dictionaries and never translated", () => {
    expect(BRAND_NAME).toBe("MDitor");
    expect(BRAND_GLYPH).toBe("M");
    // The wordmark is not localisable, so it must not be a dictionary entry any more: a
    // translated product name is how the status bar and Welcome start disagreeing.
    expect(I18N_TS).not.toMatch(/"welcome\.title"/);
    // F-16 关于页 removed the last dictionary that carried the name: 「关于 MDitor」 was the
    // menu label, and the page it opens now prints the wordmark itself. Nothing translatable
    // may name the product — the menu says 关于 / About like every other menu item.
    expect(I18N_TS, "the name leaked back into a dictionary").not.toContain(BRAND_NAME);
  });

  it("renders the name from the constant, not from a second literal", () => {
    expect(BRANDMARK_TSX).toContain("<span className=\"brandmark__name\">{BRAND_NAME}</span>");
    expect(BRANDMARK_TSX).toContain("{BRAND_GLYPH}");
    expect(BRANDMARK_TSX.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/"MDitor"|>MDitor</);
  });

  it("is the only wordmark component, and both hosts go through it", () => {
    expect(WELCOME_TSX).toContain("<BrandMark />");
    // The status bar is 24px of chrome where 《00》 §4.2 promises 「logo+路径面包屑」 as accent
    // *text*, so it asks for the wordmark only — stated at the call site, not hidden by CSS.
    expect(STATUSBAR_TSX).toContain('<BrandMark tile={false} />');
    expect(STATUSBAR_TSX).toContain('className="statusbar__logo"');
    expect(STATUSBAR_TSX).not.toMatch(/statusbar__logo"[^>]*>MDitor</);
    // no panel prints the name by hand any more
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [name, src] of [["welcome.tsx", WELCOME_TSX], ["statusbar.tsx", STATUSBAR_TSX]] as const) {
      expect(strip(src), `${name} hard-codes the name`).not.toContain(BRAND_NAME);
    }
  });

  it("leaves no orphan wordmark CSS behind", () => {
    // The old `.welcome__mark`/`.welcome__name` pair was the styling half of the duplicate;
    // keeping it would let a future edit re-add the markup and get a *third* look.
    for (const cls of [".welcome__mark", ".welcome__name"]) {
      expect(blocksFor(APP_CSS, cls.slice(1)), `${cls} still styled`).toEqual([]);
      expect(WELCOME_TSX).not.toContain(cls.slice(1));
    }
    expect(blocksFor(APP_CSS, "brandmark__tile").length).toBeGreaterThan(0);
    expect(blocksFor(APP_CSS, "brandmark__name").length).toBeGreaterThan(0);
  });
});

describe("字标渐变属于调色板 (《02》 「Logo 使用蓝色渐变方块，为品牌层留出位置」)", () => {
  it("declares both stops in both themes and registers them", () => {
    expect(SEMANTIC_GROUPS.brand).toEqual(["--brand-mark-a", "--brand-mark-b"]);
    for (const t of SEMANTIC_GROUPS.brand) {
      expect(SEMANTIC_TOKENS).toContain(t);
      expect(DARK.has(t), `tokens.css missing ${t}`).toBe(true);
      expect(LIGHT.has(t), `light.css missing ${t}`).toBe(true);
    }
    const value = (css: string, name: string) =>
      new RegExp("(?:^|\\n)\\s*" + name + "\\s*:\\s*(#[0-9a-fA-F]{3,8})\\s*;").exec(css)?.[1];
    for (const t of SEMANTIC_GROUPS.brand) {
      expect(value(TOKENS_CSS, t), `dark ${t} must be a hex`).toBeTruthy();
      expect(value(TOKENS_CSS, t)).not.toBe(value(LIGHT_CSS, t));
    }
  });

  it("is the only gradient the wordmark uses, via those tokens", () => {
    const tile = rule(APP_CSS, ".brandmark__tile");
    expect(tile).toContain("linear-gradient(135deg, var(--brand-mark-a), var(--brand-mark-b))");
    // The pre-F-16 version mixed the tile out of --accent, so the brand colour existed
    // nowhere a designer could read it off the palette.
    expect(tile).not.toContain("color-mix(in srgb, var(--accent)");
  });

  it("documents the pair in 《00》 §5.2", () => {
    const doc = read("../docs/design/00-设计需求文档.md");
    const row = doc.split(/\r\n|\n/).find((l) => l.startsWith("| `--brand-mark-a`"));
    expect(row, "the token table must list the wordmark stops").toBeTruthy();
    for (const t of SEMANTIC_GROUPS.brand) expect(row).toContain(t);
    // and the retired row must not still promise a second accent
    expect(doc).not.toMatch(/^\| `--accent-2` \|/m);
  });
});
