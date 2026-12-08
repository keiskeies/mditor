/**
 * Responsive shell model (优化设计文档 §5.5.1, F-02 / F-03).
 *
 * The old rules were `@media (max-width: 599px) { .menubar, .tabbar { display:none } }`
 * plus `.statusbar { display:none }` across 600–1023px. Two things went wrong:
 *
 *   - 560–599px is a *legal desktop window* (`src-tauri/tauri.conf.json` minWidth
 *     is 560), and a narrow window is not a phone — `MobileToolbar` only mounts
 *     when the bridge reports `uiMode: "mobile"`, so nothing replaced the chrome
 *     that was hidden (F-02: no way to open a file, save, switch mode or close a tab).
 *   - the statusbar is the only permanent entry point for 模式切换 / 缩放 / 行列,
 *     and hiding it wholesale left no replacement at all (F-03).
 *
 * The model therefore separates the two axes that were conflated:
 *
 *   *shell*  — who owns the top of the window. Only the bridge knows this
 *              (`uiMode`), so the phone-only hiding rules hang on
 *              `.app[data-ui-mode="mobile"]` and never on a media query alone
 *              (§5.5.1 「移动专用隐藏规则必须限定 .app[data-ui-mode="mobile"]」).
 *   *width*  — what fits. Drives the statusbar tier, whether the sidebar overlays,
 *              and whether the minimap still fits.
 *
 * The band thresholds live here in one place because the width decision is made in JS,
 * not by a media query: `EditorArea` measures the viewport and the editor, then the
 * statusbar tier, the sidebar drawer and the minimap each read the same numbers. The
 * preview is the one consumer that cannot use them — its measure has to follow the
 * *pane*, so `preview.css` asks with `@container` instead.
 */
import { useEffect, useState, type RefObject } from "react";

/** §5.5.1: ≥1024 keeps the full statusbar. */
export const FULL_STATUS_MIN_PX = 1024;
/** §5.5.1 / F-03 二级: <900 drops 字数、编码 and 语言. */
export const STATUS_DETAIL_MAX_PX = 899;
/** §5.5.1 / F-03 三级: <760 drops 缩放 (Ctrl+= / Ctrl+- still work). */
export const STATUS_ZOOM_MAX_PX = 759;
/** §5.5.1: below this the sidebar overlays the editor instead of eating into it. */
export const SIDEBAR_DRAWER_MAX_PX = 599;
/** §5.5.1: 900–1023 narrows the inline sidebar to 220. */
export const NARROW_SIDEBAR_MAX_PX = 1023;
export const NARROW_SIDEBAR_PX = 220;
/** §5.5.1 「自动关」: the minimap stops being drawn at this viewport width. */
export const MINIMAP_VIEWPORT_MAX_PX = 759;
/** §5.5.1 「editorWidth >= 480」: and stops being drawn below this editor width. */
export const MINIMAP_EDITOR_MIN_PX = 480;

export type StatusTier = "full" | "compact" | "minimal";

export interface StatusCells {
  /** F-16 保存状态：一级，永不隐藏（《01》F-03 优先级表把「保存状态」放在最前）。 */
  save: boolean;
  cursor: boolean;
  mode: boolean;
  words: boolean;
  /** 《03》 R-14 / 裁决 53: FR-file-15 的换行 + BOM 读数，与语言同属二级. */
  encoding: boolean;
  lang: boolean;
  zoom: boolean;
}

/**
 * F-03: the statusbar shrinks by priority instead of disappearing.
 * 一级 (保存状态, 行列, 模式切换) is never dropped — that is the whole point of the tiering.
 *
 * The cells are decided here, in JS, rather than by `display:none` in a media
 * query: a removed cell is observable from jsdom (which applies no stylesheet), so
 * the tier contract is testable, and no second copy of the thresholds can disagree
 * with the markup.
 */
