/**
 * F-09 empty state (体验优化设计文档 §3.3 F-09, 页面设计稿 artboard 1).
 *
 * Two jobs live here. The numbers, because ruling 19 puts them in TypeScript (an
 * imported stylesheet is the empty string under `css:false`, so a test cannot read a CSS
 * value) and the stylesheet then reads a collapse band off `[data-band]` instead of
 * repeating a breakpoint. And the visibility decision, because F-09's fix cannot be
 * expressed in CSS at all: 「无工作区时默认隐藏侧栏与标签栏」 collides with 《00》
 * FR-ui-03, which requires 标签栏 and 侧栏 in every layout — the two are only both
 * satisfiable once 「无工作区」 means *nothing open and no folder loaded* rather than
 * *no folder loaded*. A session opened straight from a file picker still has tabs whose
 * strip is the only control addressing them, so it keeps its tab bar.
 */
import { displayAccelerator, displayAcceleratorMac } from "./keymapModel.js";

/* ------------------------------------------------------------------ */
/* artboard 1 numbers (页面设计稿 「规格」)                            */
/* ------------------------------------------------------------------ */

/** Below this the two columns stack; at or above it, 500px + 1fr with a 68px gap. */
export const WELCOME_WIDE_MIN_PX = 1080;

/** The content column of artboard 1 (`mockups.css` `.welcome-inner`). */
export const WELCOME_INNER_MAX_PX = 1080;

/** 《02》 「规格 | 标题 | 35px / 1.24 / 700，关键词使用 accent」. */
export const WELCOME_TITLE_PX = 35;
export const WELCOME_TITLE_LINE = 1.24;

/** 《02》 「规格 | 副标题 | 13.5px / 1.7，`--fg-dim`」. */
export const WELCOME_SUB_PX = 13.5;
export const WELCOME_SUB_LINE = 1.7;

/** 《02》 「规格 | 主按钮 | 38px 高，accent 填充」. */
export const WELCOME_BTN_H_PX = 38;

/** 《02》 「规格 | 模式卡 | 卡片圆角 14px，行高 56px，行 hover 使用 `--bg-hover`」. */
export const WELCOME_MODE_RADIUS_PX = 14;
export const WELCOME_MODE_ROW_H_PX = 56;

/** 《02》 「规格 | 最近文件 | 行高 34px，图标 14px」 — the icon size is the shared
 *  `.welcome__ico` box, the same 14 the file tree uses (§5.4 「图标 14」). */
export const WELCOME_RECENT_ROW_H_PX = 34;
export const WELCOME_ICON_PX = 14;

/** The inline custom properties `Welcome` publishes for `app.css` (ruling 19, same shape
 *  as `OUTLINE_CSS_VARS`)：the panel owns the number, the stylesheet consumes it with the
 *  same literal as a fallback. */
export const WELCOME_CSS_VARS: Record<string, string> = {
  "--welcome-inner-max": `${WELCOME_INNER_MAX_PX}px`,
  "--welcome-title-px": `${WELCOME_TITLE_PX}px`,
  "--welcome-title-line": `${WELCOME_TITLE_LINE}`,
  "--welcome-sub-px": `${WELCOME_SUB_PX}px`,
  "--welcome-sub-line": `${WELCOME_SUB_LINE}`,
  "--welcome-btn-h": `${WELCOME_BTN_H_PX}px`,
  "--welcome-mode-radius": `${WELCOME_MODE_RADIUS_PX}px`,
  "--welcome-mode-row-h": `${WELCOME_MODE_ROW_H_PX}px`,
  "--welcome-recent-row-h": `${WELCOME_RECENT_ROW_H_PX}px`,
};

/** 「最近打开的文件会出现在这里」 — capped so the left column cannot grow forever. */
export const WELCOME_RECENT_MAX = 6;

export type WelcomeBand = "wide" | "narrow";

/**
 * Which layout the page gets for a given content width. `0` means "not measured yet":
 * jsdom reports no layout, and a real page always measures before paint, so an unknown
 * width keeps the fuller two-column layout instead of collapsing content away.
 */
export function welcomeBand(widthPx: number): WelcomeBand {
  return !(widthPx > 0) || widthPx >= WELCOME_WIDE_MIN_PX ? "wide" : "narrow";
}

/* ------------------------------------------------------------------ */
/* shell visibility                                                    */
/* ------------------------------------------------------------------ */

/**
 * F-09's empty state: nothing open and no folder loaded. This is the only session in
 * which the shell is allowed to hide its own furniture.
 */
export function isEmptyWorkspace(hasTabs: boolean, rootPath: string | null): boolean {
  return !hasTabs && !rootPath;
}

