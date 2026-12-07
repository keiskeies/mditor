/**
 * F-19 (《01》 §5.8 「默认语言：首启读取系统语言，`zh`/`en` 二选一」).
 *
 * Before this file the answer was a literal: `DEFAULT_SETTINGS.language` was `"zh"`, applied
 * unconditionally at boot, so a first launch on a non-Chinese machine opened a Chinese shell —
 * including the 设置 page where the switch out lives, which that user cannot read. The
 * document asked for the OS to be consulted, not for Chinese to be the factory answer.
 *
 * Same shape as `themeMode.ts`, deliberately: the OS is asked in exactly one place, and a host
 * that cannot answer returns `null` rather than a guess. `null` is not "en" and not "zh" — the
 * caller decides, so the fallback stays visible next to the default it falls back to.
 */

import { SUPPORTED_LANGS, type Lang } from "../i18n/index.js";

/**
 * The language tag's primary subtag, lower-cased: `zh-CN` → `zh`, `en-GB` → `en`,
 * `PT-BR` → `pt`.
 *
 * BCP-47 separates subtags with `-`, but underscore-separated tags are common enough in the
 * locales a host can report (the POSIX/Java spelling, `zh_CN`) that splitting on both is
 * cheaper than failing to recognise one. A tag with no separator is already just the subtag, so
 * this degrades to a lower-case.
 */
function primarySubtag(tag: string): string {
  return tag.toLowerCase().split(/[-_]/)[0] ?? "";
}

/**
 * What the OS says about its own language, or `null` when it cannot say.
 *
 * Candidates are consulted in the OS's own preference order: `navigator.languages` is the
 * user's ranked list and `navigator.language` is the single best guess on hosts without the
 * list. The first candidate whose primary subtag names one of the two dictionaries wins, which
 * is what 「二选一」 means: the app has two translations, so it picks between them rather than
 * guessing a third. A ranked list is why the loop matters — a machine whose first preference is
 * a language we lack but whose second is one we have gets the second, not the factory default.
 *
 * `null` covers both "no host" (no `navigator` at all) and "no language we can serve" (`de-DE`
 * with no English fallback). Those two are not distinguished here — splitting them would push
 * `navigator` sniffing into the caller — and the caller treats them identically anyway: keep
 * the product language, which the user can still change in 设置. Guessing is worse than the
 * default, because the default is at least the language every string was authored in and every
 * UI test is written against.
 *
 * Deterministic on any given host, which is what makes it testable: the answer depends only on
 * the locale the host declares. jsdom declares `en-US`, so unit tests see `"en"` unless a test
 * declares something else — see the note in `tests/p2-ui-lang-contract.test.ts`.
 */
export function systemLanguage(): Lang | null {
  // Defensive for the same reason `themeMode.systemPreference` is: the answer is taken at
  // module scope (`FACTORY_LANG`), so a host whose `navigator` getters throw would otherwise
  // throw *during import* — before `main.tsx` reaches its try/catch — and the boot fallback
  // would never run. §10: the window must never end up blank.
  try {
    const nav = typeof navigator === "undefined" ? undefined : navigator;
    if (!nav) return null;
    const candidates = [...(Array.isArray(nav.languages) ? nav.languages : []), nav.language ?? ""];
    // The supported set is the same array the `Lang` type is derived from, so a third dictionary
    // becomes reachable by adding one entry there instead of editing a second copy of the answer.
    const supported = new Set<string>(SUPPORTED_LANGS);
    for (const tag of candidates) {
      const sub = primarySubtag(tag);
      if (supported.has(sub)) return sub as Lang;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The language the product itself falls back to when the OS gives no usable answer: no locale
 * host at all, or a language there is no dictionary for (`de-DE`).
 *
 * Chinese, because it is the one language that cannot have a gap: `t()` looks a missing `en`
 * key up in the `zh` table and `m4-i18n-parity` keeps the two key sets equal, so the Chinese
 * dictionary is complete by construction. That is what makes it safe to show someone who has
 * expressed no preference.
 */
export const PRODUCT_LANG: Lang = "zh";

/**
 * The factory language: what a first launch shows, and what 恢复默认 goes back to.
 *
 * Asked once, at module scope, so that the two places that must agree cannot disagree —
 * `main.tsx` paints it before the first frame (see `initLang`), and `DEFAULT_SETTINGS.language`
 * uses it for every "no persisted value" path (`load()` with no file, the corrupt-file
 * fallback, a file that predates the key, `reset()`).
 *
 * Deliberately *not* persisted by the boot path. A language the user never chose should stay
 * re-derivable: writing the OS answer to disk would freeze it, so a later system-language
 * change would be silently ignored — while a real choice (a 设置 change) still wins and still
 * persists, because that is the case where freezing is the point.
 */
export const FACTORY_LANG: Lang = systemLanguage() ?? PRODUCT_LANG;
