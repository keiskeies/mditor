/**
 * FR-set-01 (B56): 「修改即生效」 wiring.
 *
 * `useSettings.patch()` already applies the effects that live inside its own
 * module (language, font tokens, and the theme *through* `themeMode`). The keys whose
 * consumers live in *other* stores are applied here, in one place, so that a change coming from
 * the settings panel, from `settings.json` or from a command-driven patch
 * behaves identically — and so the panel never has to remember to call a
 * second store after patching (that desync is exactly how 「显示侧栏」 and Ctrl+B
 * would have diverged).
 *
 * Effects, and why each is provably free of loops:
 *  - showSidebar / showStatusbar -> `syncUiFromSettings()` writes UI state only
 *    (it never patches back), so the store can settle in one pass.
 *  - defaultViewMode -> re-resolve the *active* document that has no explicit
 *    per-document mode (FR-mode-06 keeps overrides winning).
 *  - fileExtensions -> 「纯文本编辑」(2026-12-09): this list no longer filters the
 *    tree or quick-open (every file is shown), so a change needs no re-read.
 *    It *does* decide the Markdown verdict, and every consumer of that verdict
 *    (statusbar 语言 cell, mode buttons, command gates) reads it lazily from the
 *    store and already subscribes to `settings`, so the repaint is automatic.
 *  - the OS theme query -> repaint while 跟随系统 is selected (F-16). Read-only from the
 *    store's point of view: it calls `applyTheme`, never `patch()`, so the OS's mind is never
 *    written back into `settings.json`.
 */
import { useSettings } from "./settings.js";
import { applyDefaultModeToOpenDocs, syncUiFromSettings } from "./stores.js";
import { applyTheme, watchSystemTheme } from "./themeMode.js";

export function wireSettingsEffects(): () => void {
  const offSettings = useSettings.subscribe(
    (s) => s.settings,
    (next, prev) => {
      if (next.showSidebar !== prev.showSidebar || next.showStatusbar !== prev.showStatusbar)
        syncUiFromSettings();
      if (next.defaultViewMode !== prev.defaultViewMode)
        applyDefaultModeToOpenDocs(next.defaultViewMode);
    },
  );

  // F-16 「跟随系统」: the OS answer arrives after boot and keeps arriving. The listener is
  // mounted for the app's whole life rather than only while `theme === "system"` because
  // `applyTheme` resolves the preference itself — a change that lands while the preference is
  // dark/light simply re-resolves to the same value, so no subscription dance is needed. The
  // OS is not a setting, so nothing is persisted here (`patch()` owns persistence).
  const offSystem = watchSystemTheme(() => applyTheme(useSettings.getState().settings.theme));

  return () => {
    offSettings();
    offSystem();
  };
}
