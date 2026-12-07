/**
 * Focus-ring contract (优化设计文档 §5.7 「2.4.7 焦点可见」).
 *
 * The spec's 整改 column reads 「统一 2px accent outline，offset 2px」. That rule has
 * existed since the token migration — `tokens.css` declares `:focus-visible { outline:
 * 2px solid var(--accent); outline-offset: 2px }` — so "unify" was never about writing
 * it, it was about *stopping the overrides*. Nineteen declarations in app.css did
 * override it, in four different ways, and the audit had to measure each to tell them
 * apart:
 *
 *   1. **Downgrades.** Six rules restated the ring at `1px` (`.conflictdiff__close`,
 *      `.breadcrumb__crumb`, `.statusbar__cell--btn`, `.dirtyask__btn`,
 *      `.settings__search`, `.settings__select`). A thinner ring is the same indicator,
 *      so these looked defensible — until the geometry said otherwise.
 *      `.breadcrumb__crumb` and `.statusbar__cell--btn` sit in the `--status-h` 24px bar,
 *      which is the last row of an `overflow: hidden` root: `outline-offset: 2px` drew
 *      the ring outside the window. The focus indicator was not thin, it was unseeable.
 *      Both now take the global ring inset.
 *   2. **Suppression.** Four rules deleted the indicator outright (`outline: none` on
 *      `.sidebar__tree`, `.editor-area__input`, `.findbar__input`,
 *      `.searchpanel__input`). `.sidebar__tree` is the worst of them: it is the tree's
 *      own `tabIndex={0}` widget, so tabbing into the file list produced *no* visible
 *      change — a plain SC 2.4.7 failure. `.editor-area__input` was dead CSS (no element
 *      in the repo carries that class since the initial commit) and was deleted only
 *      after that was verified, because deleting an `outline: none` that *is* live
 *      changes what a keyboard user sees.
 *   3. **Duplication.** Five mobile rules repeated the global declaration verbatim at
 *      `(0,3,0)`. Same pixels, so no bug — but they survive a change to the global rule
 *      silently, which is exactly how the palette drifted before §5.3.
 *   4. **Inset restatements.** Four sheet/menu rows needed the negative offset but
 *      copied the ring with it; the offset alone is the part that is theirs.
 *
 * The invariant this file protects: **the ring is declared once.** A rule may only move
 * it inward (`outline-offset: -2px`) where the element is flush with a clipping edge, and
 * must say which edge. That is why the inset selectors are an enumerated allowlist rather
 * than a count — each entry needs a geometric reason, not a number.
 *
 * jsdom applies no CSS, so none of this is observable in the DOM tests; the stylesheet
 * text is the only witness (`css: false`).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const TOKENS_CSS = read("../src/theme/tokens.css");
const CM_THEME = read("../src/editor/cmTheme.ts");

/** Comments blanked, offsets kept, so reported line numbers stay the real file's. */
const stripComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

/** Every declaration of `prop` as `{ selector, value, line }`. */
function declarations(css: string, prop: RegExp) {
  const out: { selector: string; value: string; line: number }[] = [];
  const body = stripComments(css);
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let r: RegExpExecArray | null;
  while ((r = rule.exec(body)) !== null) {
    const selector = r[1]!.trim().replace(/\s+/g, " ");
    const decl = /(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+)/g;
    let d: RegExpExecArray | null;
    while ((d = decl.exec(r[2]!)) !== null) {
      if (!prop.test(d[1]!)) continue;
      out.push({
        selector,
        value: d[2]!.trim(),
        line: body.slice(0, r.index + d.index).split("\n").length,
      });
    }
  }
  return out;
}

