/**
 * FR-ed-08 (B59) — the minimap's *pure* layer: line classification, the scroll-space
 * layout, the scroll↔minimap mapping, and the paint pass.
 *
 * No DOM, no CodeMirror, no animation frames: everything here takes plain
 * numbers/strings and returns plain data, which is what lets the feature be pinned
 * by unit tests before anything is mounted — the discipline that made B57's keymap
 * model and B58's palette ranking testable on their own.
 *
 * The central idea, and the reason the layout is metric-driven rather than
 * line-count-driven: **the minimap is a scaled picture of the editor's scrollable
 * content, not of its line numbers.** A line's ink row is placed at
 * `lineTopInScrollSpace * scale`, where `scale = panelH / scrollHeight`. CodeMirror
 * owns those metrics, so soft wrap, widgets and blank lines are correct by
 * construction, and a click can be answered exactly: panel y → scroll-space y →
 * the line there → that line's real pixel top. Nothing accumulates error.
 *
 * Second decision, inherited from B58 / ruling 17: **the ink is bucketed, never
 * truncated.** A 50 000-line document cannot have 50 000 ink rows, so whole groups
 * of lines merge until each row is at least `MINIMAP_MIN_ROW_H` tall and the row
 * count fits `MINIMAP_MAX_ROWS`. Dropping lines would make the picture lie about
 * the document's shape.
 *
 * Third, ruling 60: **a row says *which columns* are inked, not where pixels go.**
 * Rows carry column extents and a per-column occupancy mask; the paint pass converts
 * columns to device pixels with the metrics of the canvas it is drawing into. That
 * separation is what lets the lattice be one device pixel wide (the only width that
 * leaves daylight between two glyphs) without the layout caring about resolution.
 */
import {
  cellEdge,
  MINIMAP_COLS,
  MINIMAP_MAX_ROWS,
  MINIMAP_MIN_ROW_H,
  MINIMAP_ROW_FLOOR,
  MINIMAP_SLIDER_MIN_H,
  defaultInkMetrics,
  stripeCssPx,
  uniformScale,
  type MinimapInkMetrics,
} from "./minimapGeometry.js";
import type { Block, BlockType } from "../preview/blocks.js";

/** Which markdown construct a line belongs to → the ink's colour bucket. */
export type InkKind =
  | "blank"
  | "heading"
  | "list"
  | "code"
  | "quote"
  | "rule"
  | "table"
  | "math"
  | "html"
  | "text";

/** Paint priority when several kinds share one bucket row (higher wins). */
export const KIND_PRIORITY: Record<InkKind, number> = {
  blank: 0,
  text: 1,
  table: 2,
  html: 3,
  math: 3,
  code: 4,
  quote: 5,
  list: 6,
  rule: 7,
  heading: 8,
};

/** §7.4.1 block types → ink kinds. */
const BLOCK_KIND: Record<BlockType, InkKind> = {
  heading: "heading",
  paragraph: "text",
  list: "list",
  code: "code",
  table: "table",
  quote: "quote",
  html: "html",
  hr: "rule",
  math: "math",
  fndef: "text",
  // R-04: metadata is document text, not a rule — "text" matches how fndef (the
  // other non-prose text block) inks, and avoids a top-of-doc "rule" stripe that
  // would suggest an actual <hr> in the document.
  frontmatter: "text",
  blank: "blank",
};

