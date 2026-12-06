/**
 * Pointer-target contract (优化设计文档 §5.1.3 / §6.1 命中区, F-11).
 *
 * WCAG 2.2 SC 2.5.8 wants every pointer target ≥24×24 CSS px *unless* the
 * surrounding targets leave 24px of gap between them. That exception is what makes
 * this file non-trivial: it is available to the 16px tab close button (nothing else
 * is within 24px of it) and unavailable to a 22px tree row or the three adjacent
 * 模式切换 segments, which are stacked edge to edge. So the two cases need different
 * fixes — a `::before` hot zone versus a real 24px box — and a test that only asked
 * "is there a 24 somewhere" would pass on the wrong one.
 *
 * §6.5's ideal instrument is a runtime `getComputedStyle` + bounding-box measurement
 * (doc §6.1 验收「自动测量脚本通过」), but this project has no browser driver in
 * devDependencies, so the guarantee here is the arithmetic instead: parse §5.1.3's
 * numbers out of the design document (ruling 19 — the doc is the source of truth),
 * read the declarations the shipped stylesheets actually carry, and add up the box.
 * It catches a number being edited, a hot zone whose anchor was deleted, and a
 * height that no longer matches the doc; it does not catch an element being squeezed
 * below its declared height by a flex container, which stays with the exe smoke.
 *
 * The stylesheets are read as text because vitest runs with `css: false`: an imported
 * stylesheet is the empty string here, so a component test cannot see a declaration.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const PREVIEW_CSS = read("../src/preview/preview.css");
const TOKENS_CSS = read("../src/theme/tokens.css");
const DOC = read("../docs/design/01-体验优化设计文档.md");
const MOB_TS = read("../src/panels/mobileLayout.ts");

/** SC 2.5.8's minimum, and §5.1.3's floor for every interactive unit. */
const MIN_TARGET_PX = 24;

/* ------------------------------------------------------------------ */
/* §5.1.3 — the document's own numbers, parsed rather than restated    */
/* ------------------------------------------------------------------ */

/** The §5.1.3 table row for `label`, or throw: a renamed row must break here. */
function sizeRow(label: string): string {
  const row = DOC.split(/\r\n|\n/).find((l) => l.startsWith(`| ${label} |`));
  if (!row) throw new Error(`§5.1.3 has no 「${label}」 row any more`);
  return row;
}

const docTab = Number(sizeRow("标签栏").match(/(\d+)px/)![1]!);
const docTabClose = Number(sizeRow("标签栏").match(/关闭热区\s*(\d+)×(\d+)/)!.slice(1).map(Number)[0]!);
const docSidebarTab = Number(sizeRow("侧栏").match(/页签\s*(\d+)px/)![1]!);
const docTreeRow = Number(sizeRow("侧栏").match(/树行\s*(\d+)px/)![1]!);
const docStatusVisual = Number(sizeRow("状态栏").match(/视觉\s*(\d+)px/)![1]!);
const docPreviewBar = Number(sizeRow("工具条（预览）").match(/(\d+)px/)![1]!);
const docPreviewBtn = Number(sizeRow("工具条（预览）").match(/按钮热区\s*(\d+)×(\d+)/)![1]!);
const docFindRow = Number(sizeRow("查找条").match(/(\d+)px\/行/)![1]!);
const docFindInput = Number(sizeRow("查找条").match(/输入\s*(\d+)px/)![1]!);
const docFindBtn = Number(sizeRow("查找条").match(/按钮\s*(\d+)×(\d+)/)![1]!);
const docMobileBar = Number(sizeRow("移动工具条").match(/(\d+)px/)![1]!);
const docMobileBtn = Number(sizeRow("移动工具条").match(/按钮\s*(\d+)×(\d+)/)![1]!);

/* ------------------------------------------------------------------ */
/* A small CSS reader: enough to answer "what box does this rule make" */
/* ------------------------------------------------------------------ */

type Rule = { selectors: string[]; props: Map<string, string> };

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

function parseDecls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of body.split(";")) {
    const i = raw.indexOf(":");
    if (i < 0) continue;
    const prop = norm(raw.slice(0, i));
    const value = norm(raw.slice(i + 1));
    if (prop && value) out.set(prop, value);
  }
  return out;
}

/**
 * Top-level rules, with `@media` bodies re-scanned and `@keyframes` skipped.
 *
 * A regex over `selector{body}` silently mis-parses nested blocks (it reads an inner
 * rule as a sibling, which would let a media-query override look like the base
 * value), and "which value wins" is exactly what a size contract has to get right.
 */
