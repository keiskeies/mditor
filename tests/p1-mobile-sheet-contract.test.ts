/**
 * F-13 numbers contract — the arithmetic behind the mobile shell (《01》 §3.2 F-13 +
 * §5.1.3, 《02》 §6 移动端 / 直出 and §7 移动端 / 标签选择 Sheet).
 *
 * vitest runs with `css: false`, so a stylesheet an import hands back is the empty
 * string: the declarations are read from disk here (same reason as
 * `p0-target-size.test.ts`). What this file guards is the part a component test cannot
 * see — that the numbers the design doc states are the numbers the stylesheet paints,
 * that they are stated once (`mobileLayout.ts`, 裁决 19) rather than copied, and that
 * the doc still says them at all. A reworded spec breaks this suite instead of quietly
 * making the constants meaningless.
 *
 * The behaviour — what a tap does — is in `p1-mobile-sheet-dom.test.tsx`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MOB_TOOLBAR_H_PX,
  MOB_BTN_VISUAL_PX,
  MOB_TOUCH_PX,
  MOB_ICON_PX,
  MOB_SHEET_RADIUS_PX,
  MOB_SHEET_HANDLE_W_PX,
  MOB_SHEET_HANDLE_H_PX,
  MOB_SHEET_ROW_H_PX,
  MOB_SHEET_BTN_H_PX,
  MOB_SHEET_MAX_VH,
  MOB_CSS_VARS,
  tabSwitcherEnabled,
} from "../src/panels/mobileLayout";
import { RUNTIME_TOKENS } from "../src/theme/tokenContract";

// Through a variable: Vite rewrites `new URL("<literal>", import.meta.url)` into an http
// asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC02 = read("../docs/design/02-页面设计稿.md");
const MOBS = read("../src/panels/mobileLayout.ts");
const SHEET_TS = read("../src/panels/mobileTabSheet.tsx");
const BAR_TS = read("../src/panels/mobileToolbar.tsx");
const ICONS_TS = read("../src/panels/icons.tsx");

/** `selector { … }` → declaration map, last writer winning (cascade order). */
function decls(selector: string): Map<string, string> {
  const src = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  const want = selector.replace(/\s+/g, " ").trim();
  let i = 0;
  let preludeStart = 0;
  while (i < src.length) {
    if (src[i] !== "{") {
      i++;
      continue;
    }
    const prelude = src.slice(preludeStart, i).replace(/\s+/g, " ").trim();
    let j = i + 1;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      j++;
    }
    if (!prelude.startsWith("@") && prelude.split(",").map((s) => s.trim()).includes(want)) {
      for (const raw of src.slice(i + 1, j - 1).split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const prop = raw.slice(0, k).trim();
        const value = raw.slice(k + 1).replace(/\s+/g, " ").trim();
        if (prop && value) out.set(prop, value);
      }
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/**
 * A length the rule yields, resolving a `var(--x, Npx)` fallback.
 *
 * The fallback is load-bearing, not decoration: it is what the shell paints when the
 * TS publisher is not mounted, so the assertion is about the same number either way.
 * `p0-theme-tokens.test.ts` separately proves the publisher really exists.
 */
function len(selector: string, prop: string): number {
  const v = decls(selector).get(prop);
  if (v === undefined) throw new Error(`${selector} declares no ${prop}`);
  const m = /^(?:var\(--[a-z][a-z0-9-]*,\s*)?(\d+(?:\.\d+)?)px\)?$/.exec(v);
  if (!m) throw new Error(`${selector} ${prop} is not a px length: ${v}`);
  return Number(m[1]);
}

function varOf(selector: string, prop: string): string {
  const v = decls(selector).get(prop);
  if (v === undefined) throw new Error(`${selector} declares no ${prop}`);
  return v;
}

/** A §5.1.3 / §规格 sentence, or throw: a reworded spec must break here. */
function docLine(doc: string, needle: string): string {
  const line = doc.split(/\r\n|\n/).find((l) => l.includes(needle));
  if (!line) throw new Error(`the design doc no longer states 「${needle}」`);
  return line;
}

/* The bar's rules are written as one flat compound selector each, not as descendants of
   `.mob-toolbar` — so the children are spelled out, not composed. */
const BAR = '.app[data-ui-mode="mobile"] .mob-toolbar';
const BTN = '.app[data-ui-mode="mobile"] .mob-toolbar__btn';
const MODES = '.app[data-ui-mode="mobile"] .mob-toolbar__modes';

describe("the doc still states the numbers F-13 implements", () => {
  it("《01》 §5.1.3: 移动工具条 56px with a 44×44 button", () => {
    const row = docLine(DOC01, "| 移动工具条 |");
    expect(Number(/(\d+)px/.exec(row)![1])).toBe(MOB_TOOLBAR_H_PX);
    expect(Number(/按钮\s*(\d+)×(\d+)/.exec(row)![1])).toBe(MOB_TOUCH_PX);
  });

  it("《02》 §6: a 38–40 visual box inside a 44×44 hit zone", () => {
    const line = docLine(DOC02, "工具栏 56px");
    expect(line).toMatch(/视觉\s*38–(\d+)px/);
    expect(Number(/视觉\s*38–(\d+)px/.exec(line)![1])).toBe(MOB_BTN_VISUAL_PX);
    expect(Number(/实际热区\s*(\d+)×(\d+)/.exec(line)![1])).toBe(MOB_TOUCH_PX);
    // The mode segments are icons now, and the doc asks for that in words.
    expect(docLine(DOC02, "模式按钮从")).toMatch(/三枚图标/);
    expect(docLine(DOC02, "保存使用线性图标")).toMatch(/线性图标/);
  });

  it("《02》 §7: radius 16, handle 38×4, row 49, footer 32", () => {
    const spec = docLine(DOC02, "Sheet 圆角 16px");
    expect(Number(/圆角\s*(\d+)px/.exec(spec)![1])).toBe(MOB_SHEET_RADIUS_PX);
    expect(Number(/把手\s*(\d+)×(\d+)/.exec(spec)!.slice(1).map(Number)[0])).toBe(MOB_SHEET_HANDLE_W_PX);
    expect(Number(/把手\s*(\d+)×(\d+)/.exec(spec)!.slice(1).map(Number)[1])).toBe(MOB_SHEET_HANDLE_H_PX);
    expect(Number(/行高\s*(\d+)px/.exec(spec)![1])).toBe(MOB_SHEET_ROW_H_PX);
    expect(Number(/底部按钮\s*(\d+)px/.exec(spec)![1])).toBe(MOB_SHEET_BTN_H_PX);
    // …and the focus rule the sheet implements in two effects.
    expect(docLine(DOC02, "打开时焦点移入 Sheet")).toMatch(/关闭后回到标题按钮/);
  });

  it("《02》 §6 keeps 查找 / 设置 / 导出 in the ⋯, and 《01》 §5.5 names the full row set", () => {
    expect(docLine(DOC02, "设置/导出/查找收进")).toMatch(/收进.{0,3}⋯/);
    const list = /const OVERFLOW_CMDS = \[([^\]]*)\]/.exec(BAR_TS);
    if (!list) throw new Error("mobileToolbar.ts no longer has an OVERFLOW_CMDS list");
    const ids = [...list[1]!.matchAll(/"([a-z]+\.[a-zA-Z]+)"/g)].map((m) => m[1]!);
    // 《01》 §5.5 is the authority for *which* rows the phone gets; the bar must carry every
    // one of them, in the order the doc lists them. A reworded spec line breaks here rather
    // than leaving the mobile shell silently down three entries (the original F-13 failure).
    const OVERFLOW_BY_DOC_NAME: Record<string, string> = {
      设置: "view.settings",
      导出: "view.exportHtml",
      查找: "find.inDoc",
      切换主题: "view.themeToggle",
    };
    const spec = docLine(DOC01, "提供：设置、导出 HTML、查找、切换主题");
    const named = Object.keys(OVERFLOW_BY_DOC_NAME).filter((n) => spec.includes(n));
    expect(named.length, "《01》 §5.5 stopped naming the ⋯ rows").toBe(4);
    const wanted = named.map((n) => OVERFLOW_BY_DOC_NAME[n]!);
    for (const id of wanted) expect(ids, `《01》 §5.5 asks for ${id} in the ⋯`).toContain(id);
    expect(
      ids.filter((id) => wanted.includes(id)),
      "the documented rows must keep the documented order",
    ).toEqual(wanted);
    // 打印 is the one addition: the command exists, and its only other entry is the preview
    // toolbar's `⋯`, which a phone in 源码 mode never shows.
    expect(ids.filter((id) => !wanted.includes(id))).toEqual(["view.printDoc"]);
  });
});

describe("the numbers are stated once and published, not restated", () => {
  it("every --mob-* app.css reads is a runtime token mobileLayout publishes", () => {
    const published = Object.keys(MOB_CSS_VARS);
    // app.css may only consume tokens the module publishes…
    const consumed = new Set<string>();
    for (const m of APP_CSS.matchAll(/var\((--mob-[a-z-]+)/g)) consumed.add(m[1]!);
    const unclaimed = [...consumed].filter((t) => !published.includes(t));
    expect(unclaimed, "app.css reads tokens nobody publishes: " + unclaimed.join(", ")).toEqual([]);
    // …and the reverse direction matters too: an unpublished constant is a number
    // the stylesheet silently ignores (the F-01 shape, one layer up).
    const unused = published.filter((t) => !consumed.has(t));
    expect(unused, "published but never consumed: " + unused.join(", ")).toEqual([]);
    // They are runtime tokens, so the token test's 例外 applies and no theme owns them.
    const missing = published.filter((t) => !RUNTIME_TOKENS.includes(t));
    expect(missing, "not in RUNTIME_TOKENS: " + missing.join(", ")).toEqual([]);
  });

  it("every fallback in app.css equals the constant the publisher interpolates", () => {
    // A fallback that drifts is the quiet half of F-01: the declaration stays valid, the
    // shell just paints a different size whenever the publisher is not mounted.
    const style = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    const seen = new Set<string>();
    for (const m of style.matchAll(/var\((--mob-[a-z-]+),\s*(\d+(?:\.\d+)?)(px|vh)\)/g)) {
      const token = m[1]!;
      const published = MOB_CSS_VARS[token];
      expect(published, `${token} has no published value`).toBe(`${m[2]}${m[3]}`);
      seen.add(token);
    }
    const neverUsed = Object.keys(MOB_CSS_VARS).filter((t) => !seen.has(t));
    expect(neverUsed, "published but never read with a fallback: " + neverUsed.join(", ")).toEqual([]);
  });

  it("the mobile block spells no touch size as a bare literal", () => {
    // A literal 44/40/49/32 outside the `var(--x, N)` form is a second source of truth:
    // editing `mobileLayout.ts` would then move half the shell.
    const block = APP_CSS.slice(APP_CSS.indexOf("/* F-13 (§5.1.3"), APP_CSS.indexOf("/* ---------------- sidebar as a drawer"));
    const bare = [...block.matchAll(/(?:^|\n)\s*(?:width|height|min-height|min-width|top|bottom):\s*(44|40|49|32)px/gm)];
    expect(bare.map((m) => m[0].trim())).toEqual([]);
  });
});

describe("40 visual and 44 hit are different numbers on purpose", () => {
  it("the hit zone is larger than the box, and both fit the 56px bar", () => {
    expect(MOB_TOUCH_PX).toBeGreaterThan(MOB_BTN_VISUAL_PX);
    expect(MOB_BTN_VISUAL_PX).toBeGreaterThanOrEqual(38);
    expect(MOB_TOOLBAR_H_PX - MOB_TOUCH_PX).toBeGreaterThanOrEqual(0);
    // The pseudo-element is centred by top/bottom clamps, which is what keeps a tap
    // below the bar on the first text line instead of on 保存.
    expect(len(BTN + "::after", "height")).toBe(MOB_TOUCH_PX);
    expect(len(BTN + "::after", "width")).toBe(MOB_TOUCH_PX);
    expect(len(BTN + "::after", "top")).toBe((MOB_TOOLBAR_H_PX - MOB_TOUCH_PX) / 2);
    expect(len(BTN + "::after", "bottom")).toBe((MOB_TOOLBAR_H_PX - MOB_TOUCH_PX) / 2);
    expect(decls(BTN).get("position")).toBe("relative");
    expect(decls(BTN + "::after").get("position")).toBe("absolute");
    expect(decls(BTN + "::after").get("content")).toBe('""');
  });

  it("sibling spacing keeps two 44px zones from overlapping", () => {
    // SC 2.5.8's spacing exception is not available on a 6px-gap bar, so the zones must
    // fit between centres instead.
    expect(len(BAR, "height")).toBe(MOB_TOOLBAR_H_PX);
    const barGap = len(BAR, "gap");
    const modeGap = len(MODES, "gap");
    expect(MOB_BTN_VISUAL_PX + barGap).toBeGreaterThanOrEqual(MOB_TOUCH_PX);
    expect(MOB_BTN_VISUAL_PX + modeGap).toBeGreaterThanOrEqual(MOB_TOUCH_PX);
    // The footer buttons are the one place the artboard is below the floor (32 < 44),
    // which is exactly why they carry a hot zone too.
    expect(MOB_SHEET_BTN_H_PX).toBeLessThan(MOB_TOUCH_PX);
    expect(len(".mob-sheet__btn", "height")).toBe(MOB_SHEET_BTN_H_PX);
    expect(len(".mob-sheet__btn::after", "height")).toBe(MOB_TOUCH_PX);
  });

  it("the sheet's own box matches §7 and its row beats the floor", () => {
    // 《02》: 「圆角 16px 顶部」 — only the two top corners, so the sheet sits flush.
    const radius = varOf(".mob-sheet", "border-radius").replace(/,\s+/g, ",");
    expect(radius.split(/\s+/)).toEqual([
      "var(--mob-sheet-radius,16px)",
      "var(--mob-sheet-radius,16px)",
      "0",
      "0",
    ]);
    expect(len(".mob-sheet__handle", "width")).toBe(MOB_SHEET_HANDLE_W_PX);
    expect(len(".mob-sheet__handle", "height")).toBe(MOB_SHEET_HANDLE_H_PX);
    expect(len(".mob-sheet__row", "min-height")).toBe(MOB_SHEET_ROW_H_PX);
    expect(MOB_SHEET_ROW_H_PX).toBeGreaterThanOrEqual(MOB_TOUCH_PX);
    // The row's closer is a separate target (《02》: 脏点与关闭分离) and is 44 wide.
    expect(len(".mob-sheet__rowx", "width")).toBe(MOB_TOUCH_PX);
  });

  it("the floating layers stay in order", () => {
    const z = (sel: string) => Number(decls(sel).get("z-index"));
    expect(z(".mob-sheet-mask")).toBeGreaterThan(z(BAR)); // the caret must read as opened
    expect(z(".mob-sheet")).toBeGreaterThan(z(".mob-sheet-mask"));
    expect(z(".mob-menu")).toBeGreaterThan(z(BAR));
    expect(z(".mob-sheet-mask")).toBeLessThan(200); // toast: 关闭全部's undo stays visible
    expect(z(".mob-menu")).toBeLessThan(200);
  });
});

describe("the switcher only exists when it can do something", () => {
  it("one tab is not a switcher, two is (FR-nav-06)", () => {
    expect(tabSwitcherEnabled(0)).toBe(false);
    expect(tabSwitcherEnabled(1)).toBe(false);
    expect(tabSwitcherEnabled(2)).toBe(true);
    expect(tabSwitcherEnabled(25)).toBe(true);
    // The bar reflects the predicate in markup instead of hiding the affordance with CSS.
    expect(BAR_TS).toMatch(/aria-disabled=\{!switchable\}/);
    expect(BAR_TS).toMatch(/onClick=\{\(\) => switchable && setSheetOpen\(true\)\}/);
  });
});

describe("no emoji survives in the mobile shell", () => {
  it("the bar and the sheet draw strokes, and the glyph set is shared with Welcome", () => {
    // U+1F300–U+1FAFF and the misc-symbols block: the ranges 💾 (U+1F4BE) lives in.
    // Comments are stripped first — mobileToolbar.tsx *quotes* the emoji it replaced to
    // explain the fix, and only the shipped markup has to be free of it.
    const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
    expect(code(BAR_TS)).not.toMatch(emoji);
    expect(code(SHEET_TS)).not.toMatch(emoji);
    for (const glyph of ["menu", "chevron-down", "save", "dots", "close", "check"]) {
      expect(ICONS_TS, `icons.tsx lost the ${glyph} glyph`).toContain(`"${glyph}"`);
    }
    // One grid + currentColor is what makes a 22px toolbar icon and a 14px Welcome icon
    // the same drawing — the reason the emoji could never join the system.
    expect(ICONS_TS).toMatch(/viewBox="0 0 24 24"/);
    expect(ICONS_TS).toMatch(/aria-hidden/);
    expect(MOB_ICON_PX).toBe(22);
    expect(BAR_TS).toMatch(/size=\{MOB_ICON_PX\}/);
  });

  it("the mode segments carry icons and full names, not S / 1 / 2", () => {
    for (const glyph of ["code", "columns", "eye"]) expect(BAR_TS).toContain(`icon: "${glyph}"`);
    expect(BAR_TS).toMatch(/aria-label=\{t\(m\.labelKey\)\}/);
    expect(BAR_TS).toMatch(/aria-pressed=\{mode === m\.id\}/);
    expect(BAR_TS).not.toMatch(/>\s*[S12]\s*</);
    // The desktop 模式切换 uses a group with the same label, so the shell says it once.
    expect(BAR_TS).toMatch(/role="group" aria-label=\{t\("status\.modeGroup"\)\}/);
  });

  it("the sheet closes through the guarded helpers, not a local close", () => {
    // A sheet that dropped a dirty buffer would be the one place FR-file-08 does not hold.
    expect(SHEET_TS).toMatch(/import \{ closeAllTabs, closeOtherTabs, closeTab \} from "\.\.\/fs\/docs\.js"/);
    expect(SHEET_TS).not.toMatch(/useTabs\.getState\(\)\.close\(/);
    expect(MOBS).toMatch(/export function tabSwitcherEnabled/);
  });
});