const RE_ATX = /^ {0,3}(#{1,6})(\s|$)/;
const RE_LIST = /^ {0,3}([-*+]|\d{1,9}[.)])(\s+|$)/;
const RE_QUOTE = /^ {0,3}>/;
const RE_HR = /^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const RE_FENCE = /^ {0,3}(```+|~~~+)/;
const RE_MATH_BLOCK = /^ {0,3}(\$\$|\\\[|\\\])/;
const RE_TABLE_ROW = /^\s*\|.*\|\s*$/;
const RE_HTML_LINE = /^ {0,3}<(?:[/!?a-zA-Z])/;

/** Ink cells for a string, counting CJK / full-width glyphs as two cells. */
export function inkCells(s: string, cols = MINIMAP_COLS): number {
  let n = 0;
  for (const ch of s) {
    n += isWide(ch.codePointAt(0)!) ? 2 : 1;
    if (n > cols) return cols;
  }
  return n;
}

/** Leading whitespace of a line in ink cells (a tab is 4 cells, like the editor). */
export function indentCells(raw: string, cols = MINIMAP_COLS): number {
  let n = 0;
  for (const ch of raw) {
    if (ch === " ") n += 1;
    else if (ch === "\t") n += 4;
    else break;
  }
  return Math.min(n, Math.max(0, cols - 1));
}

/** Is this code point full-width (CJK / fullwidth forms)? Such glyphs eat two cells. */
function isWide(cp: number): boolean {
  return cp >= 0x1100 && (cp <= 0x115f || cp === 0x2329 || cp === 0x232a || (cp >= 0x2e80 && cp <= 0xa4cf));
}

/**
 * A heading's ATX markers blanked to spaces, so a heading picture starts where its
 * *text* starts. Column positions are preserved (the replacement is the same length),
 * which keeps `indentCells` and the level indent on the same ruler as every other kind.
 */
function blankAtx(raw: string): string {
  if (raw.charCodeAt(0) !== 35 && !/^ {0,3}#/.test(raw)) return raw;
  return raw.replace(/^ {0,3}#+/, (m) => " ".repeat(m.length));
}

/**
 * Which ink columns a line's glyphs light up, one slot per column (`cols`
 * slots, 1 = the glyph's advance covers it). Whitespace leaves its column empty — that seam
 * is the *word*, which is the finest thing a 82-CSS-px column can show (see
 * `minimapGeometry` for the arithmetic). A glyph lights **every column it advances over**,
 * including a wide (CJK) glyph's two: painting only one of them put a hairline inside every
 * Chinese character, and the paint pass fills a whole cell, so a mask that lit half an
 * advance would rasterize as a comb. Chinese therefore reads as a dense block — correct,
 * since Chinese has no inter-word daylight to draw.
 */
export function glyphMask(raw: string, cols = MINIMAP_COLS): Uint8Array {
  const mask = new Uint8Array(cols);
  fillGlyphMask(mask, raw);
  return mask;
}

/** Fill a caller-owned mask with one line's picture; true if it lit anything. */
function fillGlyphMask(mask: Uint8Array, raw: string): boolean {
  mask.fill(0);
  const cols = mask.length;
  let col = 0;
  let i = 0;
  while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) {
    col += raw[i] === " " ? 1 : 4;
    i += 1;
  }
  for (; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4;
    else {
      const w = isWide(ch.codePointAt(0)!) ? 2 : 1;
      for (let k = 0; k < w; k++) if (col + k < cols) mask[col + k] = 1;
      col += w;
    }
    if (col >= cols) break;
  }
  for (let c = 0; c < cols; c++) if (mask[c]) return true;
  return false;
}

/**
 * Classify one raw line without a parse. `blockKind` (from the §7.4.1 block
 * splitter, when the caller has it) wins over the per-line guess because a fenced
 * code block's *body* carries no marker of its own; `level` is the heading level
 * the outline already knows, which is how a **setext** heading (`Title` + `===`)
 * gets the same ink as an ATX one.
 */
export function classifyLine(
  raw: string,
  opts: { blockKind?: BlockType; level?: number } = {},
): { kind: InkKind; level: number } {
  if (raw.trim() === "") return { kind: "blank", level: 0 };
  const m = RE_ATX.exec(raw);
  if (m) return { kind: "heading", level: m[1]!.length };
  if (opts.level && opts.level > 0) return { kind: "heading", level: opts.level };
  if (RE_HR.test(raw)) return { kind: "rule", level: 0 };
  if (opts.blockKind) {
    const k = BLOCK_KIND[opts.blockKind];
    if (k !== "heading") return { kind: k, level: 0 };
  }
  if (RE_FENCE.test(raw)) return { kind: "code", level: 0 };
  if (RE_MATH_BLOCK.test(raw)) return { kind: "math", level: 0 };
  if (RE_QUOTE.test(raw)) return { kind: "quote", level: 0 };
  if (RE_TABLE_ROW.test(raw)) return { kind: "table", level: 0 };
  if (RE_LIST.test(raw)) return { kind: "list", level: 0 };
  if (RE_HTML_LINE.test(raw)) return { kind: "html", level: 0 };
  return { kind: "text", level: 0 };
}

/**
 * Per-line block kinds from a block stream: optional, cheap, and the difference
 * between "these lines are inside a code fence" and a guess about them.
 */
export function blockKindPerLine(blocks: Block[], lineCount: number): BlockType[] {
  const out: BlockType[] = new Array<BlockType>(lineCount).fill("blank");
  for (const b of blocks) {
    for (let l = b.startLine; l <= b.endLine && l <= lineCount; l++) out[l - 1] = b.type;
  }
  return out;
}

/** one document line as the minimap sees it */
export interface MinimapLine {
  /** 1-based document line */
  line: number;
  kind: InkKind;
  /** heading level 1–6, else 0 */
  level: number;
  /** indentation in ink cells */
  indent: number;
  /** content length in ink cells (0 for a blank line) */
  cells: number;
  /** top edge in *editor scroll space* pixels */
  top: number;
  /** height in *editor scroll space* pixels (soft wrap makes it a multiple of the line height) */
  h: number;
}

/** one bucketed row of ink */
export interface MinimapRow {
  /** top edge, panel CSS pixels */
  y: number;
  /** height, panel CSS pixels (unrounded; the paint pass rounds) */
  h: number;
  kind: InkKind;
  level: number;
  /** first inked column (ruling 60: columns, not pixels) */
  col0: number;
  /** number of columns the row's ink spans */
  colW: number;
  /**
   * Per-column ink occupancy (one slot per column; 1 = a glyph occupies it) — the
   * OR of the bucket's member lines. Whitespace stays empty, which is what makes a
   * run of prose read as glyphs instead of a bar. Every kind carries one now, so code,
   * quote, list and table get their rails and bullets from the same extent.
   */
  glyph?: Uint8Array;
  /** first / last model-line index covered by this row */
  from: number;
  to: number;
}

export interface MinimapModel {
  lines: MinimapLine[];
  rows: MinimapRow[];
  /** minimap column height in CSS px */
  panelH: number;
  /** editor scroll height the layout was scaled from */
  contentH: number;
  /** minimap pixels per editor scroll-space pixel */
  scale: number;
  /** document lines merged into one bucket row (1 = one row per line) */
  merge: number;
  /** 1-based line count of the document */
  lineCount: number;
  /** bucket rows skipped because every line in them was blank */
  blankSkipped: number;
  /** ink columns the layout was built for (the picture is resolution-aware) */
  cols: number;
}

export interface BuildOptions {
  /** minimap column height in px */
  panelH: number;
  /** editor `scrollHeight`; defaults to the sum of `heights` */
  contentH?: number;
  /** height of each line in editor scroll-space px, from CodeMirror's own metrics */
  heights?: number[];
  /** top of each line in editor scroll-space px; omitted → cumulative from 0 */
  tops?: number[];
  /** uniform per-line height, for when no metrics are available (e.g. tests) */
  lineHeightPx?: number;
  /**
   * The editor's monospace character advance in CSS px (CodeMirror's `defaultCharacterWidth`).
   * The horizontal lattice is already compressed by `cellW / charWidthPx`; capping the vertical
   * scale at that same factor is what keeps the picture undistorted (a `scale = 1` short doc
   * otherwise rasterizes as vertical bars). Omit for tests that want the plain
   * `panelH / contentH` stretch.
   */
  charWidthPx?: number;
  blockKinds?: BlockType[];
  /** heading level per line index, from the outline (covers setext headings) */
  levels?: number[];
  /** the canvas the ink will be painted into; defaults to the 1× §5.1 column */
  metrics?: MinimapInkMetrics;
}

/** The whole model for a document. */
export function buildMinimapModel(text: string, opts: BuildOptions): MinimapModel {
  const src = text === "" ? [""] : text.split("\n");
  const lineCount = src.length;
  const panelH = Math.max(0, opts.panelH);
  const ink = opts.metrics ?? defaultInkMetrics(panelH);
  const cols = Math.max(1, ink.cols);
  const lh = opts.lineHeightPx && opts.lineHeightPx > 0 ? opts.lineHeightPx : 20;
  const model: MinimapModel = {
    lines: [],
    rows: [],
    panelH,
    contentH: 0,
    scale: 0,
    merge: 1,
    lineCount,
    blankSkipped: 0,
    cols,
  };
  if (panelH <= 0) return model;

  // 1. per-line geometry in editor scroll space
  let acc = 0;
  for (let i = 0; i < lineCount; i++) {
    const raw = src[i]!;
    const { kind, level } = classifyLine(raw, {
      blockKind: opts.blockKinds?.[i],
      level: opts.levels?.[i],
    });
    const h = Math.max(0, opts.heights?.[i] ?? lh);
    const top = opts.tops?.[i] ?? acc;
    acc = top + h;
    model.lines.push({
      line: i + 1,
      kind,
      level,
      indent: indentCells(raw, cols),
      cells: kind === "blank" ? 0 : Math.max(0, Math.min(cols, inkCells(raw.trim(), cols))),
      top,
      h,
    });
  }
  const last = model.lines[lineCount - 1];
  const contentH = Math.max(opts.contentH ?? 0, last ? last.top + last.h : 0);
  model.contentH = contentH;
  if (contentH <= 0) return model;
  // panelH/contentH stretches a short document to fill the column. The horizontal lattice
  // is already compressed by cellW/charWidth (a 7.7px advance into a 1px column), so the
  // vertical axis must be compressed by that same factor or the picture is aspect-distorted
  // and a prose line rasterizes as a tall vertical bar. The cap leaves the fill-panel
  // stretch for documents whose proportional scale is already smaller than the cap — a
  // long file still fills the column — and holds short ones at the uniform scale.
  const proportional = panelH / contentH;
  model.scale = Math.min(proportional, uniformScale(opts.charWidthPx ?? 0));

  // 2. bucket so every ink row is >= MINIMAP_MIN_ROW_H and the row count fits the
  //    cap. Merging whole groups (never dropping lines) keeps the picture true.
  const avgH = contentH / lineCount;
  const maxRows = Math.max(1, Math.min(MINIMAP_MAX_ROWS, Math.floor(panelH / MINIMAP_MIN_ROW_H)));
  const mergeByMinRow = Math.ceil(MINIMAP_MIN_ROW_H / (model.scale * avgH));
  model.merge = Math.max(1, mergeByMinRow, Math.ceil(lineCount / maxRows));

  // 3. lay out the buckets. Heights are stored *unrounded*: the paint pass rounds,
  //    which keeps "no ink may leave the column" an exact property instead of one
  //    that a rounding step can break by a pixel.
  const scratch = new Uint8Array(cols);
  for (let from = 0; from < lineCount; from += model.merge) {
    const to = Math.min(lineCount, from + model.merge) - 1;
    const a = model.lines[from]!;
    const b = model.lines[to]!;
    const y = a.top * model.scale;
    const avail = panelH - y;
    if (avail <= 0) break; // the column is full; the remaining lines have no room
    // a bucket is as tall as the content it covers; `MINIMAP_ROW_FLOOR` keeps a
    // thin *partial* tail bucket (fewer lines than `merge`) from vanishing
    const natural = (b.top + b.h - a.top) * model.scale;
    const h = Math.min(Math.max(natural, MINIMAP_ROW_FLOOR), avail);

    let kind: InkKind = "blank";
    let level = 0;
    for (let i = from; i <= to; i++) {
      const l = model.lines[i]!;
      if (KIND_PRIORITY[l.kind] > KIND_PRIORITY[kind]) {
        kind = l.kind;
        level = l.level;
      }
    }
    if (kind === "blank") {
      model.blankSkipped++;
      continue;
    }

    // The picture of a bucket is the OR of its member lines, shifted right by the
    // heading's level so outline depth stays readable. `blankAtx` drops the `#`
    // markers, so a heading bar starts where the heading's *text* starts.
    const shift = kind === "heading" ? Math.min(cols - 1, level - 1) : 0;
    const glyph = new Uint8Array(cols);
    let any = false;
    for (let i = from; i <= to; i++) {
      const raw = kind === "heading" ? blankAtx(src[i]!) : src[i]!;
      if (!fillGlyphMask(scratch, raw)) continue;
      for (let c = 0; c < cols; c++) {
        if (!scratch[c]) continue;
        const d = c + shift;
        if (d >= cols) break;
        if (!glyph[d]) {
          glyph[d] = 1;
          any = true;
        }
      }
    }
    if (!any) {
      // a whitespace-only bucket still gets one cell, so the row is never invisible
      glyph[shift] = 1;
    }
    let col0 = 0;
    while (col0 < cols && !glyph[col0]) col0++;
    let colEnd = cols - 1;
    while (colEnd > col0 && !glyph[colEnd]) colEnd--;
    model.rows.push({ y, h, kind, level, col0, colW: colEnd - col0 + 1, glyph, from, to });
  }
  return model;
}