function rules(css: string): Rule[] {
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
      if (prelude.startsWith("@media")) out.push(...rules(body));
    } else if (prelude) {
      const selectors = prelude
        .split(",")
        .map(norm)
        .filter(Boolean);
      // Declarations directly inside `@keyframes` have no selector; the recursive
      // call above only happens for @media, so they never reach here.
      out.push({ selectors, props: parseDecls(body) });
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/** The winning declaration of `prop` for an exact selector, cascade order respected. */
function decl(css: string, selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of rules(css)) {
    if (r.selectors.includes(want)) {
      const v = r.props.get(prop);
      if (v !== undefined) found = v;
    }
  }
  return found;
}

/**
 * A plain px declaration, or `undefined` for anything else. Not throwing on
 * `height: 100%` or `padding: 0 8px 0 12px` matters: those are legal answers the
 * callers below resolve themselves (percentage against the parent, shorthand per
 * axis), and an exception here would turn a legitimate rule into a test crash.
 */
function px(css: string, selector: string, prop: string): number | undefined {
  const v = decl(css, selector, prop);
  if (v === undefined) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v);
  return m ? Number(m[1]) : undefined;
}

/**
 * A length a rule yields, plain px or the fallback of a `var()`:
 * `var(--mob-touch, 44px)` is what 裁决 19 produces for a number a TS module
 * publishes, and its fallback is the value a browser stands on when the publisher is
 * absent. Kept separate from `px` on purpose: the assertions above treat
 * "not a plain px" as a deliberate question of their own, and silently accepting the
 * `var()` form there would weaken them.
 */
function len(css: string, selector: string, prop: string): number | undefined {
  const v = decl(css, selector, prop);
  if (v === undefined) return undefined;
  const plain = px(css, selector, prop);
  if (plain !== undefined) return plain;
  const fb = /^var\(--[a-z][a-z0-9-]*,\s*(-?\d+(?:\.\d+)?)px\)$/.exec(v);
  return fb ? Number(fb[1]) : undefined;
}

/**
 * The number a 裁决 19 geometry module really publishes for `--name`, resolved
 * through the constant it interpolates. Used to prove the stylesheet's `var()`
 * fallback and the publisher still say the same thing.
 */
function publishedPx(name: string): number {
  const entry = new RegExp('"' + name + '": `\\$\\{(\\w+)}px`').exec(MOB_TS);
  if (!entry) throw new Error(`${name} is not published as px by mobileLayout.ts`);
  const c = new RegExp("export const " + entry[1] + " = (\\d+)").exec(MOB_TS);
  if (!c) throw new Error(`${entry[1]} is not a numeric constant in mobileLayout.ts`);
  return Number(c[1]);
}

/** One axis of a `padding` declaration, longhand winning over the shorthand.
 * `padding: 0 8px 0 12px` is top / right / bottom / left; 1 value repeats, 2 gives
 * vertical + horizontal, 3 omits the left. Needed because §5.1.3's boxes are
 * border-box, so the padding is *inside* the height but decides the width.
 */
function paddingAxis(css: string, selector: string, axis: "top" | "right" | "bottom" | "left"): number {
  const long = px(css, selector, `padding-${axis}`);
  if (long !== undefined) return long;
  const shorthand = decl(css, selector, "padding");
  if (!shorthand) return 0;
  const parts = shorthand.split(/\s+/).map((p) => Number(p.replace(/px$/, "")));
  if (parts.some((n) => Number.isNaN(n))) throw new Error(`${selector} padding is not numeric: ${shorthand}`);
  const [a = 0, b = a, c = a, d = b] = parts;
  const v = axis === "top" ? a : axis === "bottom" ? c : axis === "right" ? b : d;
  return v ?? 0;
}

/** `inset: -4px -6px` → the reach added to each axis (2-, 3- and 4-value shorthand). */
function insetAxes(css: string, selector: string): { v: number; h: number } {
  const v = decl(css, selector, "inset");
  if (v) {
    const parts = v.split(/\s+/).map((p) => Number(p.replace(/px$/, "")));
    if (parts.some((n) => Number.isNaN(n))) throw new Error(`${selector} inset is not numeric: ${v}`);
    const [top = 0, right = top, bottom = top, left = right] = parts;
    return { v: Math.abs(top!) + Math.abs(bottom!), h: Math.abs(left!) + Math.abs(right!) };
  }
  const top = px(css, selector, "top") ?? 0;
  const bottom = px(css, selector, "bottom") ?? 0;
  const left = px(css, selector, "left") ?? 0;
  const right = px(css, selector, "right") ?? 0;
  return { v: Math.abs(top) + Math.abs(bottom), h: Math.abs(left) + Math.abs(right) };
}

