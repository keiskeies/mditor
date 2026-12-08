/**
 * Shared ARIA wiring for the `quick__*` panels (命令面板 / 快速打开 / 前往标题 / 最近文件夹).
 *
 * They are all the same widget: a text input whose arrow keys move a selection in a
 * list that stays open while the panel is up — the WAI-ARIA combobox pattern §5.2's
 * QuickPanel row asks for (`combobox` + `listbox` + `aria-activedescendant`). The
 * selection is published by id rather than by focus on purpose: focusing each row
 * would take the caret out of the input, so typing would stop working.
 *
 * The ids live here because the input and the row are rendered in the same pass but
 * must agree exactly — a mismatch is invisible in every browser and silently means
 * 「nothing is selected」 to a screen reader. `tests/p0-target-size.test.ts` pins the
 * pairing for each surface.
 */

/** The id `aria-activedescendant` must point at, or `undefined` for an empty list.
 *  An empty list must publish nothing at all: a dangling id is worse than none,
 *  because the assistive tech announces a selection that does not exist. */
export function quickActiveDescendant(prefix: string, count: number, idx: number): string | undefined {
  if (count <= 0) return undefined;
  return quickRowId(prefix, Math.min(count - 1, Math.max(0, idx)));
}

export function quickRowId(prefix: string, idx: number): string {
  return `${prefix}-${idx}`;
}

export const QUICK_ROW_ID = {
  cmd: "cmd-row",
  file: "quick-file-row",
  heading: "quick-heading-row",
  /**
   * The option *ids*, not the row testids: a folder literally named `0` would otherwise
   * share an id with the first option. The picker's rows are `quick-folder-item-<name>`,
   * the same `-item-` shape the welcome page and the start card use for the same data.
   */
  folder: "quick-folder-row",
} as const;