/* ------------------------------------------------------------------ *
 * scroll <-> minimap
 * ------------------------------------------------------------------ */

export interface SliderRect {
  y: number;
  h: number;
}

/**
 * The viewport slider, from the editor's real scroll geometry — so it always
 * matches the true viewport. Clamped to `MINIMAP_SLIDER_MIN_H` so a document with
 * a million lines still has something to grab, and kept inside the column.
 */
export function sliderRect(scrollTop: number, clientH: number, contentH: number, panelH: number): SliderRect {
  if (!(contentH > 0) || !(panelH > 0)) return { y: 0, h: Math.max(0, panelH) };
  const vis = Math.min(1, Math.max(0, clientH / contentH));
  let h = Math.max(vis * panelH, Math.min(MINIMAP_SLIDER_MIN_H, panelH));
  if (h > panelH) h = panelH;
  const maxTop = Math.max(0, contentH - clientH);
  const frac = maxTop > 0 ? Math.min(1, Math.max(0, scrollTop / maxTop)) : 0;
  let y = frac * (panelH - h);
  if (y < 0) y = 0;
  if (y + h > panelH) y = panelH - h;
  return { y, h };
}

/** Minimap y → editor scroll-space y (the inverse of the layout's `* scale`). */
export function scrollYAtPanelY(model: MinimapModel, y: number): number {
  if (!(model.scale > 0)) return 0;
  const clamped = Math.min(model.panelH, Math.max(0, y));
  return clamped / model.scale;
}