/** A `:root` custom property from tokens.css (the size tokens are theme-invariant). */
function tokenPx(name: string): number {
  const all = rules(TOKENS_CSS).find((r) => r.selectors.includes(":root"));
  const v = all?.props.get(name);
  if (!v) throw new Error(`${name} is not declared in tokens.css`);
  const m = /^(\d+(?:\.\d+)?)px$/.exec(v);
  if (!m) throw new Error(`${name} is not a plain px value: ${v}`);
  return Number(m[1]);
}

/**
 * The height a rule yields: `height`, else `min-height`, else the resolved token a
 * `100%` refers to. `undefined` means "not stated here", which the callers treat as a
 * failure rather than a pass — an unstated height is how a control ends up 16px.
 */
function heightOf(css: string, selector: string, parentPx?: number): number | undefined {
  const h = px(css, selector, "height");
  if (h !== undefined) return h;
  const mh = px(css, selector, "min-height");
  if (mh !== undefined) return mh;
  const h100 = decl(css, selector, "height");
  if (h100 === "100%" && parentPx !== undefined) return parentPx;
  return undefined;
}

function widthOf(css: string, selector: string): number | undefined {
  return px(css, selector, "width") ?? px(css, selector, "min-width");
}

/* ------------------------------------------------------------------ */
/* the guard against this file decaying                                */
/* ------------------------------------------------------------------ */

describe("§5.1.3 numbers still parse out of the design doc", () => {
  it("so these assertions cannot quietly become vacuous", () => {
    expect(docTab).toBe(35);
    expect(docTabClose).toBe(MIN_TARGET_PX);
    expect(docSidebarTab).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(docTreeRow).toBe(MIN_TARGET_PX);
    expect(docStatusVisual).toBe(MIN_TARGET_PX);
    expect(docPreviewBar).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(docPreviewBtn).toBe(MIN_TARGET_PX);
    expect(docFindRow).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(docFindInput).toBe(MIN_TARGET_PX);
    expect(docFindBtn).toBe(MIN_TARGET_PX);
    expect(docMobileBar).toBe(56);
    expect(docMobileBtn).toBe(44);
    // and the stylesheets really are the files under test, not empty strings
    expect(APP_CSS).toContain(".tab__close");
    expect(PREVIEW_CSS).toContain(".preview-pane__bar");
  });

  it("keeps the global border-box assumption the arithmetic below relies on", () => {
    // Every height above is a *border-box* height: `height: 24px` with
    // `padding: 0 4px` still answers to 24px. Under `content-box` the same rule would
    // describe a taller box, so the numbers would still pass while the spec (§5.1.3
    // names visual heights) would no longer mean what it says.
    const star = rules(TOKENS_CSS).find((r) => r.selectors.includes("*"));
    expect(star?.props.get("box-sizing")).toBe("border-box");
  });
});

/* ------------------------------------------------------------------ */
/* F-11 — each target named in the finding                             */
/* ------------------------------------------------------------------ */

