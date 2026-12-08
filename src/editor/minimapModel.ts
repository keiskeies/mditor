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
 */
import {
  MINIMAP_COLS,
  MINIMAP_MARK_W,
  MINIMAP_MAX_ROWS,
  MINIMAP_MIN_ROW_H,
  MINIMAP_PAD_X,
  MINIMAP_ROW_FLOOR,
  MINIMAP_SLIDER_MIN_H,
  MINIMAP_WIDTH_PX,
  cellW,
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
export function inkCells(s: string): number {
  let n = 0;
  for (const ch of s) {
    n += isWide(ch.codePointAt(0)!) ? 2 : 1;
    if (n > MINIMAP_COLS) return MINIMAP_COLS;
  }
  return n;
}

/** Leading whitespace of a line in ink cells (a tab is 4 cells, like the editor). */
export function indentCells(raw: string): number {
  let n = 0;
  for (const ch of raw) {
    if (ch === " ") n += 1;
    else if (ch === "\t") n += 4;
    else break;
  }
  return Math.min(n, Math.max(0, MINIMAP_COLS - 1));
}

/** Is this code point full-width (CJK / fullwidth forms)? Such glyphs eat two cells. */
function isWide(cp: number): boolean {
  return cp >= 0x1100 && (cp <= 0x115f || cp === 0x2329 || cp === 0x232a || (cp >= 0x2e80 && cp <= 0xa4cf));
}

/**
 * Which ink columns a line's glyphs light up, one slot per column (`MINIMAP_COLS`
 * slots, 1 = a glyph sits there). Whitespace leaves its column empty — that gap is
 * what makes prose read as a *glyph picture* rather than a solid block — and a wide
 * (CJK) glyph lights both columns it spans.
 */
export function glyphMask(raw: string): Uint8Array {
  const mask = new Uint8Array(MINIMAP_COLS);
  fillGlyphMask(mask, raw);
  return mask;
}

/** Fill a caller-owned mask with one line's picture; true if it lit anything. */
function fillGlyphMask(mask: Uint8Array, raw: string): boolean {
  mask.fill(0);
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
      if (col < MINIMAP_COLS) mask[col] = 1;
      if (w === 2 && col + 1 < MINIMAP_COLS) mask[col + 1] = 1;
      col += w;
    }
    if (col >= MINIMAP_COLS) break;
  }
  for (let c = 0; c < MINIMAP_COLS; c++) if (mask[c]) return true;
  return false;
}

