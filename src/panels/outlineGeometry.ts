/**
 * FR-nav-01 (B60) — the Outline panel's geometry numbers.
 *
 * Same ruling as §5.1's palette and minimap rows (裁决 19): the design doc is the
 * contract, the numbers must have exactly one source, and they must be assertable
 * from the rendered DOM. `app.css` therefore takes them from CSS custom properties
 * that `OutlinePanel` publishes inline (`--ol-row-h` / `--ol-twist-w` /
 * `--ol-active-bar`), with the same literal as a fallback so the panel still looks
 * right if the inline vars are ever stripped — and the literals in this file are
 * what the doc's 大纲 row is compared against by
 * `tests/m7-outline-follow-contract.test.ts`.
 *
 * The *follow* constants (debounce / jump-suppression window) deliberately live in
 * `editor/md/outlineFollow.ts` instead: they are behaviour, not layout, and the
 * pure model is the thing that must not drift from them.
 */

/** row height, §5.1 大纲 row (CSS px, 1x) */
export const OUTLINE_ROW_H_PX = 21;
/** left padding of a level-1 row, before the per-level indent */
export const OUTLINE_PAD_PX = 6;
/** indent per heading level (§5.1: 「缩进 12px/级」, matching the file tree) */
export const OUTLINE_INDENT_PX = 12;
/** width of the ▸/▾ column, reserved even on leaf rows so labels align */
export const OUTLINE_TWIST_W_PX = 14;
/** width of the accent bar drawn on the active row (inset shadow, not a border:
 *  a border would shift every row's label by 2px when the highlight arrives) */
export const OUTLINE_ACTIVE_BAR_PX = 2;

/** left padding for a given heading level (1-based) */
export function outlineIndent(level: number): number {
  const lv = Number.isFinite(level) && level > 1 ? Math.floor(level) : 1;
  return OUTLINE_PAD_PX + (lv - 1) * OUTLINE_INDENT_PX;
}

/** the inline custom properties the panel publishes for `app.css` to consume.
 *  Typed loosely on purpose: React's `CSSProperties` does not accept custom
 *  properties, and the minimap (B59) hit the same wall — the value is verified by
 *  a DOM readback of `style.getPropertyValue(...)` instead. */
export const OUTLINE_CSS_VARS: Record<string, string> = {
  "--ol-row-h": `${OUTLINE_ROW_H_PX}px`,
  "--ol-twist-w": `${OUTLINE_TWIST_W_PX}px`,
  "--ol-active-bar": `${OUTLINE_ACTIVE_BAR_PX}px`,
};