describe("F-11 targets reach 24×24 (§6.1 命中区)", () => {
  it("标签关闭: 16px glyph + a pseudo-element hot zone, ≥24×24", () => {
    // The finding: 「标签关闭按钮 16×16」. §5.1.3 asks for 「关闭热区 24×24」, not a
    // bigger button, so the visible box stays 16 and the reach comes from ::before.
    expect(px(APP_CSS, ".tab__close", "width")).toBe(16);
    expect(px(APP_CSS, ".tab__close", "height")).toBe(16);
    const w = widthOf(APP_CSS, ".tab__close")!;
    const h = heightOf(APP_CSS, ".tab__close")!;
    const zone = insetAxes(APP_CSS, ".tab__close::before");
    expect(zone.v, "the hot zone needs vertical reach").toBeGreaterThan(0);
    expect(h + zone.v).toBeGreaterThanOrEqual(docTabClose);
    expect(w + zone.h).toBeGreaterThanOrEqual(docTabClose);
    // A pseudo-element with no positioning is a static box in the flow — it would
    // paint, not extend the hit area, and the whole fix would be decorative.
    expect(decl(APP_CSS, ".tab__close", "position")).toBe("relative");
    expect(decl(APP_CSS, ".tab__close::before", "content")).toBe('""');
    expect(decl(APP_CSS, ".tab__close::before", "position")).toBe("absolute");
    // 24 is only legal because the bar is taller than 24: the hot zone must stay
    // inside the tab row rather than reach into the neighbour's.
    expect(docTab).toBeGreaterThanOrEqual(h + zone.v);
  });

  it("树行: 24px tall for real — stacked rows cannot use the spacing exception", () => {
    const h = heightOf(APP_CSS, ".tree__row");
    expect(h, ".tree__row states no height").toBe(docTreeRow);
    // A pseudo-element would overlap the row above or below, so the *box* carries it.
    expect(rules(APP_CSS).some((r) => r.selectors.includes(".tree__row::before"))).toBe(false);
  });

  it("侧栏页签: 32px, matching §5.1.3", () => {
    expect(heightOf(APP_CSS, ".sidebar__tab")).toBe(docSidebarTab);
  });

  it("模式切换 segments: 24 tall (statusbar height) × ≥24 wide", () => {
    // F-11 called these 「约 18px 高，组内相邻无间距」 — no gap means no exception, and
    // the bar is exactly 24px, so the segment has to take the full height.
    const statusH = tokenPx("--status-h");
    expect(statusH).toBe(docStatusVisual);
    expect(decl(APP_CSS, ".statusbar", "height")).toBe("var(--status-h)");
    const h = heightOf(APP_CSS, ".modeswitch__btn", statusH);
    expect(h, "the mode segments no longer fill the statusbar").toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(widthOf(APP_CSS, ".modeswitch__btn")).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    // `height: 100%` only resolves to the bar's 24px if the group stretches too.
    expect(decl(APP_CSS, ".modeswitch", "display")).toBe("flex");
  });

  it("缩放 readout: the statusbar's only clickable unit is 24×24, not text-height", () => {
    const statusH = tokenPx("--status-h");
    const h = heightOf(APP_CSS, ".statusbar__cell--btn", statusH);
    expect(h).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(widthOf(APP_CSS, ".statusbar__cell--btn")).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  });

  it("预览工具条: 32px bar with 24×24 button hot zones", () => {
    const barH = heightOf(PREVIEW_CSS, ".preview-pane__bar");
    expect(barH, "the preview bar has no stated height").toBe(docPreviewBar);
    const h = heightOf(PREVIEW_CSS, ".preview-pane__bar button");
    const w = widthOf(PREVIEW_CSS, ".preview-pane__bar button");
    expect(h, "the toolbar buttons have no stated height").toBeGreaterThanOrEqual(docPreviewBtn);
    expect(w, "A−/A+ are narrower than 24px without a min-width").toBeGreaterThanOrEqual(docPreviewBtn);
    // The bar scrolls sideways when the pane is narrow (B64); that only keeps the
    // targets usable if it stays a single row.
    expect(decl(PREVIEW_CSS, ".preview-pane__bar", "overflow-x")).toBe("auto");
    expect(decl(PREVIEW_CSS, ".preview-pane__bar button", "white-space")).toBe("nowrap");
    // …and 24 has to fit: the height is the control, not the label.
    expect(barH!).toBeGreaterThanOrEqual(h!);
  });

  it("查找条: 34px row, 24px input, 24×24 buttons", () => {
    expect(heightOf(APP_CSS, ".findbar__row")).toBe(docFindRow);
    expect(heightOf(APP_CSS, ".findbar__input")).toBe(docFindInput);
    expect(heightOf(APP_CSS, ".findbar__btn")).toBe(docFindBtn);
    expect(widthOf(APP_CSS, ".findbar__btn")).toBe(docFindBtn);
  });

  it("菜单栏 / 标签栏 items are full-height, so nothing there is under 24", () => {
    // Not in F-11's table, but §5.1.3 fixes both heights and both bars are `stretch`:
    // if that pairing breaks, the entries become 13px-tall click targets silently.
    expect(tokenPx("--menu-h")).toBe(28);
    expect(decl(APP_CSS, ".menubar", "height")).toBe("var(--menu-h)");
    expect(decl(APP_CSS, ".menubar", "align-items")).toBe("stretch");
    expect(decl(APP_CSS, ".menubar__item", "height")).toBe("100%");
    expect(tokenPx("--tab-h")).toBe(docTab);
    expect(decl(APP_CSS, ".tabbar", "align-items")).toBe("stretch");
    expect(widthOf(APP_CSS, ".tabbar__hamburger")).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  });

  it("移动工具条: §5.1.3's 44×44 is the hit zone, 56px stays the bar", () => {
    // F-13 landed this: the visual box is 《02》 §6's 40px and the *hit* box is the
    // table's 44×44, written as `var(--mob-touch, 44px)` on a `::after`. Two numbers,
    // so both are checked: the box the eye reads, and the zone the thumb gets.
    const btn = '.app[data-ui-mode="mobile"] .mob-toolbar__btn';
    expect(len(APP_CSS, btn, "height")).toBe(publishedPx("--mob-btn"));
    expect(len(APP_CSS, btn, "width")).toBe(publishedPx("--mob-btn"));
    expect(len(APP_CSS, btn + "::after", "height")).toBe(docMobileBtn);
    expect(len(APP_CSS, btn + "::after", "width")).toBe(docMobileBtn);
    expect(APP_CSS).toContain(".mob-toolbar__btn::after");
    // The bar itself is still what `--drawer-top` assumes for the drawer's offset.
    expect(len(APP_CSS, '.app[data-ui-mode="mobile"] .mob-toolbar', "height")).toBe(docMobileBar);
    // 44 above the visual 40 is the whole trick, so a stylesheet that re-uniforms them
    // (which is what the old 36px rule did) has to fail *somewhere*, not just here.
    expect(publishedPx("--mob-touch")).toBe(docMobileBtn);
    expect(publishedPx("--mob-btn")).toBeLessThan(docMobileBtn);
    expect(publishedPx("--mob-bar-h")).toBe(docMobileBar);
  });

  it("the mobile hit zones stay inside the 56px bar they hang from", () => {
    // A 44px zone centred on a 40px box in a 56px bar overflows 2px top and bottom.
    // Vertically the CSS therefore clamps with top/bottom instead of `inset`, so a tap
    // just under the toolbar reaches the first text line rather than 保存/⋯; the row
    // stays legal because the bar is 56 and `box-sizing: border-box` keeps the border
    // inside it. Horizontally, the sibling spacing is what makes 44 legal at all.
    const after = '.app[data-ui-mode="mobile"] .mob-toolbar__btn::after';
    const barPx = len(APP_CSS, '.app[data-ui-mode="mobile"] .mob-toolbar', "height")!;
    const btnPx = len(APP_CSS, '.app[data-ui-mode="mobile"] .mob-toolbar__btn', "height")!;
    const zone = len(APP_CSS, after, "height")!;
    expect(len(APP_CSS, after, "top")).toBe((barPx - zone) / 2);
    expect(len(APP_CSS, after, "bottom")).toBe((barPx - zone) / 2);
    expect(zone).toBeLessThanOrEqual(barPx);
    // Centres must be ≥44 apart or two 44px zones overlap and SC 2.5.8 is unmet.
    const gap = px(APP_CSS, '.app[data-ui-mode="mobile"] .mob-toolbar', "gap")!;
    expect(btnPx + gap).toBeGreaterThanOrEqual(docMobileBtn);
    const modeGap = px(APP_CSS, '.app[data-ui-mode="mobile"] .mob-toolbar__modes', "gap")!;
    expect(btnPx + modeGap).toBeGreaterThanOrEqual(docMobileBtn);
  });
});

