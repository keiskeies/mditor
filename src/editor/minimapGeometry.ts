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
 * Ink metrics (ruling 60). The step and the stroke are stated in **CSS** pixels because
 * they are what the reader sees, and the paint pass multiplies both by the dpr, so the
 * picture has the *same* geometry on a HiDPI laptop that it has on a 1:1 display.
 * Resolution that depends on the monitor is a bug, not a feature — an earlier attempt
 * pinned the lattice in device pixels and quietly turned 82 columns into 41 at 200 %.
 *
 * The step is `MINIMAP_CELL_CSS_PX` and a glyph's ink fills **its own advance**: the stroke
 * is `MINIMAP_MARK_CSS_PX` wide and a column is one column wide, so two adjacent lit
 * columns merge into one run and the only daylight is the document's own whitespace.
 *
 * Two wrong lattices sit behind that choice, both measured rather than reasoned. The first
 * painted a 1.837 CSS-px step (`90 / (2·4 + 41)`) 2px wide, so a stroke began before the
 * previous one ended: a run of glyphs was a solid slab and a space was invisible. The
 * second halved the stroke to exactly half the step, which guarantees a gap between *any*
 * two columns — and so guarantees a gap **inside every word**. A 76-character prose line
 * became 76 hairlines separated by hairlines, a 2px-period comb whose frequency (0.43
 * strokes/CSS-px) was identical on a long line and a short one. That reads as a barcode,
 * and it is what 「缩略图怎么成这样了」 was about.
 *
 * The column is 82 CSS px of ink area and a prose line is ~76 characters, so no lattice can
 * resolve characters *and* keep them legible: at ≤ 1 CSS px per character the strokes must
 * merge, and at ≥ 2 the word can no longer be distinguished from its letters. The only
 * granularity that survives is the **word** — which is what a text thumbnail is for. Ink
 * therefore fills the advance, a word rasterizes as one blob of ink, and a space opens a
 * one-column seam. CJK advances two columns and fills both, so Chinese reads as a dense
 * block: honest, because Chinese carries no inter-word daylight either.
 */
export const MINIMAP_PAD_X = 4;

/** One ink column, and the ink that fills it: one CSS pixel each. */
export const MINIMAP_CELL_CSS_PX = 1;

/**
 * One **hairline** — the rails, brackets and grid lines that decorate a construct, not the
 * ink of a glyph. Glyph ink is not a stroke at all: it is the lattice cell itself
 * (`cellEdge(c+1) − cellEdge(c)`), so neighbouring cells tile and a word becomes one blob.
 * Keeping the two numbers separate is the point: halving the *glyph* stroke is what put a
 * hairline inside every word (ruling 60, round two).
 */
export const MINIMAP_MARK_CSS_PX = 1;

/**
 * How tall one ink stripe is, as a fraction of the band it covers — the vertical counterpart
 * of `MINIMAP_CELL_CSS_PX`, and for the same reason: a band's height is *what the bucket
 * covers*, and a stripe is *what the reader sees of it*.
 *
 * The model lays a bucket as tall as the content it covers (that is what the click mapping
 * needs), and the paint pass used to fill that whole band. `scale = panelH / contentH` is 1
 * whenever the document fits the column — a short file in a tall window, which is the welcome
 * document on first launch — so a prose stripe was a whole editor line box (21 CSS px measured)
 * and the next revision capped it at an absolute 3 px. Both readings are wrong in opposite
 * directions, and both were rejected by the same sentence: 间隔比例完全不对.
 *
 * What the reader has to recognise is the document's own **rhythm**, so the stripe must be the
 * same fraction of the line pitch that ink is in the editor. Measured off the shipped editor
 * font (Consolas 14/21 at the live zoom): `actualBoundingBoxAscent + Descent` is 13 CSS px in a
 * 21 CSS px line box (0.619) for Latin prose and 14 (0.667) for CJK. 0.6 freezes the lower of
 * the two — a stripe that thick still leaves ≥ 8 CSS px of background between neighbouring
 * lines at that pitch, so lines stay separate, while a heading's band (45.4 px) buys a visibly
 * thicker stripe than prose's, which is what the document says.
 *
 * It is a ratio, so the same picture survives every scaling: at `scale = 1` a prose stripe is
 * 12.6 CSS px, in a compressed document the bands are already at the `MINIMAP_MIN_ROW_H` floor
 * and the stripe is the band itself — the picture the earlier rounds measured and approved.
 */
export const MINIMAP_INK_BAND_FRACTION = 0.6;

