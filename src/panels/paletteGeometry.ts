/**
 * Command-palette geometry, frozen by design doc §5.1 (命令面板 row):
 * 「顶部 20% 处居中，宽 640px（60vw 上限），输入 34px，结果行 30px，最多 12 行内滚」.
 *
 * These numbers live here (not only in the stylesheet) because the 12-row figure is
 * a *scroll* rule: the list must stay scrollable at exactly MAX_ROWS rows, which
 * only holds if the cap is derived from the row height the rows actually have. A
 * stylesheet constant can silently drift out of sync with `ROW_H`, which is how a
 * 12-row spec turns into a truncated list (B58). The palette therefore applies
 * MAX_ROWS × ROW_H to the list itself, and `tests/m7-palette-contract.test.ts`
 * parses the same figures back out of the design document.
 */
export const PALETTE_TOP_VH = 20; // 顶部 20% 处居中
export const PALETTE_WIDTH_PX = 640; // 宽 640px
export const PALETTE_WIDTH_VW = 60; // （60vw 上限）
export const PALETTE_INPUT_H = 34; // 输入 34px
export const PALETTE_ROW_H = 30; // 结果行 30px
export const PALETTE_MAX_ROWS = 12; // 最多 12 行内滚

/* F-20（§5.4 命令面板增强）. 《01》 freezes the group title at 12px; the header
 * height and the accelerator size come from 《02》 §5 (「组标题 18–20px 高」 taking
 * the upper bound so the 12px label has leading, 「快捷键 右对齐 10px 等宽」). The
 * row height is *not* re-taken from 《02》 (34px there): 《00》 §5.1's 30px is what
 * PALETTE_LIST_MAX_H and the §5.1 contract test are built on. */
export const PALETTE_GROUP_H = 20; // 组标题行高
export const PALETTE_GROUP_FS = 12; // 组标题字号
export const PALETTE_ACCEL_FS = 10; // 快捷键列字号

/**
 * §5.4 「空查询时先显示最近使用（4–6 条）」 — the recents block's cap. Not a render
 * cap on the palette: everything not shown here is listed under its category right
 * below, and the footer keeps counting all of them (FR-nav-03 「绝不截断」).
 */
export const PALETTE_RECENT_ROWS = 6;

/** The list's scroll viewport: exactly MAX_ROWS rows, not fewer rows rendered. */
export const PALETTE_LIST_MAX_H = PALETTE_MAX_ROWS * PALETTE_ROW_H;
