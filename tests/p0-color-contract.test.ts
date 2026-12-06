/**
 * Hardcoded-colour contract (优化设计文档 §5.3.1 "令牌架构", §6.1 "令牌静态测试").
 *
 * §5.3.1 禁止组件内硬编码颜色: component CSS may only reference semantic tokens.
 * The two hexes that survived the token migration were both real WCAG failures
 * (`#e5534b` failed AA in *both* themes; `#4ec9b0` was an unrelated teal next to a
 * delete rule that already used `--error`). This guard stops a third from landing.
 *
 * The rule: in component CSS a hex literal is only allowed as the fallback
 * argument of a `var()` — `tokenContract.ts` requires runtime tokens to "still
 * carry a fallback where consumed", and every hex in hljs.css is of that form.
 * The theme layer (tokens.css / light.css / dark.css) is where hex belongs and is
 * exempt by construction; it is not one of the checked files.
 *
 * Like p0-theme-tokens.test.ts, this reads the raw source: vitest runs with
 * `css: false`, so the stylesheet text is the only witness. Failures name the
 * file, line and value — "expected 0 hexes" would help nobody who adds the next.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const PREVIEW_CSS = read("../src/preview/preview.css");
const HLJS_CSS = read("../src/theme/hljs.css");
const TOKENS_CSS = read("../src/theme/tokens.css");
const LIGHT_CSS = read("../src/theme/light.css");

/** Comments blanked, offsets kept — so reported line numbers are the real file's
 *  and a hex named in prose cannot fail the build. */
const stripComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

