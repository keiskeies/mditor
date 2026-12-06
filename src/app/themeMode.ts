/**
 * F-16 (《01》 §6.3 「主题预设（MDitor Dark/Light + 跟随系统）」; §7 验收 「主题支持"跟随系统"」).
 *
 * `theme: "system"` is a *preference*; what actually paints is a concrete dark/light, so
 * something has to resolve one into the other. Two rules keep the two from drifting:
 *
 * — Only `applyTheme` writes `data-theme`, and it always receives a resolved value. A raw
 *   `"system"` on `<html>` matches no token block, so the app would silently keep whatever
 *   `tokens.css` puts on `:root` — a light-mode user on a light machine would read a dark UI,
 *   and it would look like a CSS bug rather than an unresolved preference.
 *
 * — The OS answer comes from this file only, so the shell, the theme listener and the HTML
 *   export cannot disagree about what 「跟随系统」 means on the same machine.
 *
 * A host with no usable `prefers-color-scheme` (older webviews, jsdom) resolves to dark, which
 * is what `tokens.css` already paints on `:root` — see `systemPreference`.
 */

import { create } from "zustand";

/** What the user chose (the persisted value). */
export type ThemePref = "dark" | "light" | "system";
/** What the app paints (the value that reaches `data-theme`). */
export type ThemeResolved = "dark" | "light";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * What the OS says about its own appearance, or `null` when it cannot say.
 *
 * `null` is not "light". `matchMedia` is missing in some webviews (and in jsdom), and a host
 * that cannot answer must not be reported as a light machine: `tokens.css` paints the dark
 * palette on `:root`, so an unknown OS resolves to dark and the attribute then agrees with the
 * tokens actually on screen. Returning `false` here would make 「跟随系统」 write
 * `data-theme="light"` onto a page that still renders dark — a mismatch that reads like a CSS
 * bug instead of a platform that cannot answer.
 */
export function systemPreference(): ThemeResolved | null {
  const mm = typeof window === "undefined" ? undefined : window.matchMedia;
  if (typeof mm !== "function") return null;
  try {
    const q = window.matchMedia(DARK_QUERY);
    // A host that has `matchMedia` but does not understand the query answers `false` to
    // `matches` *and* leaves `media` unrecognised; treat that as "cannot say" too.
    if (!q || !/prefers-color-scheme/.test(q.media ?? "")) return null;
    return q.matches ? "dark" : "light";
  } catch {
    return null;
  }
}

/** The concrete theme a preference paints as, right now. */
export function resolveTheme(pref: ThemePref): ThemeResolved {
  if (pref !== "system") return pref;
  return systemPreference() ?? "dark";
}

/**
 * The cycle for 「切换浅色/深色主题」.
 *
 * A toggle switches what the user *sees*, so it always lands on a concrete preset and can
 * never trap them inside 跟随系统: from `system` it steps to the opposite of the current
 * appearance, which is one press away from the other one.
 */
export function nextTheme(current: ThemeResolved): ThemeResolved {
  return current === "dark" ? "light" : "dark";
}

/**
 * Follow the OS while 跟随系统 is active. The query object is kept as the listener handle
 * because the legacy `addListener` form used by older WebKitGTK has no `removeListener` twin
 * to unregister the closure created here, so an unsupported host simply does not follow.
 */
export function watchSystemTheme(onChange: () => void): () => void {
  if (systemPreference() === null) return () => {};
  const mq = window.matchMedia(DARK_QUERY);
  if (!mq || typeof mq.addEventListener !== "function") return () => {};
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/**
 * The theme the app is *painting*, as observed state.
 *
 * Components that sample tokens with `getComputedStyle` (the minimap's palette) cannot see a
 * `data-theme` flip through `settings.theme` while the preference stays `system`, so they
 * subscribe here instead — the value that changes when the OS changes. `applyTheme` is the
 * only writer, which is what keeps a preference and a palette from ever disagreeing.
 */
export const useTheme = create<{ resolved: ThemeResolved }>(() => ({ resolved: "dark" }));

/**
 * Paint a preference, resolving 跟随系统 against the OS. Returns what actually painted so the
 * export path can pick its stylesheet from the same answer.
 */
export function applyTheme(pref: ThemePref): ThemeResolved {
  const resolved = resolveTheme(pref);
  if (typeof document !== "undefined") document.documentElement.dataset.theme = resolved;
  if (useTheme.getState().resolved !== resolved) useTheme.setState({ resolved });
  return resolved;
}
