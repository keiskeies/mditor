/**
 * §5.4 弹层定位契约（纯函数 + 样式对账）— `panels/popupPlacement.ts` 的数字来源。
 *
 * 定位是算术，不是像素比对：`placeCursorPopup` 与 `placeAnchoredPopup` 吃「视口 + 弹层盒子 +
 * 锚点」，吐 `left`/`top`/是否翻转，全部可以在无布局环境里精确断言。把边界放在这里，是因为
 * jsdom 的 `offsetWidth`/`offsetHeight` 恒为 0，DOM 侧只能证明「内联样式确实写到了元素上」，
 * 证不出「夹取发生在哪一像素」。运行时 computed style 属于 §6.5 Playwright，本轮如实登记。
 *
 * 三个常量都不允许是拍的：
 *  - `POPUP_EDGE_PX` 必须是《01》§5.1.3 间距令牌表里的一步（这里解析文档原文，不重抄数字）；
 *  - `POPUP_MIN_W_PX` 必须是两份样式表里两个 `min-width` 的较小者 —— 拿更窄的那个夹取只可能
 *    把菜单推得过左，不可能让它压出右边缘，反之会留下松弛；
 *  - 弹层的高度上限来自 `tauri.conf.json` 的 `minHeight`：窗口不可能比这更矮，所以「翻转后仍
 *    放不下」这一支只有在 minHeight 下才需要兜底，数字必须有出处。
 *
 * 翻转优先于滚动是设计判断（模块头写了为什么），因此它必须是可断言的行为，而不是一句注释。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import confJson from "../src-tauri/tauri.conf.json";
import {
  POPUP_EDGE_PX,
  POPUP_HANG_PX,
  POPUP_MIN_W_PX,
  placeAnchoredPopup,
  placeCursorPopup,
  type PopupViewport,
} from "../src/panels/popupPlacement.js";

// cast, not a literal type: the point is to *assert* the shape at runtime, so a missing key
// shows up as a readable test failure rather than a compile error (same shape as
// m4-config-contract).
interface WindowConf {
  minWidth?: number;
  minHeight?: number;
}
const mainWindow = (confJson as { app?: { windows?: WindowConf[] } }).app?.windows?.[0];

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const PREVIEW_CSS = read("../src/preview/preview.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");

/** The §5.1.3 间距令牌 row, parsed rather than restated: a reworded doc fails loudly here. */
function docSpacingScale(): number[] {
  const line = DOC01.split("\n").find((l) => l.startsWith("间距令牌："));
  expect(line, "《01》§5.1.3 still has a 间距令牌 line").toBeTruthy();
  // Only the scale's own backticked group, not the whole line: the same sentence also lists the
  // radii (`4`/`6`/`8`), and counting those as spacing steps would let a radius justify the gap.
  const scale = /间距令牌：`([^`]+)`/.exec(line!)?.[1] ?? "";
  expect(scale, "the spacing scale states its steps in one backtick group").not.toBe("");
  const nums = Array.from(scale.matchAll(/\d+/g), (m) => Number(m[0]));
  expect(nums.length, "the spacing scale lists its steps").toBeGreaterThan(3);
  expect(nums.every(Number.isFinite), `spacing scale parses to numbers: ${scale}`).toBe(true);
  return nums;
}

/** The `min-width` a selector declares, as a number. */
function minWidthOf(css: string, selector: string): number {
  const rule = new RegExp(`\\${selector}\\s*\\{[^}]*min-width:\\s*(\\d+)px`).exec(css);
  expect(rule, `${selector} declares a min-width in px`).not.toBeNull();
  return Number(rule![1]);
}

/** A viewport the app can actually be resized to. */
const VP: PopupViewport = { width: 1240, height: 780 };
const BOX = { width: 210, height: 168 };

const px = (v: string | number | undefined): number => {
  expect(typeof v, "placement writes px strings").toBe("string");
  expect(String(v).endsWith("px"), `${v} is a px value`).toBe(true);
  return Number(String(v).replace("px", ""));
};

/* ------------------------------------------------------------------ */
/* 1. the constants trace to the documents and stylesheets             */
/* ------------------------------------------------------------------ */

describe("placement constants have a source", () => {
  it("keeps the edge gap on the document's spacing scale", () => {
    expect(docSpacingScale()).toContain(POPUP_EDGE_PX);
  });

  it("trusts the narrower of the two popups' own minimum widths", () => {
    const ctx = minWidthOf(APP_CSS, ".ctxmenu");
    const mob = minWidthOf(APP_CSS, ".mob-menu");
    const preview = minWidthOf(PREVIEW_CSS, ".preview-more");
    expect(POPUP_MIN_W_PX).toBe(Math.min(ctx, mob, preview));
    // And not larger than any of them: an over-wide guess leaves slack against the right edge.
    expect(POPUP_MIN_W_PX).toBeLessThanOrEqual(Math.min(ctx, mob, preview));
  });

  it("hangs the menu the 2px the retired CSS anchor used to state", () => {
    // `.preview-more` used to carry `top: calc(100% + 2px)`. The number survives as a constant
    // so the popup does not silently move 2px on a slice about coordinates; 2 is below the
    // §5.1.3 scale, which is what `p0-target-size` already records for the bar's own 2px gaps.
    expect(POPUP_HANG_PX).toBe(2);
    expect(PREVIEW_CSS).not.toMatch(/\.preview-more\s*\{[^}]*calc\(100% \+ 2px\)/);
  });

  it("measures the worst case against the window the app cannot shrink below", () => {
    expect(mainWindow?.minHeight, "tauri.conf.json states a minHeight").toBeTruthy();
    // A menu taller than the whole minimum window is the only case that may scroll, so this is
    // the number the "flip was not enough" branch has to be reasoned against.
    expect(mainWindow?.minHeight).toBe(360);
  });
});

/* ------------------------------------------------------------------ */
/* 2. cursor-anchored: the two right-click menus                       */
/* ------------------------------------------------------------------ */

describe("placeCursorPopup", () => {
  it("opens at the cursor when both axes have room", () => {
    const p = placeCursorPopup(BOX, { x: 400, y: 300 }, VP);
    expect(px(p.style.left)).toBe(400);
    expect(px(p.style.top)).toBe(300);
    expect(p.flipped).toBe(false);
    expect(p.scrolls).toBe(false);
    expect(p.style.overflowY).toBeUndefined();
  });

  it("clamps the right edge instead of letting the menu hang past the window", () => {
    const p = placeCursorPopup(BOX, { x: VP.width - 10, y: 100 }, VP);
    expect(px(p.style.left)).toBe(VP.width - BOX.width - POPUP_EDGE_PX);
    expect(px(p.style.left) + BOX.width).toBeLessThanOrEqual(VP.width - POPUP_EDGE_PX);
  });

  it("never pushes the menu off the left edge either", () => {
    // A 2 560px-wide box in a 560px window: both clamps bind at once, and the low one must win
    // rather than the arithmetic going negative (`Math.min(…, width - w - edge)` is negative).
    const p = placeCursorPopup({ width: 2560, height: 100 }, { x: 0, y: 100 }, { width: 560, height: 780 });
    expect(px(p.style.left)).toBe(POPUP_EDGE_PX);
  });

  it("flips above the cursor when the menu would run past the bottom", () => {
    // The case §19.4 registered: right-clicking the last rows of the tree in a short window.
    const vp: PopupViewport = { width: 560, height: 360 };
    const p = placeCursorPopup({ width: 210, height: 200 }, { x: 60, y: 300 }, vp);
    expect(p.flipped).toBe(true);
    // Flipping keeps the popup's *bottom* on the anchor — that is the difference between a flip
    // and a clamp, and it is the whole reason flip is tried before scroll.
    expect(px(p.style.top) + 200).toBe(300);
    expect(p.scrolls).toBe(false);
    expect(p.style.overflowY).toBeUndefined();
  });

  it("does not flip on the boundary where the menu still fits", () => {
    const vp: PopupViewport = { width: 560, height: 360 };
    const h = vp.height - 300 - POPUP_EDGE_PX;
    expect(placeCursorPopup({ width: 210, height: h }, { x: 60, y: 300 }, vp).flipped).toBe(false);
    expect(placeCursorPopup({ width: 210, height: h + 1 }, { x: 60, y: 300 }, vp).flipped).toBe(true);
  });

  it("scrolls only when neither direction fits, and clamps a flipped overflow to the top edge", () => {
    const vp: PopupViewport = { width: 560, height: 360 };
    const p = placeCursorPopup({ width: 210, height: 500 }, { x: 60, y: 340 }, vp);
    expect(p.flipped, "500px does not fit below, so it flips").toBe(true);
    // Flipping alone would put the top at 340 − 500 = −160: the clamp is what keeps row 1 on
    // screen, and the scroll box is what keeps the last row reachable.
    expect(px(p.style.top)).toBe(POPUP_EDGE_PX);
    expect(p.scrolls).toBe(true);
    expect(p.style.overflowY).toBe("auto");
    expect(px(p.style.maxHeight)).toBe(vp.height - POPUP_EDGE_PX * 2);
  });

  it("treats an unmeasured box as the CSS minimum, not as zero", () => {
    // `offsetWidth` is 0 in a layout-less environment and 0 until the first style lands. With 0
    // the clamp is `width - 0 - edge`, i.e. the menu's *right* edge would be allowed to sit at the
    // cursor and the whole 210px menu would hang off the left of it.
    const p = placeCursorPopup({ width: 0, height: 0 }, { x: 1100, y: 100 }, VP);
    expect(px(p.style.left)).toBe(VP.width - POPUP_MIN_W_PX - POPUP_EDGE_PX);
  });
});

/* ------------------------------------------------------------------ */
/* 3. element-anchored: the preview's 「⋯」                             */
/* ------------------------------------------------------------------ */

describe("placeAnchoredPopup", () => {
  // A ⋯ button in the top-right of a Split pane: rect 1 044…1 068 × 66…90.
  const TRIGGER = { below: 90 + POPUP_HANG_PX, popupRightAt: 1068, flipTop: 66 - POPUP_HANG_PX };

  it("hangs below the trigger, right-aligned to it", () => {
    const p = placeAnchoredPopup(BOX, TRIGGER, VP);
    expect(px(p.style.top)).toBe(92);
    expect(px(p.style.left)).toBe(TRIGGER.popupRightAt - BOX.width);
    expect(p.flipped).toBe(false);
    expect(p.style.overflowY).toBeUndefined();
  });

  it("keeps the right edge when the trigger is near the window's right border", () => {
    // The common case: 「⋯」 is the last control in the bar, so right-alignment is always legal
    // and the popup must not shift left just because a clamp was available.
    const p = placeAnchoredPopup(BOX, { ...TRIGGER, popupRightAt: VP.width - 8 }, VP);
    expect(px(p.style.left)).toBe(VP.width - 8 - BOX.width);
  });

  it("pins the left edge instead when right-alignment would cross the gap", () => {
    const p = placeAnchoredPopup(BOX, { ...TRIGGER, popupRightAt: 120 }, { width: 560, height: 780 });
    expect(px(p.style.left)).toBe(POPUP_EDGE_PX);
    expect(px(p.style.left) + POPUP_MIN_W_PX).toBeLessThanOrEqual(560);
  });

  it("keeps the menu below the ⋯ and scrolls it, because the room above is smaller", () => {
    // The 「⋯」 is ~70px from the top of the window, so at the 360px floor there are 268px below
    // it and 62px above it. Flipping would move the menu off its own button, put it against the
    // top edge and still leave the bottom of the window empty; truncating in place keeps its top
    // on the button — what a native menubutton menu does. `p1-popup-placement-dom` covers the
    // other side of the rule, where the trigger sits low enough that a rise is the better answer.
    const vp: PopupViewport = { width: 560, height: 360 };
    expect(placeAnchoredPopup(BOX, TRIGGER, vp).flipped).toBe(false);

    const tall = { width: 210, height: 300 };
    const p = placeAnchoredPopup(tall, TRIGGER, vp);
    expect(p.flipped, "62px above cannot hold 300px, so it does not flip").toBe(false);
    expect(px(p.style.top), "the top edge stays on the trigger").toBe(TRIGGER.below);
    expect(p.scrolls).toBe(true);
    expect(p.style.overflowY).toBe("auto");
    expect(px(p.style.maxHeight)).toBe(vp.height - POPUP_EDGE_PX - TRIGGER.below);
  });

  it("raises the menu when the trigger sits low enough that it fits above", () => {
    // A ⋯ near the bottom of the pane (the same bar, in a taller layout): 294px above, 30px below.
    const vp: PopupViewport = { width: 560, height: 360 };
    const low = { below: 324 + POPUP_HANG_PX, popupRightAt: 552, flipTop: 300 - POPUP_HANG_PX };
    const p = placeAnchoredPopup({ width: 210, height: 250 }, low, vp);
    expect(p.flipped).toBe(true);
    // The raised popup's *bottom* is on the trigger's top edge, and the clamp stays out of it.
    expect(px(p.style.top) + 250).toBe(low.flipTop);
    expect(p.style.overflowY).toBeUndefined();
    // The boundary: a box that fits above *exactly* is not a box that needs scrolling.
    expect(placeAnchoredPopup({ width: 210, height: low.flipTop - POPUP_EDGE_PX }, low, vp).flipped).toBe(true);
  });

  it("scrolls within the room under the button when the popup is taller than that room", () => {
    const vp: PopupViewport = { width: 560, height: 360 };
    const p = placeAnchoredPopup({ width: 210, height: 400 }, TRIGGER, vp);
    expect(p.scrolls).toBe(true);
    // Never the whole viewport: the menu's top belongs to the button, so the scroll box is the
    // space that is left under it, not the window.
    expect(px(p.style.maxHeight)).toBe(vp.height - POPUP_EDGE_PX - TRIGGER.below);
    expect(px(p.style.maxHeight)).toBeLessThan(vp.height - POPUP_EDGE_PX * 2);
  });
});

/* ------------------------------------------------------------------ */
/* 4. the four popups agree, and the dead clamp stays dead             */
/* ------------------------------------------------------------------ */

describe("the shell has one placement, not four", () => {
  it("never re-invents the horizontal clamp at the call site", () => {
    // The tab strip used to write `Math.min(ctx.x, window.innerWidth - 220)` in its JSX. A clamp
    // living in a component is a second authority that can (and did) disagree with both the CSS
    // minimum and the shared edge gap, and it cannot see the popup's real height at all.
    for (const file of ["../src/panels/tabs.tsx", "../src/panels/sidebar.tsx"]) {
      expect(read(file), `${file} delegates placement`).not.toMatch(/innerWidth\s*-\s*\d+/);
    }
    expect(read("../src/panels/sidebar.tsx")).not.toMatch(/style=\{\{\s*left:\s*ctx\.x/);
  });

  it("places every floating popup with the same mechanism", () => {
    // `.ctxmenu` was already `fixed`; `.preview-more` had to stop being `absolute` for the two to
    // share one coordinate space. A third popup added as `absolute` would read these same numbers
    // against a container origin and land one toolbar off target — silently.
    expect(APP_CSS).toMatch(/\.ctxmenu\s*\{[^}]*position:\s*fixed/);
    expect(PREVIEW_CSS).toMatch(/\.preview-more\s*\{[^}]*position:\s*fixed/);
  });

  it("leaves the mobile 「⋯」 where CSS already put it, because it cannot overflow", () => {
    // Not wired on purpose, and the reason is a measurement rather than a hunch. Every number is
    // read from the file that owns it: the row count is the overflow list itself, the row height is
    // the CSS the rows declare, the bar height is the constant the bar's own custom property is
    // built from, and the floor is the window the app cannot be resized below. Add a fourth
    // overflow command and this fails — which is the point: that is exactly when the popup starts
    // being able to overflow and the decision has to be revisited.
    const toolbar = read("../src/panels/mobileToolbar.tsx");
    const rows = Number(
      (/OVERFLOW_CMDS\s*=\s*\[([^\]]*)\]/.exec(toolbar)?.[1] ?? "").split(",").filter(Boolean).length,
    );
    expect(rows, "the overflow list is readable").toBeGreaterThan(0);
    const touch = Number(/--mob-touch,\s*(\d+)px/.exec(APP_CSS)?.[1]);
    const barTop = Number(/--mob-bar-h,\s*(\d+)px/.exec(APP_CSS)?.[1]);
    const minHeight = mainWindow?.minHeight ?? 0;
    expect(touch, ".mob-menu__item keeps the §5.1.3 44px touch row").toBeGreaterThan(0);
    expect(rows * touch + barTop, `${rows} rows under a ${barTop}px bar`).toBeLessThan(minHeight);
    expect(APP_CSS).toMatch(/\.mob-toolbar\s*\{[^}]*position:\s*sticky/);
  });
});