/**
 * The stripe never gets thinner than this many CSS px: one lattice cell, the same quantum the
 * x-axis is built from. Below it a row of ink would be a sub-cell hairline. It is a floor, and
 * the band stays the ceiling: a bucket shorter than `MAX(stripe, band*0.6)` still paints its band.
 *
 * One lattice cell is the limit by *design*, not a rounding: the vertical picture is capped at
 * `uniformScale` (the horizontal compression `cellW / charWidthPx`), so a natural-regime line
 * band is ~`lineHeight / charWidth` ≈ 2.7 CSS px and its `MINIMAP_INK_BAND_FRACTION` stripe is
 * ≈ 1.6 px. A floor of 3 px would beat that band and re-fill every line into the solid slab
 * that round three was reported on, so the floor sits *below* the natural stripe and only guards
 * the compressed regime, where `dev()`'s one-device-pixel floor already stops ink vanishing.
 */
export const MINIMAP_INK_STRIPE_MIN_CSS_PX = 1;

/**
 * The dpr the backing store is built at: 2× is already crisper than the column can show,
 * and past that the canvas work per keystroke grows without buying legibility. Shared
 * with the component so the metrics the model is built from and the canvas that is sized
 * from cannot disagree.
 */
export const MINIMAP_MAX_DPR = 2;

/**
 * Painting bounds. `MINIMAP_MIN_ROW_H` is what keeps a huge document readable and, * at the same time, bounds the work per keystroke: a line whose proportional row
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
 * Ink alpha per construct, blended as `mix(--bg-editor, token, α)` by the component.
 * These live here rather than in the component for the same reason as every other
 * §5.1 figure: the design doc's row now states that the kinds are separated by
 * *texture* rather than by contrast, and a claim no test can read is a claim that
 * silently stops being true.
 *
 * The band is deliberately narrow (0.24–0.55). Heading used to sit at 0.8 while body
 * text sat at 0.34 — nearly opaque bands over faint prose, which is what made a
 * heading-heavy document read as a stack of slabs.
 */
export const MINIMAP_INK_ALPHA = {
  text: 0.3,
  heading: 0.55,
  code: 0.3,
  list: 0.38,
  quote: 0.4,
  rule: 0.24,
  table: 0.3,
  math: 0.4,
  html: 0.24,
} as const;

/**
 * The slider must stay grabbable even for a document with a million lines, whose
 * proportional slider would be a fraction of a pixel.
 */
export const MINIMAP_SLIDER_MIN_H = 12;

/** How long to wait after an edit before rebuilding the ink (it changes per keystroke). */
export const MINIMAP_INK_DEBOUNCE_MS = 120;

/** Columns between the padding — the same 82 whatever the display's scaling is. */
export const MINIMAP_COLS = Math.floor((MINIMAP_WIDTH_PX - 2 * MINIMAP_PAD_X) / MINIMAP_CELL_CSS_PX);

/**
 * The ink lattice for one paint pass, in **device** pixels: the canvas backing store is
 * `cssW × dpr` wide and the ink is painted into that space.
 *
 * `cellW` is the §5.1 step multiplied by the dpr and deliberately **not** rounded. Flooring
 * it would undo the point of measuring in CSS units: at 125 % a floored step drifts, so the
 * column would gain or lose columns the moment the display scaling changed — the same
 * monitor-dependent-picture defect as pinning the lattice in device pixels.
 *
 * `markW` is a **hairline** (rails, brackets, grid lines), one CSS pixel rounded to whole
 * device pixels. Glyph ink does not use it: the paint pass fills each cell between
 * `cellEdge(c)` and `cellEdge(c+1)`, both edges rounded. That is what makes the picture a
 * picture — neighbouring lit cells tile with no hole at any dpr, so a word is one blob,
 * while a whitespace cell keeps `cellEdge(c+1) − cellEdge(c) ≥ 1` device pixel, so the
 * document's own word seams stay open at 1×, 125 %, 150 % and 200 % alike. The old
 * half-step stroke guaranteed the opposite: a gap between every pair of neighbours, hence a
 * hairline inside every word.
 *
 * `cols` is the same 82 whatever the display is, so a paragraph occupies the same columns on
 * a HiDPI laptop that it does on a 1:1 one. The picture a user recognises must not depend on
 * the monitor.
 */
export interface MinimapInkMetrics {
  /** device pixels per CSS pixel, clamped the way the canvas backing store is */
  dpr: number;
  /** backing-store width / height in device pixels */
  canvasW: number;
  canvasH: number;
  /** left / right inset of the ink, device pixels */
  padX: number;
  /** one ink column: `MINIMAP_CELL_CSS_PX × dpr` device pixels, may be fractional */
  cellW: number;
  /** one hairline, whole device pixels */
  markW: number;
  /** columns between the padding */
  cols: number;
}

