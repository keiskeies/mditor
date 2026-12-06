/**
 * F-16 品牌层（《01》 §6.3 「字标」, §7 验收 「品牌字标与空状态视觉统一」）。
 *
 * The wordmark used to be spelled three different ways: the welcome page drew a tile with
 * a literal `M` plus `t("welcome.title")`, the status bar printed the literal `MDitor`,
 * and `help.about` passed a third literal to `bridge().alert`. Nothing kept those in step,
 * so renaming the product or restyling the tile was a three-file edit that no test would
 * catch — the classic "the brand is whatever each file decided today" state.
 *
 * The name is not translated. It is the product's name (`welcome.title` was already
 * `MDitor` in both dictionaries), so it lives here as one constant while everything
 * around it stays in `t()`.
 */
export const BRAND_NAME = "MDitor";

/** The glyph inside the tile — `BRAND_NAME`'s initial, not a second string to keep in sync. */
export const BRAND_GLYPH = BRAND_NAME.charAt(0).toUpperCase();