/**
 * Editor scroll-space y → the 1-based document line rendered there, by binary
 * search over the layout's `top`. Returns the nearest line when the point falls in
 * a gap (which only happens if metrics and content height disagree mid-scroll).
 */
export function lineAtScrollY(model: MinimapModel, scrollY: number): number {
  const n = model.lines.length;
  if (n === 0) return 1;
  if (scrollY <= model.lines[0]!.top) return model.lines[0]!.line;
  if (scrollY >= model.lines[n - 1]!.top) return model.lines[n - 1]!.line;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (model.lines[mid]!.top <= scrollY) lo = mid;
    else hi = mid;
  }
  const a = model.lines[lo]!;
  const b = model.lines[hi]!;
  return scrollY < a.top + a.h ? a.line : b.line;
}

/** Minimap y → the 1-based document line there (composition of the two above). */
export function lineAtPanelY(model: MinimapModel, y: number): number {
  return lineAtScrollY(model, scrollYAtPanelY(model, y));
}

/**
 * Pure drag maths for the slider. `grabOffset` is where inside the slider the
 * pointer went down, so the slider does not jump under the cursor.
 */
export function scrollTopFromSliderDrag(
  pointerY: number,
  grabOffset: number,
  panelH: number,
  sliderH: number,
  maxScroll: number,
): number {
  const track = panelH - sliderH;
  if (track <= 0 || maxScroll <= 0) return 0;
  const frac = Math.min(1, Math.max(0, (pointerY - grabOffset) / track));
  return Math.min(maxScroll, Math.max(0, frac * maxScroll));
}