/** The metrics for a column measured at `cssW × cssH` on a `dpr` display. */
export function inkMetricsFor(cssW: number, cssH: number, dpr: number): MinimapInkMetrics {
  const d = Math.max(1, Math.min(dpr || 1, MINIMAP_MAX_DPR));
  const canvasW = Math.max(1, Math.round(cssW * d));
  const canvasH = Math.max(1, Math.round(cssH * d));
  const padX = Math.max(1, Math.round(MINIMAP_PAD_X * d));
  const cellW = MINIMAP_CELL_CSS_PX * d;
  const markW = Math.max(1, Math.round(MINIMAP_MARK_CSS_PX * d));
  const usable = canvasW - 2 * padX;
  const cols = Math.max(1, Math.floor(usable / cellW));
  return { dpr: d, canvasW, canvasH, padX, cellW, markW, cols };
}

/**
 * The left edge of column `c` in device pixels — the ruler the ink is painted *between*.
 *
 * A cell is filled from `cellEdge(c)` to `cellEdge(c + 1)`, both rounded, which is what
 * makes the picture a picture: neighbours tile with no hole at any dpr (so the letters of a
 * word merge into one blob) while a lit cell always keeps `cellEdge(c + 1) − cellEdge(c) ≥ 1`
 * whole device pixel, so the document's own whitespace stays visible at 1×, 125 %, 150 % and
 * 200 % alike. Exported because the paint pass and the tests must measure the same ruler — a
 * hand-copied rounding in a test certifies a renderer that does not exist.
 */
export function cellEdge(ink: MinimapInkMetrics, c: number): number {
  return Math.round(ink.padX + c * ink.cellW);
}

/** The 1× metrics of a §5.1-wide column: what the pure layer assumes when un told. */
export function defaultInkMetrics(panelH = 0): MinimapInkMetrics {
  return inkMetricsFor(MINIMAP_WIDTH_PX, panelH, 1);
}

/**
 * The uniform vertical scale — the picture's *other* axis. The column is 82 one-CSS-px
 * cells, one per editor character whose advance is `charWidthPx` CSS px, so the picture is
 * already compressed horizontally by `MINIMAP_CELL_CSS_PX / charWidthPx`. A scaled picture must
 * compress both axes by that same factor or the document's aspect ratio is distorted: at the
 * unscaled `panelH / contentH` a short document keeps its 21 CSS px line pitch next to a 1 CSS
 * px character advance and every word rasterizes as a tall thin vertical bar (the barcode the
 * reader keeps reporting) instead of a line of text.
 *
 * This is the ceiling the model's `scale` may not exceed. A *long* document is compressed by
 * `panelH / contentH` regardless — that is smaller than the cap and is the picture's only
 * degree of freedom left — while a short one in a tall window is held at the cap and simply
 * does not fill the column: exactly as Sublime leaves a 7-line file as seven thin lines at the
 * top rather than stretching it to the panel. `charWidthPx <= 0` means the font was not
 * resolved yet, in which case there is no ceiling to apply.
 */
export function uniformScale(charWidthPx: number): number {
  // a non-positive charWidth (font not resolved, NaN, or a caller that wants the plain
  // panelH/contentH stretch) means no ceiling: MINIMAP_CELL_CSS_PX / 0 is +Infinity,
  // so Math.min(proportional, uniformScale(0)) is just the proportional scale. NaN in
  // particular must land here too — 1/NaN is NaN, and Math.min with NaN is NaN, which
  // would poison the model's scale instead of leaving it alone.
  return MINIMAP_CELL_CSS_PX / (charWidthPx > 0 ? charWidthPx : 0);
}

/**
 * The stripe for a band `bandCss` CSS px tall: `MINIMAP_INK_BAND_FRACTION` of the band, floored
 * at `MINIMAP_INK_STRIPE_MIN_CSS_PX`, and always capped by the band itself so ink cannot grow
 * past the row it pictures. Exported because the paint pass and the tests must agree on one
 * rule — a rounding copied into a test certifies a renderer that does not exist.
 */
export function stripeCssPx(bandCss: number): number {
  const wanted = bandCss * MINIMAP_INK_BAND_FRACTION;
  const floored = Math.max(wanted, MINIMAP_INK_STRIPE_MIN_CSS_PX);
  return Math.min(bandCss, floored);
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