/** OR several lines into one bucket's picture (a column is lit if any line lights it). */
function mergeMasks(lines: string[], from: number, to: number): Uint8Array | null {
  const g = new Uint8Array(MINIMAP_COLS);
  const scratch = new Uint8Array(MINIMAP_COLS);
  let any = false;
  for (let i = from; i <= to; i++) {
    if (!fillGlyphMask(scratch, lines[i]!)) continue;
    for (let c = 0; c < MINIMAP_COLS; c++) {
      if (scratch[c] && !g[c]) {
        g[c] = 1;
        any = true;
      }
    }
  }
  return any ? g : null;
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

/** one bucketed row of ink, in minimap pixels */
export interface MinimapRow {
  y: number;
  h: number;
  kind: InkKind;
  level: number;
  /** left edge of the ink, minimap pixels */
  x: number;
  /** ink width, minimap pixels */
  w: number;
  /** first / last model-line index covered by this row */
  from: number;
  to: number;
  /**
   * Per-column ink occupancy for prose rows (one slot per ink column; 1 = a glyph
   * occupies that column). Lets the paint pass draw a real glyph picture — gaps at
   * whitespace, CJK spanning two columns — instead of a featureless block. Set only
   * for `text` rows; other kinds paint their own shaped marks.
   */
  glyph?: Uint8Array;
}

export interface MinimapModel {
  lines: MinimapLine[];
  rows: MinimapRow[];
  /** minimap column height, px */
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
  blockKinds?: BlockType[];
  /** heading level per line index, from the outline (covers setext headings) */
  levels?: number[];
}

/** The whole model for a document. */
export function buildMinimapModel(text: string, opts: BuildOptions): MinimapModel {
  const src = text === "" ? [""] : text.split("\n");
  const lineCount = src.length;
  const panelH = Math.max(0, opts.panelH);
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
      indent: indentCells(raw),
      cells: kind === "blank" ? 0 : Math.max(0, Math.min(MINIMAP_COLS, inkCells(raw.trim()))),
      top,
      h,
    });
  }
  const last = model.lines[lineCount - 1];
  const contentH = Math.max(opts.contentH ?? 0, last ? last.top + last.h : 0);
  model.contentH = contentH;
  if (contentH <= 0) return model;
  model.scale = panelH / contentH;

  // 2. bucket so every ink row is >= MINIMAP_MIN_ROW_H and the row count fits the
  //    cap. Merging whole groups (never dropping lines) keeps the picture true.
  const avgH = contentH / lineCount;
  const maxRows = Math.max(1, Math.min(MINIMAP_MAX_ROWS, Math.floor(panelH / MINIMAP_MIN_ROW_H)));
  const mergeByMinRow = Math.ceil(MINIMAP_MIN_ROW_H / (model.scale * avgH));
  model.merge = Math.max(1, mergeByMinRow, Math.ceil(lineCount / maxRows));

  // 3. lay out the buckets. Heights are stored *unrounded*: the paint pass rounds,
  //    which keeps "no ink may leave the column" an exact property instead of one
  //    that a rounding step can break by a pixel.
  const cw = cellW();
  const maxRight = MINIMAP_WIDTH_PX - MINIMAP_PAD_X;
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
    let indent = Number.POSITIVE_INFINITY;
    let cells = 0;
    for (let i = from; i <= to; i++) {
      const l = model.lines[i]!;
      if (KIND_PRIORITY[l.kind] > KIND_PRIORITY[kind]) {
        kind = l.kind;
        level = l.level;
      }
      if (l.kind !== "blank") indent = Math.min(indent, l.indent);
      cells = Math.min(MINIMAP_COLS, cells + l.cells);
    }
    if (!Number.isFinite(indent)) indent = 0;
    if (kind === "blank") {
      model.blankSkipped++;
      continue;
    }
    const x = Math.min(maxRight - cw, MINIMAP_PAD_X + indent * cw);
    const w = Math.max(cw, Math.min(maxRight - x, cells * cw));
    const row: MinimapRow = { y, h, kind, level, x, w, from, to };
    if (kind === "text") {
      // prose keeps a per-column glyph picture (the OR of its member lines) so the
      // paint pass can draw real text texture instead of one solid bar
      const glyph = mergeMasks(src, from, to);
      if (glyph) row.glyph = glyph;
    }
    model.rows.push(row);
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
 * Paint the ink. The minimap must read as a *document thumbnail*, not a column of
 * flat swatches, so each bucket row is drawn with structure that matches its kind:
 *
 *  - heading  → a level-graded rule (thick + flush-left for H1, thin + indented for
 *              deeper headings) so the outline's depth reads at a glance
 *  - rule     → a thin full-width hairline
 *  - math     → a centred "equation" bar with a thinner companion above it
 *  - code     → a filled span plus a left gutter rail
 *  - quote    → a filled span plus a left margin bar
 *  - list     → a filled span plus a leading bullet; the indent is the row's own x,
 *              so nested lists sit further right for free
 *  - table    → a filled cell plus a couple of hairlines suggesting the grid's rows
 *  - html     → a faint span bracketed by two gutter ticks
 *  - text     → a filled span whose width already encodes how full the line is
 *
 * Every stroke stays inside `[MINIMAP_PAD_X, MINIMAP_WIDTH_PX - MINIMAP_PAD_X]` and
 * inside the panel's height, and the background is still painted first (the
 * invariant the DOM-order contract tests rely on). The routine stays pure — no
 * real canvas needed — so the same code runs against a test recorder.
 */
