/**
 * Preview-toolbar collapse bands (§3.2 F-05, 页面设计稿 artboard 3).
 *
 * F-05's complaint is arithmetic: six groups of content inside a 32px row that is only
 * as wide as the preview half of a split. The doc's fix is 「窄于 420px 时折叠为图标，
 * 窄于 320px 收进 ⋯」 — two thresholds that decide *which controls exist in the bar*,
 * not merely how wide they are drawn. That cannot be done in CSS (a label cannot be
 * moved into another element's popup), so the decision is made here and the component
 * renders accordingly.
 *
 * Ruling 19 again: the numbers live in TypeScript so vitest can see them (`css:false`
 * makes a stylesheet value untestable), and the CSS reads the band off
 * `[data-band]` rather than repeating a breakpoint that could drift from this one.
 */
import { PREVIEW_MIN_WIDTH_PX } from "./previewLayout.js";

/** Controls keep their text labels down to this bar width. */
export const TOOLBAR_LABELS_MIN_PX = 420;

/**
 * Below this, even the icon row no longer fits, so the controls move into 「⋯」.
 * Deliberately the same figure as the pane's split floor (`previewLayout.ts`): the
 * toolbar only has to cope with widths the pane can actually be given.
 */
export const TOOLBAR_MENU_MAX_PX = PREVIEW_MIN_WIDTH_PX;

export type ToolbarBand = "wide" | "icon" | "menu";

/**
 * Which layout the bar gets for a given inner width.
 *
 * `0` means "not measured yet" — a browser fires the first `ResizeObserver` callback
 * before paint, so a real pane always reports a real width here, and 0 is what an
 * environment without layout (jsdom, a detached node) sees. Treating that as `wide`
 * keeps the full row addressable instead of collapsing the UI on an unknown.
 */
export function toolbarBand(widthPx: number): ToolbarBand {
  if (!(widthPx > 0) || widthPx >= TOOLBAR_LABELS_MIN_PX) return "wide";
  return widthPx >= TOOLBAR_MENU_MAX_PX ? "icon" : "menu";
}

/** The font readout: the scale is stored as a factor, shown as a whole percentage. */
export function fontPercent(scale: number): number {
  return Math.round(scale * 100);
}
