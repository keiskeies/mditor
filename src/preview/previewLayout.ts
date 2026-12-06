/**
 * Split-layout geometry for the preview pane (B64, user report 2026-10-27).
 *
 * Same ruling as §5.1 / `minimapGeometry.ts` (ruling 19): a layout number that only
 * exists inside a `.css` file is invisible to vitest (`css:false`), so the *module*
 * owns these figures and publishes them to CSS as an inline style. One value, two
 * consumers, no second copy to drift.
 */

/**
 * Floor for the preview half of a split, in pixels.
 *
 * What this floor is *for*: it stops the pane being dragged down to a sliver. It is
 * not what stops a toolbar label wrapping — that is `flex: 0 0 auto` +
 * `white-space: nowrap` on the bar buttons in `preview.css`, which holds at *any*
 * width, plus `overflow-x: auto` on the bar so a pane narrower than the row scrolls
 * sideways instead of stacking one CJK glyph per line (the reported defect).
 * 320px is roughly where the bar's widest row (「居中排版」 + 「复制 HTML」 plus the two
 * font steps, ≈296px in zh) fits without the row needing to scroll at all.
 */
export const PREVIEW_MIN_WIDTH_PX = 320;

/**
 * The same floor as a share of the split host, so it scales down on a narrow window
 * instead of pushing the *editor* through the left wall. §5.5 keeps the split
 * side-by-side on phones (<600px), and the split host there is smaller than 320px:
 * at a 400px host a hard 320px floor would leave the text pane nothing.
 *
 * Consequence to be aware of, and the reason the value is a compromise rather than a
 * maximum: while the floor binds, the divider physically cannot move further in that
 * direction, so a drag saturates *flush against the floor* instead of following the
 * pointer, and resumes tracking as soon as there is room. A larger floor makes that
 * saturation happen sooner; a smaller one leaves a preview too narrow to read (the
 * user's own complaint about the squeezed pane). 40% of the host is the point at
 * which both halves stay usable at the 600px tablet breakpoint.
 */
export const PREVIEW_MIN_WIDTH_PCT = 40;

/** The CSS `min()` expression that combines the two bounds. */
export const PREVIEW_MIN_WIDTH_CSS = `min(${PREVIEW_MIN_WIDTH_PX}px, ${PREVIEW_MIN_WIDTH_PCT}%)`;

/** Inline style for the pane, mirroring `MINIMAP_STYLE` (§5.1). */
export const PREVIEW_STYLE: { minWidth: string } = {
  minWidth: PREVIEW_MIN_WIDTH_CSS,
};