/* ------------------------------------------------------------------ *
 * paint
 * ------------------------------------------------------------------ */

/** Colours for one paint pass, resolved from the active theme's tokens. */
export interface MinimapColors {
  bg: string;
  /** one colour per kind; heading levels get progressively stronger alpha */
  ink: Record<InkKind, string>;
}

/**
 * Minimal 2d surface: the component owns the canvas, a test owns a recorder.
 * `fillStyle` is typed exactly as the real canvas property types it, so a live
 * `CanvasRenderingContext2D` is assignable without a cast; the painter only ever
 * assigns colour strings.
 */
export interface Ctx2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
}

/**
 * Paint the ink **in device pixels**, into the backing store described by `ink`.
 *
 * The minimap must read as a *document thumbnail*, not a column of flat swatches, so
 * each bucket row is drawn with structure that matches its kind:
 *
 *  - heading  → a hairline the length of the heading's own text, indented by its level
 *  - rule     → a thin full-width hairline
 *  - math     → a centred "equation" bar with a thinner companion above it
 *  - code     → its glyphs plus a left gutter rail
 *  - quote    → its glyphs plus a left margin bar
 *  - list     → its glyphs plus a leading bullet at the row's own column
 *  - table    → its glyphs plus a couple of hairlines suggesting the grid's rows
 *  - html     → its glyphs bracketed by two gutter ticks
 *  - text     → the advance of every non-space character, whitespace left empty
 *
 * A glyph's ink **fills its lattice cell**, and cell edges are rounded: a cell is painted
 * `colX(c) → colX(c + 1)`, so consecutive lit cells tile with no hole whatever the dpr, and
 * a whitespace cell keeps at least one whole device pixel. Together with the mask — which
 * lights every column a glyph advances over — that is what makes the column read as text: a
 * Latin word rasterizes as one blob whose width is the word's length, a space opens a seam,
 * and Chinese reads as a dense block because Chinese carries no inter-word daylight.
 *
 * What it must **not** do is paint a stroke narrower than the step. The previous revision
 * painted 1 CSS px on a 2 CSS px lattice, which guarantees background between *any* two
 * neighbours: every word became a picket fence and — measured on the live page — a 76-char
 * line and a 10-char line came out at the same 0.43 strokes/CSS-px. Texture that does not
 * vary with the text is not a picture of it. `ink.markW` is therefore only for hairlines
 * (rails, brackets, grid rules), never for glyph ink.
 *
 * The horizontal ruling left the vertical one unstated, and the band height turned out to be
 * the same trap: a bucket covers as much document as it covers, and filling that whole height
 * paints a bar as tall as a line box whenever the document fits the column. An absolute stripe
 * then read wrong the other way (「间隔比例完全不对」) — 3 CSS px in a 21 CSS px line box is an
 * ink:box ratio of 0.14 where the shipped editor paints 13 of its 21 px (0.62). So glyph ink is
 * `stripeCssPx(row.h)`: a fraction of its own band, which is the document's line pitch
 * multiplied by the scale — the one quantity invariant under scaling, and the reason the
 * thumbnail's rhythm matches the editor's at `scale = 1` and in a compressed document alike.
 * The *extent* marks (code rail, quote bar, html brackets, table grid) keep the band — their
 * length is the information.
 *
 * Every stroke stays inside `[padX, canvasW - padX]` and inside the canvas height, and
 * the background is still painted first (the invariant the DOM-order contract tests
 * rely on). The routine stays pure — no real canvas needed — so the same code runs
 * against a test recorder.
 */
