/**
 * F-13 mobile toolbar + tab-sheet geometry (《01》 §5.1 MobileToolbar row,
 * 《02》 §6 移动端 / 直出 and §7 移动端 / 标签选择 Sheet).
 *
 * Same reason as `paletteGeometry.ts` (裁决 19): two of these numbers are load-bearing
 * across files, so they cannot live only in the stylesheet.
 *
 *  - 44 is the touch target. 《02》 §6 splits it in two — 「每个按钮视觉 38–40px，
 *    实际热区 44×44」 — so the visual box and the hit box are *different numbers on
 *    purpose*, and a stylesheet that quietly re-uniforms them at 36 (which is what
 *    the old CSS did) drops the shell back under WCAG 2.2 SC 2.5.8 without changing
 *    any element's look. The p0-target-size suite asserts the floor for the shipped
 *    buttons; `p1-mobile-sheet` asserts the 44 for every control F-13 introduces.
 *  - 56 is the toolbar height that `--drawer-top` already hardcodes for the drawer's
 *    offset, so the toolbar and the drawer would disagree the moment either changed.
 *
 * `MOB_BTN_VISUAL_PX` takes the upper bound of the 38–40 band: inside a 56px bar the
 * extra 2px costs nothing and the icon reads at 22px.
 */
export const MOB_TOOLBAR_H_PX = 56; // 工具条 56px
export const MOB_BTN_VISUAL_PX = 40; // 视觉 38–40px
export const MOB_TOUCH_PX = 44; // 实际热区 44×44
export const MOB_ICON_PX = 22; // 模式/保存图标（线性，非 emoji）

/* 《02》 §7 「Sheet 圆角 16px 顶部、拖拽把手 38×4、行高 49px、底部按钮 32px」 */export const MOB_SHEET_RADIUS_PX = 16;
export const MOB_SHEET_HANDLE_W_PX = 38;
export const MOB_SHEET_HANDLE_H_PX = 4;
export const MOB_SHEET_ROW_H_PX = 49;
export const MOB_SHEET_BTN_H_PX = 32;
/** The sheet's own maximum height, so a long tab list scrolls instead of eating the editor. */
export const MOB_SHEET_MAX_VH = 60;

/**
 * F-23 移动端底部快速格式条 (《01》 §6.3 「移动端底部快速格式条（可选）」).
 *
 * The bar shares the toolbar's visual/hit-box pair — one touch language for the whole
 * mobile shell — but is shorter: it holds one row of icon buttons over the keyboard, and
 * every extra pixel is taken from the editing surface.
 */
export const MOB_FORMAT_BAR_H_PX = 48;

/** Published on the toolbar so app.css composes them instead of restating them. */
export const MOB_CSS_VARS: Record<string, string> = {
  "--mob-bar-h": `${MOB_TOOLBAR_H_PX}px`,
  "--mob-fmt-bar-h": `${MOB_FORMAT_BAR_H_PX}px`,
  "--mob-btn": `${MOB_BTN_VISUAL_PX}px`,
  "--mob-touch": `${MOB_TOUCH_PX}px`,
  "--mob-sheet-radius": `${MOB_SHEET_RADIUS_PX}px`,
  "--mob-handle-w": `${MOB_SHEET_HANDLE_W_PX}px`,
  "--mob-handle-h": `${MOB_SHEET_HANDLE_H_PX}px`,
  "--mob-row-h": `${MOB_SHEET_ROW_H_PX}px`,
  "--mob-sheet-btn-h": `${MOB_SHEET_BTN_H_PX}px`,
  "--mob-sheet-max-h": `${MOB_SHEET_MAX_VH}vh`,
};

/**
 * Whether the tab entry in the toolbar is a switcher at all.
 *
 * With one tab (or none) the title is just the document's name: opening a sheet that
 * lists a single row you are already on is an affordance that goes nowhere, and
 * FR-nav-06 forbids those. Two or more tabs is exactly the case 《02》 §7 exists for.
 */
export function tabSwitcherEnabled(tabCount: number): boolean {
  return tabCount >= 2;
}