export function statusCells(width: number): StatusCells {
  return {
    save: true,
    cursor: true,
    mode: true,
    words: width > STATUS_DETAIL_MAX_PX,
    encoding: width > STATUS_DETAIL_MAX_PX,
    lang: width > STATUS_DETAIL_MAX_PX,
    zoom: width > STATUS_ZOOM_MAX_PX,
  };
}

/** The same two thresholds, named, for diagnostics and for `data-status`. */
export function statusTier(width: number): StatusTier {
  if (width >= FULL_STATUS_MIN_PX) return "full";
  if (width > STATUS_ZOOM_MAX_PX) return "compact";
  return "minimal";
}

/**
 * §5.5.1 「缩略图由 JS 依据 `settings.showMinimap && editorWidth >= 480` 决定，
 * 避免 CSS 与设置打架」. The setting stays the user's intent and is never
 * overwritten, so widening the window brings the column back on its own.
 *
 * `editorWidth <= 0` means "not measured yet" (jsdom has no layout, and the first
 * ResizeObserver callback has not run in a real browser); an unknown width must not
 * hide a column the user switched on.
 */
export function minimapVisible(showMinimap: boolean, viewportWidth: number, editorWidth: number): boolean {
  if (!showMinimap) return false;
  if (viewportWidth <= MINIMAP_VIEWPORT_MAX_PX) return false;
  if (editorWidth <= 0) return true;
  return editorWidth >= MINIMAP_EDITOR_MIN_PX;
}

/**
 * Whether the sidebar overlays the editor instead of standing inline beside it.
 * The mobile shell always overlays; a desktop window below the threshold overlays
 * too, because 220px of sidebar plus a 90px minimap leaves nothing to write in —
 * and an overlay is reversible in a way that a 70px-wide editor is not.
 */
export function sidebarDrawer(width: number, mobileShell: boolean): boolean {
  return mobileShell || width <= SIDEBAR_DRAWER_MAX_PX;
}

/**
 * The inline sidebar's width: the user's own above 1023px, clamped to the §5.5.1
 * 「内联 220」 below it. Applied inline by Sidebar, so no CSS media query has to
 * agree with it.
 */
export function sidebarWidth(width: number, userWidth: number): number {
  return width <= NARROW_SIDEBAR_MAX_PX ? Math.min(userWidth, NARROW_SIDEBAR_PX) : userWidth;
}

function readWidth(): number {
  const w = typeof window === "undefined" ? 0 : window.innerWidth;
  return Number.isFinite(w) && w > 0 ? w : 1280;
}

/**
 * Only the distances to these thresholds are observable behaviour, so listeners
 * bucket widths by them: a window drag re-renders when a band is crossed, not on
 * every pixel.
 */
function bucket(width: number): string {
  return [
    width >= FULL_STATUS_MIN_PX,
    width > STATUS_DETAIL_MAX_PX,
    width > STATUS_ZOOM_MAX_PX,
    width > NARROW_SIDEBAR_MAX_PX,
    // The drawer has to be in here too: 600→599 changes the layout, and a bucket
    // that only covers the statusbar tiers would leave a resized window sitting in
    // the inline layout below the threshold until some other band was crossed.
    width > SIDEBAR_DRAWER_MAX_PX,
  ].join(",");
}

export function subscribeWidth(onWidth: (width: number) => void): () => void {
  if (typeof window === "undefined") return () => {};
  let last = bucket(readWidth());
  const handler = () => {
    const width = readWidth();
    const next = bucket(width);
    if (next === last) return;
    last = next;
    onWidth(width);
  };
  window.addEventListener("resize", handler);
  window.addEventListener("orientationchange", handler);
  return () => {
    window.removeEventListener("resize", handler);
    window.removeEventListener("orientationchange", handler);
  };
}

export function useViewportWidth(): number {
  const [width, setWidth] = useState(readWidth);
  useEffect(() => subscribeWidth(setWidth), []);
  return width;
}

/** Observe one element's width — the editor pane, not the window (§5.5.1). */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [ref]);
  return width;
}
