/**
 * 《03》 R-02 欢迎页快捷键竖排（实现缺陷）.
 *
 * `.welcome__tip-txt span { display: block }` was meant to put the tip's explanatory line on
 * its own line. Spans are also what `panels/chord.tsx` builds its key caps out of — `.chord`
 * and `.chord__key` are both `<span>` — and a descendant selector outranked `.chord`'s own
 * `display: inline-flex` on specificity ((0,1,1) against (0,1,0)). The result was the first
 * screen's most important hint stacked vertically: `Ctrl` / `Shift` / `P` on three lines, then
 * `Ctrl` / `P` on two.
 *
 * A mount cannot see this: `css: false` makes every stylesheet the empty string in a component
 * test, and a screenshot needs a human. So the guard is on the source text, the same method
 * `p2-emptystate-contract.test.ts` and `p0-color-contract.test.ts` use — which is also the
 * only way to catch the *class* of bug rather than the one string.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
// Through a variable: a literal `new URL(…, import.meta.url)` is rewritten by Vite into an
// asset URL, and `fileURLToPath` rejects anything that is not a `file:` scheme. See
// `p0-target-size.test.ts` for the same note.
const CSS = read("../src/app.css");
/** Comments carry the explanation of this very bug, so a naive "contains" would false-positive. */
const BODY = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every selector that actually declares `display` on something, with its declaration. */
function displayRules(): Array<{ selectors: string[]; display: string }> {
  const out: Array<{ selectors: string[]; display: string }> = [];
  for (const m of BODY.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(m[2] ?? "");
    if (!decl) continue;
    const selectors = (m[1] ?? "")
      .split(",")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    out.push({ selectors, display: decl[1]!.trim() });
  }
  return out;
}

const tipRule = displayRules().find((r) => r.selectors.includes(".welcome__tip-txt > span"));

describe("R-02 the tip's line break stops at the tip's own text", () => {
  it("the 换行 rule exists and is a direct-child combinator", () => {
    expect(tipRule, "no `.welcome__tip-txt > span { display: … }` rule any more").toBeTruthy();
    expect(tipRule!.display).toBe("block");
  });

  it("no descendant `span` selector reaches into the tip any more", () => {
    // This is the regression, stated as a rule rather than as one CSS string: a descendant
    // combinator here outranks `.chord` and re-stacks every key cap in the window.
    const offenders = displayRules().flatMap((r) =>
      r.selectors.filter((s) => /^\.welcome__tip-txt\s+span\b/.test(s)).map((s) => `${s} { display: ${r.display} }`),
    );
    expect(offenders, "a descendant `span` rule inside .welcome__tip-txt is back").toEqual([]);
  });

  it("nothing in the tip subtree overrides a chord's own display", () => {
    const chip = displayRules().find((r) => r.selectors.includes(".chord"));
    expect(chip, ".chord must declare its own display").toBeTruthy();
    expect(chip!.display).toBe("inline-flex");
    // `.welcome__tip-txt .chord { … }` would carry (0,2,0) and win outright, which is a
    // second, quieter way to reintroduce the same竖排.
    const overrides = displayRules().flatMap((r) =>
      r.selectors
        .filter((s) => /\.welcome__tip-txt\b.*\.chord(__key)?\b/.test(s))
        .map((s) => `${s} { display: ${r.display} }`),
    );
    expect(overrides, "a selector inside the tip overrides .chord's display").toEqual([]);
  });

  it("the tip still prints both chords in one line of text", async () => {
    // The markup half: the two `Chord`s have to stay siblings of one inline run. Wrap them in
    // two block-level elements and the CSS above can be perfect and the hint still stacks.
    const TSX = read("../src/panels/welcome.tsx");
    const line = /<span>\s*\{t\("welcome\.tip\.sub"\)\}[\s\S]*?<\/span>/.exec(TSX);
    expect(line, "the tip's second line no longer holds its own text and both chords").toBeTruthy();
    expect(line![0]).toContain('command="view.commandPalette"');
    expect(line![0]).toContain('command="view.quickOpen"');
  });
});