/* ------------------------------------------------------------------ */
/* the exception has to stay true, or the pseudo-element fix is illegal */
/* ------------------------------------------------------------------ */

describe("the spacing exception is only used where it holds", () => {
  it("the tab close button's hot zone stays inside its own tab", () => {
    // SC 2.5.8 allows an undersized target when the *gap* to every other target is
    // ≥24px (the spacing exception). `.tab__close` does not use it: the row gap is 6px,
    // so a 16px target next to the next tab's close button would fail. Instead the box
    // grows to 24×24 with a pseudo-element — which is only honest if the grown box
    // cannot cover a neighbour. Both facts are geometry, so both are checked here.
    const reach = insetAxes(APP_CSS, ".tab__close::before");
    const glyph = px(APP_CSS, ".tab__close", "width")!;
    const gap = px(APP_CSS, ".tab", "gap")!;
    // The 6px gap proves the exception is *not* available, which is the whole reason a
    // real 24px box is required rather than a 16px one with a disclaimer.
    expect(gap).toBeLessThan(MIN_TARGET_PX);
    // Horizontal: the reach must land in the gap (6) plus the tab's own right padding,
    // never past it into the next tab's close button.
    const padRight = paddingAxis(APP_CSS, ".tab", "right");
    expect(glyph + reach.h).toBeLessThanOrEqual(glyph + gap + padRight);
    // Vertical: the 24px box stays inside the 35px row, so the editor below — whose
    // first clickable line is right under the tabbar — is never covered.
    expect(px(APP_CSS, ".tab__close", "height")! + reach.v).toBeLessThanOrEqual(docTab);
  });
});
