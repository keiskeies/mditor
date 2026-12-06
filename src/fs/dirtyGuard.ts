/**
 * FR-file-08 dirty-buffer guard primitives — the parts of the closing flow that
 * do not depend on the tab/file plumbing, so they stay testable on their own.
 *
 * Why this file exists: the design doc requires a three-choice prompt
 * 「保存 / 不保存 / 取消」 (line FR-file-08) and a `*` marker in the *window*
 * title. The native host dialog (`@tauri-apps/plugin-dialog@2`) is *two*-button
 * in JS — `ask`/`confirm`/`message` only, verified against its dist-js typings —
 * so a three-state answer cannot come from the host at all. The in-page panel
 * (panels/dirtyDialog.tsx, reachable through `useUi().askDirty`) is therefore
 * the single source of the answer; §5.3 lists ConfirmDialog as
 * 「bridge 原生优先，web 兜底」 and this keeps that fallback for hosts where the
 * panel cannot be reached (unit tests that stub the bridge).
 *
 * The `*` marker likewise has to be pushed: tauri renders the native title bar,
 * so the page has to call `bridge().setTitle`. Nothing else in the app touches
 * window chrome.
 */
import { bridge } from "../bridge/index.js";
import { t } from "../i18n/index.js";
import { useUi, useTabs } from "../app/stores.js";
import { BRAND_NAME } from "../app/brand.js";

/** The three answers FR-file-08's prompt has to offer. */
export type DirtyAnswer = "save" | "discard" | "cancel";

/**
 * Ask about one dirty buffer. The in-page panel (three buttons, i18n
 * `dialog.save` / `dialog.discard` / `dialog.cancel`) answers when it is mounted;
 * otherwise the native two-button `confirm` is used, and since it cannot express
 * 放弃, "yes" maps to 保存 and "no" to 取消 — the *safe* half of the three
 * (nothing is ever discarded without an explicit button).
 */
export async function askDirty(name: string): Promise<DirtyAnswer> {
  const panel = useUi.getState().askDirty;
  if (panel) return await panel(t("dialog.unsavedMsg", { name }));
  const yes = await bridge().confirm(t("dialog.unsavedTitle"), t("dialog.unsavedMsg", { name }));
  return yes ? "save" : "cancel";
}

/**
 * FR-file-08 window-title contract: `*` prefix + document + app name, so the
 * dirty state is visible in the taskbar / alt-tab strip and in a window preview,
 * not only on the tab dot. The app name alone when no document is open (matching
 * the `"title": "MDitor"` of tauri.conf.json, so nothing ever shows blank).
 */
export function windowTitleFor(activeName: string | null, dirty: boolean, appName = BRAND_NAME): string {
  if (!activeName) return appName;
  return (dirty ? "*" : "") + activeName + " \u2014 " + appName;
}

/**
 * Push the current tab / dirty state into the host's window title. The bridge
 * decides where it lands (`Window::setTitle` on desktop, `document.title` in the
 * web / Harmony shell), and a host without a title hook must never break a flow,
 * hence the catch.
 */
export async function pushWindowTitle(): Promise<void> {
  const { tabs, activeId } = useTabs.getState();
  const active = tabs.find((t) => t.id === activeId) ?? null;
  const anyDirty = tabs.some((t) => t.dirty);
  try {
    await bridge().setTitle(windowTitleFor(active ? active.name : null, anyDirty));
  } catch {
    /* window chrome is cosmetic; a title failure must not break the app */
  }
}