/** The span of every `var(...)` on a line, one nesting level deep. */
function varSpans(line: string): [number, number][] {
  const spans: [number, number][] = [];
  const re = /var\((?:[^()]|\([^()]*\))*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

/** Every hex literal outside a `var()` fallback, as `file:line: value`. */
function bareHexes(name: string, css: string): string[] {
  const out: string[] = [];
  stripComments(css)
    .split("\n")
    .forEach((line, i) => {
      const spans = varSpans(line);
      for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        const at = m.index ?? -1;
        if (!spans.some(([s, e]) => at >= s && at < e)) {
          out.push(`${name}:${i + 1}: ${m[0]}`);
        }
      }
    });
  return out;
}

/** The declaration value of `prop` inside the `.selector` block, or undefined. */
function declarationOf(css: string, selector: string, prop: string): string | undefined {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = stripComments(css).match(new RegExp("\\." + esc + "\\s*\\{([^}]*)\\}"));
  return block?.[1]?.match(new RegExp("(?:^|[;\\s])" + prop + ":\\s*([^;]+)"))?.[1]?.trim();
}

describe("colour contract: component CSS carries no bare hex (§5.3.1)", () => {
  it.each([
    ["src/app.css", APP_CSS],
    ["src/preview/preview.css", PREVIEW_CSS],
  ] as const)("%s has no hex outside a var() fallback", (name, css) => {
    const offenders = bareHexes(name, css);
    expect(offenders, name + " hardcodes colour:\n  " + offenders.join("\n  ")).toEqual([]);
  });

  it("keeps every hljs.css hex inside its var() fallback", () => {
    // The fallback form is mandated by tokenContract.ts (RUNTIME_TOKENS comment);
    // a bare hex here would be the component layer reaching past the palette.
    const offenders = bareHexes("src/theme/hljs.css", HLJS_CSS);
    expect(offenders, "bare hex in hljs.css:\n  " + offenders.join("\n  ")).toEqual([]);
    // The exemption must be load-bearing, not vacuous: the fallbacks really exist.
    const fallbacks =
      stripComments(HLJS_CSS).match(/var\([^)]*,\s*#[0-9a-fA-F]{3,8}\)/g) ?? [];
    expect(fallbacks.length).toBeGreaterThan(0);
  });
});

describe("colour contract: the two audited rules stay tokenised (regression lock)", () => {
  it("paints the conflict-diff add row with --success at the delete rule's 16%", () => {
    // 16% is the delete rule's own value — the only defensible reference for the
    // other half of the same diff. Ink (--fg) over the blend on --bg-dialog:
    // 8.09:1 dark, 11.81:1 light. The retired #4ec9b0 18% was 7.82:1 dark.
    expect(declarationOf(APP_CSS, "conflictdiff__row--add", "background")).toBe(
      "color-mix(in srgb, var(--success) 16%, transparent)",
    );
    expect(declarationOf(APP_CSS, "conflictdiff__row--del", "background")).toBe(
      "color-mix(in srgb, var(--error) 16%, transparent)",
    );
  });

  it("paints the settings validation hint with --error, not a raw hex", () => {
    // The retired #e5534b measured 3.33:1 light / 4.10:1 dark on the --bg-side
    // dialog surface; --error clears 4.5:1 there (4.81 / 4.76).
    expect(declarationOf(APP_CSS, "settings__hint--bad", "color")).toBe("var(--error)");
  });

  it("paints the open menu title on the pressed surface, not the hover surface", () => {
    // §5.3.3 assigns each surface token a use: `--bg-hover` = hover, `--bg-active`
    // = 选中/按下. One shared `:hover, --open` rule made an *open* menu look exactly
    // like a menu merely being swept past — and the moment the dropdown is open is
    // exactly when the title must read as "this column is the live one". The step
    // itself is the reason: --bg-activity → --bg-hover is ΔL* 1.34 dark / -2.91
    // light, i.e. nearly invisible as a *state* signal, while → --bg-active is
    // 5.82 / -6.80. No new colour is introduced; both values are §5.3.3's own.
    expect(declarationOf(APP_CSS, "menubar__item:hover", "background")).toBe("var(--bg-hover)");
    expect(declarationOf(APP_CSS, "menubar__item--open", "background")).toBe("var(--bg-active)");
  });

  it.each([
    ["conflict-bar", "conflict-bar__btn"],
    ["dirtyask", "dirtyask__btn"],
  ] as const)("restores full ink on the %s dim button's hover", (name, base) => {
    // 2026-12-07 contrast sweep: 22 rules raise a background on :hover while a
    // `--dim` modifier sets `color: var(--fg-dim)`. Twenty-one clear 4.5:1; these
    // two do not — `--fg-dim` on the hover surface `--bg-active` is 4.45:1 dark /
    // 4.86:1 light at 12–13px (SC 1.4.3 needs 4.5:1). At-rest is fine (5.17 / 5.39
    // on --bg-hover), so the bug only appears while pointing — the worst moment to
    // lose legibility. `.tab__close:hover` (app.css:175) already uses the fix:
    // swap the dim ink for full ink when the surface lifts (8.24 dark / 11.15 light).
    //
    // The override must live on `--dim:hover`, not on the shared `:hover`:
    // `.x__btn:hover` (0,2,0) outranks `.x__btn--go` (0,1,0), so a generic rule
    // would repaint the accent-filled primary's text with --fg.
    expect(declarationOf(APP_CSS, `${base}--dim:hover`, "color"), name).toBe("var(--fg)");
    expect(declarationOf(APP_CSS, `${base}--dim`, "color"), name).toBe("var(--fg-dim)");
    // The hover must still move the surface, or the fix silently deletes the feedback.
    expect(declarationOf(APP_CSS, `${base}:hover`, "background"), name).toBe("var(--bg-active)");
  });

  it.each([
    ["tokens.css (dark default)", TOKENS_CSS],
    ["light.css", LIGHT_CSS],
  ] as const)("declares --error and --success as hex in %s", (name, css) => {
    // The two rules above are only accessible while the tokens resolve per theme.
    const body = stripComments(css);
    for (const token of ["--error", "--success"]) {
      expect(
        body,
        name + " must declare " + token + " as a hex",
      ).toMatch(new RegExp(token + "\\s*:\\s*#[0-9a-fA-F]{3,8}\\s*;"));
    }
  });
});