export function paintMinimapInk(ctx: Ctx2D, model: MinimapModel, colors: MinimapColors, w: number): void {
  // 1) background first — the contract tests assert fills[0] is this exact rect
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, w, model.panelH);

  const maxRight = MINIMAP_WIDTH_PX - MINIMAP_PAD_X; // ink never crosses this edge
  const cw = cellW();
  const markW = Math.max(1, MINIMAP_MARK_W);
  const ry = (y: number) => Math.round(y);
  const rh = (h: number) => Math.max(1, Math.round(h));
  const inkOf = (k: InkKind) => colors.ink[k] ?? colors.ink.text;

  for (const row of model.rows) {
    if (row.kind === "blank") continue; // a blank line paints nothing at all
    const y = ry(row.y);
    const h = rh(row.h);
    switch (row.kind) {
      case "heading": {
        // thicker + flush-left for H1, thinner + indented for deeper headings
        const bh = Math.max(2, 7 - row.level);
        const left = MINIMAP_PAD_X + (row.level - 1) * 3;
        const bw = Math.max(MINIMAP_PAD_X, maxRight - left);
        const by = y + Math.floor((h - bh) / 2);
        ctx.fillStyle = inkOf("heading");
        ctx.fillRect(left, by, bw, bh);
        break;
      }
      case "rule": {
        const bh = Math.min(2, h);
        const by = y + Math.floor((h - bh) / 2);
        ctx.fillStyle = inkOf("rule");
        ctx.fillRect(MINIMAP_PAD_X, by, maxRight - MINIMAP_PAD_X, bh);
        break;
      }
      case "math": {
        const mw = (maxRight - MINIMAP_PAD_X) * 0.62;
        const mx = MINIMAP_PAD_X + (maxRight - MINIMAP_PAD_X - mw) / 2;
        ctx.fillStyle = inkOf("math");
        ctx.fillRect(mx, y, mw, Math.min(2, h));
        if (h >= 4) ctx.fillRect(mx + mw * 0.18, y + 2, mw * 0.64, 1);
        break;
      }
      case "code": {
        ctx.fillStyle = inkOf("code");
        ctx.fillRect(row.x, y, row.w, h);
        ctx.fillRect(MINIMAP_PAD_X, y, 1, h); // gutter rail
        break;
      }
      case "quote": {
        ctx.fillStyle = inkOf("quote");
        ctx.fillRect(row.x, y, row.w, h);
        ctx.fillRect(MINIMAP_PAD_X, y, 2, h); // margin bar
        break;
      }
      case "list": {
        ctx.fillStyle = inkOf("list");
        ctx.fillRect(row.x, y, row.w, h);
        ctx.fillRect(row.x, y, 2, 2); // bullet
        break;
      }
      case "table": {
        ctx.fillStyle = inkOf("table");
        ctx.fillRect(row.x, y, row.w, h);
        if (h >= 3) {
          for (let k = 1; k <= 2; k++) {
            const ly = y + Math.round((h * k) / 3);
            ctx.fillRect(row.x, ly, row.w, 1); // grid hairlines
          }
        }
        break;
      }
      case "html": {
        ctx.fillStyle = inkOf("html");
        ctx.fillRect(row.x, y, row.w, h);
        ctx.fillRect(MINIMAP_PAD_X, y, 1, h);
        ctx.fillRect(maxRight - 1, y, 1, h); // brackets
        break;
      }
      case "text": {
        // prose is painted as a real glyph picture: one mark per lit ink column,
        // whitespace left empty — that texture (paragraph widths, ragged right
        // edge, word gaps) is the whole point of the minimap, and a single solid
        // bar threw it away. `row.glyph` is the OR of the bucket's member lines,
        // so a merged bucket still reads as "a run of text this wide".
        ctx.fillStyle = inkOf("text");
        const glyph = row.glyph;
        let lit = false;
        if (glyph) {
          for (let c = 0; c < glyph.length; c++) {
            if (!glyph[c]) continue;
            const mx = MINIMAP_PAD_X + c * cw;
            if (mx + markW > maxRight + 0.5) break; // never cross the ink edge
            ctx.fillRect(mx, y, markW, h);
            lit = true;
          }
        }
        if (!lit) ctx.fillRect(row.x, y, markW, h); // a spaces-only row: still one cell
        break;
      }
      default: {
        // any unrecognised kind: width already encodes line fullness
        ctx.fillStyle = inkOf(row.kind);
        ctx.fillRect(row.x, y, row.w, h);
      }
    }
  }
}
