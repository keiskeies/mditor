/**
 * F-10 settings-dialog geometry (《01》 §5.1.3 对话框 + §5.4 Settings + 《02》 画板 4).
 *
 * Ruling 19: the numbers live here, the dialog publishes them as `--set-*` custom
 * properties, and `app.css` consumes each one with the same literal as its fallback, so
 * a stylesheet edit that disagrees with the TS constant is visible to
 * `tests/p1-settings-contract.test.ts` instead of silently re-tuning the dialog.
 *
 * Where the two documents disagree, 《01》 wins (§5.1.3/§5.4 are the spec; 《02》's
 * artboard prints mockup rounding — the same reading already frozen by
 * `tests/p1-tree-active-contract.test.ts` for the 24px tree row vs the artboard's 25px):
 *  - §5.1.3 对话框 「设置 760×620」 and §5.4 Settings 「760×620；左侧 160 导航」
 *    against 《02》's 「860×700 … 左侧导航 176px」 → 760 / 620 / 160.
 *  - §5.4 names the states (section / search / no-result / reset-confirm) but no
 *    metrics, so the head/foot/row/control heights come from 《02》's 56 / 56 / 46 / 28.
 */

/** §5.1.3 对话框: 「设置 760×620」 — the form, not the wider 键位 table. */
export const SETTINGS_W_PX = 760;
export const SETTINGS_H_PX = 620;
/** §5.4: 「左侧 160 导航」. */
export const SETTINGS_NAV_W_PX = 160;
/** The 键位 table is three columns per row, so it needs more width than the form. */
export const SETTINGS_KEYMAP_W_PX = 880;
/** The dialog never exceeds this share of the viewport (580px minimum window, F-02/F-03). */
export const SETTINGS_VW_MAX = 92;
/** … and never this share of the height; the rest is the top offset. */
export const SETTINGS_MAX_H_VH = 86;
export const SETTINGS_TOP_VH = 6;

/** 《02》 画板 4: 头部 56px（标题 + 搜索 + 关闭）, 底部 56px（恢复默认 + 完成）. */
export const SETTINGS_HEAD_H_PX = 56;
export const SETTINGS_FOOT_H_PX = 56;
/** 《02》: 每行 46px — label/description left, control right. */
export const SETTINGS_ROW_H_PX = 46;
/** 《02》 控件体系: 分段选择 / 步进器 / 下拉 28px 高（also clears F-11's 24px floor）. */
export const SETTINGS_CTRL_H_PX = 28;
/** 《02》 控件体系: 开关 34×18 轨道, 18px 滑块. */
export const SETTINGS_TOGGLE_W_PX = 34;
export const SETTINGS_TOGGLE_H_PX = 18;
export const SETTINGS_TOGGLE_KNOB_PX = 18;
/**
 * F-11 「统一 24px 命中区」 for this dialog: the smallest pointer target any control in
 * it may present. Named for the hit area rather than the switch because three different
 * controls need it — the switch (whose 34×18 *track* stays 18 tall while the 34×24 box
 * around it takes the clicks), the header 关闭, and the slider (whose 14px thumb sits on a
 * 24px input, so dragging does not require hitting the thumb itself).
 */
export const SETTINGS_HIT_PX = 24;
/** 《02》: 滑块 4px 轨道, 14px 滑块. */
export const SETTINGS_SLIDER_TRACK_PX = 4;
export const SETTINGS_SLIDER_THUMB_PX = 14;

/**
 * Published on the dialog element; `app.css` re-states every value as the `var()`
 * fallback. One entry per number above that a stylesheet actually needs.
 */
export const SETTINGS_CSS_VARS = {
  "--set-w": `${SETTINGS_W_PX}px`,
  "--set-h": `${SETTINGS_H_PX}px`,
  "--set-keymap-w": `${SETTINGS_KEYMAP_W_PX}px`,
  "--set-vw-max": `${SETTINGS_VW_MAX}vw`,
  "--set-max-h": `${SETTINGS_MAX_H_VH}vh`,
  "--set-top": `${SETTINGS_TOP_VH}vh`,
  "--set-nav-w": `${SETTINGS_NAV_W_PX}px`,
  "--set-head-h": `${SETTINGS_HEAD_H_PX}px`,
  "--set-foot-h": `${SETTINGS_FOOT_H_PX}px`,
  "--set-row-h": `${SETTINGS_ROW_H_PX}px`,
  "--set-ctrl-h": `${SETTINGS_CTRL_H_PX}px`,
  "--set-toggle-w": `${SETTINGS_TOGGLE_W_PX}px`,
  "--set-toggle-h": `${SETTINGS_TOGGLE_H_PX}px`,
  "--set-toggle-knob": `${SETTINGS_TOGGLE_KNOB_PX}px`,
  "--set-hit": `${SETTINGS_HIT_PX}px`,
  "--set-slider-track": `${SETTINGS_SLIDER_TRACK_PX}px`,
  "--set-slider-thumb": `${SETTINGS_SLIDER_THUMB_PX}px`,
} as const;

/**
 * Focusable elements a Tab press may land on, in DOM order.
 *
 * Two exclusions, both of which change the answer rather than being tidiness:
 *  - `:not([tabindex="-1"])` on *every* clause, not just the catch-all one. The 键位 tab
 *    is a `button` that carries `tabindex="-1"` while it is unselected (a tablist is one
 *    stop, F-11); a clause that matches it would put a non-tabbable element in the ring,
 *    and wrapping from the first stop would land the user on something Tab can never
 *    reach by itself.
 *  - `:not([disabled])`: the panel renders rows it will not accept.
 */
export const SETTINGS_FOCUSABLE = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");