describe("§5.7 SC 2.4.7 — the focus ring is declared once", () => {
  it("declares the global ring in tokens.css exactly as the spec words it", () => {
    const globals = declarations(TOKENS_CSS, /^outline$/).filter((d) => d.selector === ":focus-visible");
    expect(globals).toHaveLength(1);
    expect(globals[0]!.value).toBe("2px solid var(--accent)");
    const offsets = declarations(TOKENS_CSS, /^outline-offset$/).filter((d) => d.selector === ":focus-visible");
    expect(offsets.map((d) => d.value)).toEqual(["2px"]);
  });

  it("keeps app.css from declaring a second ring geometry", () => {
    // Any outline declaration here must be the global ring's own value. A `1px`, a
    // different colour, or `none` each reintroduces one of the three failure modes.
    const offenders = declarations(APP_CSS, /^outline$/)
      .filter((d) => d.value !== "2px solid var(--accent)")
      .map((d) => `app.css:${d.line}: ${d.selector} { outline: ${d.value} }`);
    expect(offenders, "non-canonical outline:\n  " + offenders.join("\n  ")).toEqual([]);
  });

  it("never suppresses the ring in app.css", () => {
    // `outline: none` was the mechanism behind three of the audit's real defects. A
    // component that wants a *border* affordance sets `border-color`; see the note on
    // `.findbar__input:focus`.
    const offenders = declarations(APP_CSS, /^outline$/)
      .filter((d) => d.value === "none")
      .map((d) => `app.css:${d.line}: ${d.selector}`);
    expect(offenders, "outline suppressed at:\n  " + offenders.join("\n  ")).toEqual([]);
  });

  it("moves the ring inward only on the enumerated flush surfaces", () => {
    // Each of these is drawn against an edge it cannot escape: the 24px status bar
    // (`--status-h`, last row of an overflow:hidden root), the mode segments inside that
    // bar (a second `overflow: hidden` group, one level deeper), the tab strip
    // (`overflow-y: hidden` with the tabs stretched to `--tab-h`) and the two controls
    // that share that row, the menubar strip (mirror image: `--menu-h` and the **first**
    // row of that same overflow:hidden root, so the ring is cut by the top window edge),
    // the sidebar's first column at x = 0, the popup rows (100% wide inside a 1px-bordered
    // panel, where the protruding ring lands on the border and shadow), the sidebar
    // scroller that fills the panel, the editor frame, and the mobile sheet/menu rows that
    // sit flush inside a fixed-height row. Adding to this list means naming that edge —
    // which is the whole point: "it looked better inset" is not an edge. The four added
    // on 2026-12-07 are not eyeball calls: each was measured with
    // `scripts/focus-paint-probe.mjs` losing part of its ring (`mode-*` 1–2 of 6 sample
    // points, `tab-new` 2/6, `sidebar-toggle` 4/6, `sidebar-tab-files` 4/6) before the
    // offset, and 6/6 after.
    const allowed = [
      ".sidebar__tree:focus-visible",
      ".sidebar__tab:focus-visible",
      ".breadcrumb__crumb:focus-visible",
      ".statusbar__cell--btn:focus-visible",
      ".modeswitch__btn:focus-visible",
      ".tab:focus-visible",
      ".tabbar__new:focus-visible",
      ".tabbar__hamburger:focus-visible",
      ".menubar__item:focus-visible",
      ".menu__row:focus-visible",
      ".cm-editor:has(.cm-content:focus-visible)",
      ".mob-sheet__x:focus-visible",
      ".mob-sheet__row:focus-visible",
      ".mob-sheet__rowx:focus-visible",
      ".mob-menu__item:focus-visible",
    ];

    const inset = declarations(APP_CSS, /^outline-offset$/).filter((d) => d.value === "-2px");
    const unexpected = inset.filter((d) => !allowed.includes(d.selector));
    expect(unexpected, "new inset ring without a named edge:\n  " + unexpected.map((d) => `${d.selector} (:${d.line})`).join("\n  ")).toEqual([]);
    const missing = allowed.filter((s) => !inset.some((d) => d.selector === s));
    expect(missing, "inset ring lost:\n  " + missing.join("\n  ")).toEqual([]);
    // ±2px are the only two sanctioned offsets: outside for a free edge, inside for a
    // clipped one. Anything else is a one-off.
    const odd = declarations(APP_CSS, /^outline-offset$/)
      .filter((d) => d.value !== "2px" && d.value !== "-2px")
      .map((d) => `${d.selector}: ${d.value}`);
    expect(odd, "non-canonical offset:\n  " + odd.join("\n  ")).toEqual([]);
  });

  it("leaves the ring to the global rule wherever nothing requires otherwise", () => {
    // The 2026-12-07 sweep deleted 19 declarations: 4 one-px downgrades, 4 `outline:
    // none`, 5 mobile rules that restated the global value verbatim at `(0,3,0)`, and
    // 4 sheet/menu rows that only needed the inset offset. A restatement outlives a
    // change to the rule it copies, which is how the palette drifted before §5.3. What
    // may remain is exactly two rules, each for a reason the global selector cannot
    // express.
    const declared = declarations(APP_CSS, /^outline$/).map((d) => d.selector);
    expect(declared.sort()).toEqual([
      // The editor takes focus on `.cm-content`, so no ancestor selector can ring the
      // frame the user is looking at (see the CodeMirror case below).
      ".cm-editor:has(.cm-content:focus-visible)",
      // The real checkbox is transparent under the track, so the ring has to be painted
      // on the visible element instead of the focused one.
      ".settings__check:focus-visible + .settings__toggle",
    ]);
  });

  it("keeps the ring's colour global except where it is drawn on the accent fill", () => {
    // `outline` is governed above; this is the one place the *colour* is allowed to
    // differ, and it has to be checked or "the ring is declared once" quietly stops
    // meaning the colour too. The selected mode segment is filled with `--accent`, which
    // is also the ring colour, so the global ring there is 1.0:1 — present, invisible
    // (SC 1.4.11). It re-inks to `--fg-on-accent`, the token §5.3 defines for marks drawn
    // on the accent fill: 7.82:1 dark, 5.19:1 light. Nothing else in app.css may set
    // `outline-color`, because every other accent-adjacent surface (active tab, open
    // menubar item) is `--bg-editor` / `--bg-active`, not the accent fill.
    const colored = declarations(APP_CSS, /^outline-color$/);
    expect(colored.map((d) => `${d.selector}: ${d.value}`)).toEqual([
      ".modeswitch__btn--on:focus-visible: var(--fg-on-accent)",
    ]);
  });

  it("rings the CodeMirror editor on keyboard focus, not on every click", () => {
    // CodeMirror's base theme paints `1px dotted #212121` on `.cm-focused`: 1.04:1 on the
    // dark editor surface (no indicator) and 16:1 in light (a hard dotted frame), so the
    // largest focusable region in the app was theme-dependent. cmTheme.ts removes it and
    // app.css re-adds the global ring for a keyboard focus only — the caret and
    // `.cm-activeLine` answer "where am I" for a pointer, and a permanent accent frame
    // round the editor contradicts §5.4. Both halves must move together.
    expect(CM_THEME).toMatch(/"&\.cm-focused":\s*\{\s*outline:\s*"none"/);
    expect(declarations(APP_CSS, /^outline$/)
      .some((d) => d.selector === ".cm-editor:has(.cm-content:focus-visible)")).toBe(true);
  });

  it("keeps a border affordance on text fields without a second outline", () => {
    // A mouse click into a field must still show *something* (Chromium matches
    // :focus-visible for typed input but the click needs the always-on cue), so these
    // keep `border-color: var(--accent)` and declare no outline of their own.
    for (const sel of [
      ".findbar__input:focus",
      ".searchpanel__input:focus",
      ".settings__search:focus",
      ".settings__num:focus",
    ]) {
      const found = declarations(APP_CSS, /^(border-color|outline)$/).filter(
        // `.settings__num:focus` shares its rule with `.settings__text` / `.settings__select`,
        // so a group selector counts as declaring for each part.
        (d) => d.selector.split(",").map((p) => p.trim()).includes(sel),
      );
      expect(found, `${sel} lost its affordance`).not.toEqual([]);
      expect(found.map((d) => d.value)).toContain("var(--accent)");
      expect(found.map((d) => d.value).join()).not.toContain("none");
    }
  });
});