export function paintMinimapInk(
  ctx: Ctx2D,
  model: MinimapModel,
  colors: MinimapColors,
  ink: MinimapInkMetrics,
): void {
  // 1) background first — the contract tests assert fills[0] is this exact rect
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, ink.canvasW, ink.canvasH);

  const dpr = ink.dpr;
  const left = ink.padX; // ink never crosses this edge…
  const right = ink.canvasW - ink.padX; // …or this one
  const cols = Math.min(model.cols, ink.cols);
  /** The one ruler: the paint pass and the tests read the same cell edges. */
  const colX = (c: number) => cellEdge(ink, c);
  const ry = (y: number) => Math.round(y * dpr);
  const rh = (h: number) => Math.max(1, Math.round(h * dpr));
  const dev = (px: number) => Math.max(1, Math.round(px * dpr));
  const inkOf = (k: InkKind) => colors.ink[k] ?? colors.ink.text;

  /**
   * One rect per **maximal run** of lit columns, each covering the run's cells end to end.
   * Coalescing is what lets a word be one blob rather than `wordLength` strokes, and it also
   * bounds the work: a full row costs one `fillRect` per word, not per character.
   */
  const paintGlyphs = (row: MinimapRow, y: number, h: number) => {
    const g = row.glyph;
    if (!g) return false;
    let lit = false;
    let run = -1;
    for (let c = 0; c <= cols; c++) {
      const on = c < cols && g[c] === 1;
      if (on && run < 0) run = c;
      if (!on && run >= 0) {
        const x = colX(run);
        const w = Math.min(right, colX(c)) - x; // cells run..c-1, edge to edge
        if (w > 0) ctx.fillRect(x, y, w, h);
        run = -1;
        lit = true;
      }
    }
    return lit;
  };

  for (const row of model.rows) {
    if (row.kind === "blank") continue; // a blank line paints nothing at all
    const y = ry(row.y);
    const h = rh(row.h);
    // The band says how much of the document this bucket covers; the **stripe** is what the
    // reader sees of it. Filling the band (ruling 60, round three) made a prose line a bar as
    // tall as its whole line box whenever the document fit the column — `scale = 1`, the
    // welcome file in a tall window — and the bars stacked into slabs. An absolute cap fixed
    // the slabs and broke the rhythm the other way (间隔比例完全不对), because the ratio between
    // two lines' ink is what the reader recognises and an absolute height is a different ratio
    // at every scale. `stripeCssPx` is a fraction of *this* row's band, so the stripe's share
    // of the pitch equals the document's own, whatever the scale; and since a stripe can never
    // exceed its band there is nothing else to clamp. Extent marks are *not* striped: a rail,
    // margin bar or bracket says how far a block runs, so it keeps the band.
    const sh = dev(stripeCssPx(row.h));
    const sy = y + Math.floor((h - sh) / 2);
    const x0 = colX(row.col0);
    // the row's own advance, edge to edge — the same ruler `paintGlyphs` fills
    const wSpan = Math.max(1, Math.min(right - x0, colX(row.col0 + row.colW) - x0));
    switch (row.kind) {
      case "heading": {
        // A heading is a hairline as long as its own text, not a full-width slab: the
        // outline's depth is the point (level indents the start), a saturated band per
        // heading is what made the column read as blocks.
        const bh = dev(row.level <= 2 ? 2 : 1);
        const by = y + Math.floor((h - bh) / 2);
        ctx.fillStyle = inkOf("heading");
        ctx.fillRect(x0, by, wSpan, bh);
        break;
      }
      case "rule": {
        const bh = Math.min(dev(1), h);
        const by = y + Math.floor((h - bh) / 2);
        ctx.fillStyle = inkOf("rule");
        ctx.fillRect(left, by, right - left, bh);
        break;
      }
      case "math": {
        const span = right - left;
        const mw = span * 0.62;
        const mx = left + (span - mw) / 2;
        ctx.fillStyle = inkOf("math");
        ctx.fillRect(mx, sy, mw, Math.min(dev(1), sh));
        if (sh >= dev(2)) ctx.fillRect(mx + mw * 0.18, sy + dev(1), mw * 0.64, ink.markW);
        break;
      }
      case "code": {
        ctx.fillStyle = inkOf("code");
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, wSpan, sh);
        ctx.fillRect(left, y, ink.markW, h); // gutter rail
        break;
      }
      case "quote": {
        ctx.fillStyle = inkOf("quote");
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, wSpan, sh);
        ctx.fillRect(left, y, dev(1), h); // margin bar
        break;
      }
      case "list": {
        ctx.fillStyle = inkOf("list");
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, wSpan, sh);
        ctx.fillRect(x0, sy, dev(1), dev(1)); // bullet at the row's own column
        break;
      }
      case "table": {
        ctx.fillStyle = inkOf("table");
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, wSpan, sh);
        if (h >= dev(3)) {
          for (let k = 1; k <= 2; k++) {
            const ly = y + Math.round((h * k) / 3);
            ctx.fillRect(x0, ly, wSpan, ink.markW); // grid hairlines: the rows span the band
          }
        }
        break;
      }
      case "html": {
        ctx.fillStyle = inkOf("html");
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, wSpan, sh);
        ctx.fillRect(left, y, ink.markW, h);
        ctx.fillRect(right - ink.markW, y, ink.markW, h); // brackets
        break;
      }
      default: {
        // prose: one stripe per maximal run of lit columns, whitespace left as daylight. That
        // texture (paragraph widths, ragged right edge, word gaps, indent, wrap continuations)
        // is the whole point of the minimap.
        ctx.fillStyle = inkOf(row.kind);
        if (!paintGlyphs(row, sy, sh)) ctx.fillRect(x0, sy, ink.markW, sh); // spaces-only row
      }
    }
  }
}
