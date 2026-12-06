/**
 * FR-ed-08 (B59): minimap geometry — the single source of truth for the §5.1
 * 「minimap | 宽 90px，滑块 hover 显现」 row and for FR-ed-08's 「缩略图 minimap
 * （默认开，宽 90px）」.
 *
 * Same decision as the command palette (ruling 19, B58): every number the design
 * doc froze lives here in TS, is applied by the component as inline styles, and is
 * compared against the doc by a contract test. A stylesheet-only constant is
 * unobservable from vitest (CSS `?raw` imports resolve to the empty string here)
 * and can silently drift away from the metrics the component math actually uses —
 * which is exactly how 「最多 12 行内滚」 once turned into a truncated list (B58).
 */

/** §5.1 / FR-ed-08: 「宽 90px」 — this wide in every mode, theme and platform. */
export const MINIMAP_WIDTH_PX = 90;

/**
 * Ink metrics, in the minimap's own pixel space. The column is only 90 px wide, so
 * one ink "cell" (a character column of the glyph picture) is 2 px: 41 cells fit
 * between the padding, roughly the width of a Sublime minimap glyph.
 */
export const MINIMAP_PAD_X = 4;
export const MINIMAP_MARK_W = 2;

/**
 * Painting bounds. `MINIMAP_MIN_ROW_H` is what keeps a huge document readable and,
 * at the same time, bounds the work per keystroke: a line whose proportional row
 * would be thinner than this is merged with its neighbours, so the number of ink
 * rows never exceeds `panelH / MINIMAP_MIN_ROW_H`, with `MINIMAP_MAX_ROWS` as the
 * hard cap on top of that.
 */
export const MINIMAP_MIN_ROW_H = 2;
export const MINIMAP_MAX_ROWS = 400;

/**
 * A bucket row is at least this tall, whatever its content says. Full buckets are
 * already >= `MINIMAP_MIN_ROW_H` by construction; this floor exists for the
 * *partial* tail bucket (the last group holds fewer lines than `merge`) so the end
 * of a long document is still visible.
 */
export const MINIMAP_ROW_FLOOR = 1;

/**
 * §5.1 「滑块 hover 显现」: the slider's fill is invisible until the pointer is over
 * the column. Idle = 0 (the ink alone stays legible); hover = the value it
 * animates to. The *border* keeps a faint idle presence so the grab target stays
 * discoverable without the fill ever obscuring the ink.
 */
export const MINIMAP_SLIDER_OPACITY_IDLE = 0;
export const MINIMAP_SLIDER_OPACITY_HOVER = 0.45;
export const MINIMAP_SLIDER_BORDER_OPACITY_IDLE = 0.35;

/**
 * How long the slider takes to fade in/out on hover. Frozen here (ruling 19) because
 * the component publishes it as `--mm-hover-ms` and `app.css` consumes it: a duration
 * only in the stylesheet would be a number no test can see.
 */
export const MINIMAP_HOVER_TRANSITION_MS = 120;

/**
 * The slider must stay grabbable even for a document with a million lines, whose
 * proportional slider would be a fraction of a pixel.
 */
export const MINIMAP_SLIDER_MIN_H = 12;

/** How long to wait after an edit before rebuilding the ink (it changes per keystroke). */
export const MINIMAP_INK_DEBOUNCE_MS = 120;

/** Character cells available for ink between the left/right padding. */
export const MINIMAP_COLS = Math.floor((MINIMAP_WIDTH_PX - 2 * MINIMAP_PAD_X) / MINIMAP_MARK_W);

/** Width of one ink cell in minimap pixels — derived, so the three numbers can never disagree. */
export function cellW(): number {
  return MINIMAP_WIDTH_PX / (2 * MINIMAP_PAD_X + MINIMAP_COLS);
}

/**
 * Panel rows the ink may occupy for a given panel height: the bound that makes the
 * ink's cost independent of document size.
 */
export function minRowsFor(panelH: number): number {
  if (!(panelH > 0)) return 0;
  return Math.max(1, Math.min(MINIMAP_MAX_ROWS, Math.floor(panelH / MINIMAP_MIN_ROW_H)));
}

/** Inline style for the column, derived from the frozen width (§5.1). */
export const MINIMAP_STYLE: { width: string; minWidth: string } = {
  width: `${MINIMAP_WIDTH_PX}px`,
  minWidth: `${MINIMAP_WIDTH_PX}px`,
};

/**
 * What the column actually costs the layout: its width plus the 1px left border
 * `app.css` paints. The divider drag measures this gap instead of assuming it, and
 * the §5.5.1 auto-hide rule adds it back to the measured pane so the threshold is
 * evaluated on the text width the user would have without the column.
 */
export const MINIMAP_CHROME_PX = MINIMAP_WIDTH_PX + 1;

/**
 * The idle slider border alpha as a CSS percentage, so `app.css` can feed
 * `MINIMAP_SLIDER_BORDER_OPACITY_IDLE` to `color-mix()` without restating it. The
 * component publishes it as `--mm-slider-border-idle`; CSS owns the mixing (and the
 * `@supports` fallback for engines without `color-mix()`), the module owns the number
 * — one value, no light/dark branch anywhere.
 */
export const MINIMAP_SLIDER_BORDER_IDLE_PCT = `${Math.round(MINIMAP_SLIDER_BORDER_OPACITY_IDLE * 100)}%`;