/** 标签栏: hidden only by the empty state (mobile hides it in CSS, separately). */
export function shouldShowTabBar(hasTabs: boolean, rootPath: string | null): boolean {
  return !isEmptyWorkspace(hasTabs, rootPath);
}

/**
 * 侧栏. 「默认隐藏」 is not 「强制隐藏」: 页面设计稿 line 「按 Ctrl/⌘+B 仍可随时打开侧栏」
 * needs a user action to win, so the empty state asks for `sidebarRevealed` (set by that
 * very action, see `useUi.toggleEmptySidebar`) while every other session keeps following
 * the persisted 显示侧栏 preference.
 */
export function shouldShowSidebar(
  hasTabs: boolean,
  rootPath: string | null,
  sidebarOpen: boolean,
  sidebarRevealed: boolean,
): boolean {
  return isEmptyWorkspace(hasTabs, rootPath) ? sidebarRevealed : sidebarOpen;
}

/**
 * What the sidebar shows: with nothing open and no folder there is nothing to list,
 * nothing to outline and nothing to search, so the 文件/大纲/搜索 strip is three dead ends
 * (F-09's literal complaint) and the 「开始」 card replaces it entirely.
 *
 * 「无工作区」 is the same term F-09 uses for the shell predicates above, and it has to mean
 * the same thing here: a session opened straight from a file picker has a document, so 大纲
 * answers something and 《00》 FR-nav-01's 「三种模式下都能打开大纲」 applies again. Only the
 * genuinely empty session loses the strip.
 *
 * `sidebarTab` is the escape hatch. `openSearchPanel()` is an explicit request for a
 * panel, and 「在文件里查找」 must keep reaching its panel (FR-search-04 — the panel handles
 * the missing root by asking for a folder). An explicit panel therefore brings the strip
 * back so the user is not stranded on it; the card is what the *default* body looks like.
 */
export function sidebarShowsStartCard(
  hasTabs: boolean,
  rootPath: string | null,
  sidebarTab: string,
): boolean {
  return isEmptyWorkspace(hasTabs, rootPath) && sidebarTab === "files";
}

/* ------------------------------------------------------------------ */
/* chords (F-19's rule applied early: never hardcode a shortcut)       */
/* ------------------------------------------------------------------ */

/** Chord spelling follows the platform running the app, per §5.6 and §5.8. */
export type ChordPlatform = "windows" | "macos";

/**
 * Win/Linux or macOS spelling of the chord currently bound to `command`, read out of the
 * live binding table. Local by design: `keymapModel.bindingsForStyle` is the table the
 * caller resolves, whereas the welcome page, the sidebar card and the palette only know a
 * command id — and the hint must follow whatever the binding *is* today so it cannot go
 * stale.
 *
 * The spelling itself is `keymapModel`'s, deliberately: this function used to format its
 * own copy, which printed `Ctrl+0` for 重置字号 (its key mapper stripped the `Numpad`
 * qualifier) while the 键位 panel printed `Ctrl+Numpad0` — two surfaces, two names for one
 * key, and the wrong one collided with 转正文. Appendix A's mac forms (⌃Tab, ⌘0) were
 * missing here for the same reason.
 */
export function chordFor(
  command: string,
  bindings: readonly { accelerator: string; command: string }[],
  platform: ChordPlatform,
): string {
  const accel = bindings.find((b) => b.command === command)?.accelerator;
  if (!accel) return "";
  return platform === "macos" ? displayAcceleratorMac(accel) : displayAccelerator(accel);
}

/* ------------------------------------------------------------------ */
/* 「最近」 time column                                                  */
/* ------------------------------------------------------------------ */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Compact relative time for a recents row: minutes and hours while today, days this
 * week, then a date. §5.6 asks for locale formatting, so all three forms come from Intl
 * (`刚刚` / `2 小时前` / `昨天` / `11 月 28 日`). A clock skewed into the future reads
 * 「刚刚」 instead of 「-3 分钟后」.
 */
export function relativeTime(ts: number, now: number, locale = "zh-CN"): string {
  const diff = now - ts;
  if (!(diff >= MINUTE)) return locale.startsWith("en") ? "just now" : "刚刚";
  if (diff < HOUR) return rel(locale, Math.floor(diff / MINUTE), "minute");
  if (diff < DAY) return rel(locale, Math.floor(diff / HOUR), "hour");
  if (diff < 7 * DAY) return rel(locale, Math.floor(diff / DAY), "day");
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(ts);
}

function rel(locale: string, n: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-n, unit);
}

/**
 * Entries written before F-09 stored a bare path with no timestamp: they still open,
 * they simply carry no 时间.
 */
export function hasRecentTime(ts: number | undefined | null): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0;
}
