/**
 * FR-ed-08 (B59) — the editor minimap: a 90 px picture of the whole document plus a
 * viewport slider that appears on hover (§5.1 「minimap | 宽 90px，滑块 hover 显现」,
 * FR-ed-08 「缩略图 minimap（默认开，宽 90px）」).
 *
 * Why each piece is where it is:
 *
 *  - **All numbers come from `minimapGeometry.ts`** (ruling 19): the component applies
 *    them as inline styles and `app.css` receives them as custom properties, so the
 *    §5.1 row, the model math and the DOM cannot drift apart. The column is
 *    `flex: 0 0 auto` — in Split mode the preview takes the remaining width, and a
 *    minimap that could be squeezed would silently invalidate the cell metrics its ink
 *    was drawn with.
 *  - **The ink is one canvas; the slider is one div.** The canvas costs O(rows)
 *    regardless of document size, which is what keeps a keystroke cheap. The slider is
 *    DOM: its fill and border are coloured per state (`MINIMAP_SLIDER_OPACITY_IDLE` /
 *    `..._HOVER` / `..._BORDER_OPACITY_IDLE`), so the *fill* appears on hover while the
 *    border stays faintly present — one element `opacity` would fade both and leave the
 *    grab target undiscoverable (and make the hover test vacuous). The hover *state* is
 *    React's (`onMouseEnter` / `onMouseLeave` → `data-hover` / `data-shown`), because the
 *    two colours are inline styles and an inline `background`/`border` always outranks a
 *    stylesheet `:hover` rule — so a colour rule in `app.css` would be inert by
 *    construction. What `app.css` legitimately adds is the fade (`transition` reading the
 *    `--mm-hover-ms` this component publishes) and the reduced-motion opt-out; the
 *    inline colours are also what the tests can observe, since jsdom resolves neither
 *    stylesheets nor `:hover`.
 *  - **Metrics are CodeMirror's, not ours.** `viewportLineBlocks` + `defaultLineHeight`
 *    give real tops/heights inside the viewport, so soft-wrapped lines, widgets and
 *    blank lines occupy exactly the space they really do. Outside the viewport we fall
 *    back to the uniform line height, re-anchoring at every real block boundary, so the
 *    picture is exact where the user is looking and approximately true elsewhere — which
 *    is all a 90 px column can show anyway.
 *  - **Click and drag never mix coordinate systems.** A click maps panel y → editor
 *    scroll-space y → the real line there, then scrolls *that line's pixel top* into
 *    view; dragging works entirely in scroll space. Nothing accumulates error.
 *  - **The caret follows a jump**, because pointing at a heading in the minimap and then
 *    typing is the reason the feature exists (a selection dispatch does not scroll).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { EditorView } from "@codemirror/view";
import { splitBlocks } from "../preview/blocks.js";
import { outlineFromBlocks } from "./md/outline.js";
import { useSettings } from "../app/settings.js";
import { useTheme } from "../app/themeMode.js";
import { useMode } from "../app/stores.js";
import { t } from "../i18n/index.js";
import {
  MINIMAP_HOVER_TRANSITION_MS,
  MINIMAP_INK_ALPHA,
  MINIMAP_INK_DEBOUNCE_MS,
  MINIMAP_MAX_DPR,
  MINIMAP_SLIDER_BORDER_IDLE_PCT,
  MINIMAP_SLIDER_BORDER_OPACITY_IDLE,
  MINIMAP_SLIDER_OPACITY_HOVER,
  MINIMAP_SLIDER_OPACITY_IDLE,
  MINIMAP_WIDTH_PX,
  inkMetricsFor,
} from "./minimapGeometry.js";
import {
  blockKindPerLine,
  buildMinimapModel,
  lineAtPanelY,
  paintMinimapInk,
  scrollYAtPanelY,
  scrollTopFromSliderDrag,
  sliderRect,
  type MinimapColors,
  type MinimapModel,
} from "./minimapModel.js";

export interface MinimapProps {
  tabId: string;
  /** the live view, handed over by EditorArea once the view is mounted */
  view: EditorView | null;
  /** document text of the active tab: any change re-schedules an ink rebuild */
  docText: string;
}

interface Snapshot {
  panelW: number;
  panelH: number;
  scrollTop: number;
  clientH: number;
  contentH: number;
}

/* ------------------------------ colour ------------------------------ */

/**
 * A colour this code can blend. Anything that is not a 3/6-digit hex (a named colour,
 * an `rgb()`, a malformed value, or an `url()` smuggled through a custom property) gets
 * the fallback: a wrong colour is survivable, an exception inside the paint loop is not.
 */
export function hexOrFallback(v: string, fallback = "#000000"): string {
  const s = v.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) return "#" + s.slice(1).split("").map((c) => c + c).join("");
  return fallback;
}

function rgbOf(hex: string): [number, number, number] {
  const h = hexOrFallback(hex, "#000000");
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

/** `fg` over `bg` at `alpha` — the ink's only compositing primitive. */
function mix(bg: string, fg: string, alpha: number): string {
  const b = rgbOf(bg);
  const f = rgbOf(fg);
  const c = f.map((x, i) => Math.round(b[i]! * (1 - alpha) + x * alpha));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** `fg` at `alpha`, letting whatever is behind show through — the slider fades, so it
 *  needs real alpha rather than a pre-blended colour. */
function rgbaOf(fg: string, alpha: number): string {
  const f = rgbOf(fg);
  return `rgba(${f[0]}, ${f[1]}, ${f[2]}, ${alpha})`;
}

export interface MinimapPalette {
  /** the canvas colours: the column background plus one ink per kind */
  colors: MinimapColors;
  sliderFillIdle: string;
  sliderFillHover: string;
  sliderBorderIdle: string;
  sliderBorderHover: string;
}

/** The six theme values the minimap needs; a token that is absent falls back. */
export interface MinimapTokens {
  bg: string;
  fg: string;
  accent: string;
  heading: string;
  code: string;
  quote: string;
}

/**
 * The colour algebra, isolated from the DOM so the exact numbers are assertable.
 * Alpha compositing is done by hand rather than with `rgba()` on the ink because the
 * ink is painted into an opaque canvas: pre-blending over `--bg-editor` keeps the
 * picture identical to what the compositor would produce while costing one fill each.
 */
export function paletteFromTokens(tk: MinimapTokens): MinimapPalette {
  const bg = hexOrFallback(tk.bg, "#ffffff");
  const fg = hexOrFallback(tk.fg, "#000000");
  const accent = hexOrFallback(tk.accent, "#1f6feb");
  const syntax = hexOrFallback(tk.heading, accent);
  const code = hexOrFallback(tk.code, fg);
  const quote = hexOrFallback(tk.quote, fg);
  return {
    colors: {
      bg,
      ink: {
        blank: "transparent",
        // The kinds are told apart by their *texture* (rail, bullet, hairline, bracket),
        // so the alphas stay in the narrow band the §5.1 row states — see MINIMAP_INK_ALPHA.
        text: mix(bg, fg, MINIMAP_INK_ALPHA.text),
        heading: mix(bg, syntax, MINIMAP_INK_ALPHA.heading),
        code: mix(bg, code, MINIMAP_INK_ALPHA.code),
        list: mix(bg, fg, MINIMAP_INK_ALPHA.list),
        quote: mix(bg, quote, MINIMAP_INK_ALPHA.quote),
        rule: mix(bg, fg, MINIMAP_INK_ALPHA.rule),
        table: mix(bg, fg, MINIMAP_INK_ALPHA.table),
        math: mix(bg, accent, MINIMAP_INK_ALPHA.math),
        html: mix(bg, fg, MINIMAP_INK_ALPHA.html),
      },
    },
    // The slider's two halves are coloured, not opacity-modulated: the *fill* is the
    // thing §5.1 says appears on hover, while the border keeps a faint idle presence so
    // the grab target stays discoverable. One element `opacity` would fade both — the
    // slider would be undiscoverable, and the hover test would be vacuous because both
    // states would report the same opacity.
    sliderFillIdle: "transparent",
    sliderFillHover: rgbaOf(accent, MINIMAP_SLIDER_OPACITY_HOVER),
    sliderBorderIdle: rgbaOf(fg, MINIMAP_SLIDER_BORDER_OPACITY_IDLE),
    sliderBorderHover: rgbaOf(accent, 0.9),
  };
}

/** Read the tokens off an element (inline custom properties included). */
export function readMinimapTokens(el: Element): MinimapTokens {
  const cs = getComputedStyle(el);
  const tok = (name: string, fb: string) => (cs.getPropertyValue(name) || "").trim() || fb;
  return {
    bg: tok("--bg-editor", "#ffffff"),
    fg: tok("--fg", "#000000"),
    accent: tok("--accent", "#1f6feb"),
    heading: tok("--syn-heading", "#1f6feb"),
    code: tok("--syn-string", "#000000"),
    quote: tok("--syn-comment", "#000000"),
  };
}

/**
 * Colours from the *active theme's tokens*, resolved against the panel element, so a
 * theme swap needs no light/dark branch in this file — the same rule `light.css` states
 * ("components have zero theme branches"). Headings deliberately reuse `--syn-heading`:
 * the minimap and the editor then agree that a heading is a different *thing*, not just
 * a different weight.
 */
export function minimapPalette(el: Element): MinimapPalette {
  return paletteFromTokens(readMinimapTokens(el));
}

/**
 * The palette before the panel has been measured is whatever the colour helper produces
 * from empty tokens — i.e. its documented fallbacks. Stated once here so the render path
 * carries no colour literal that could disagree with §5.1 (the geometry contract test
 * forbids restating a figure in this file).
 */
const INITIAL_PALETTE = paletteFromTokens({ bg: "", fg: "", accent: "", heading: "", code: "", quote: "" });

/* ------------------------------ metrics ------------------------------ */

/**
 * Per-line tops/heights in the editor's own scroll space. Inside the viewport these are
 * CodeMirror's real blocks (so a soft-wrapped line is as tall as it renders); outside it
 * they are the uniform line height, with the running total re-anchored at every real
 * block boundary so nothing accumulates.
 */
export function lineMetrics(view: EditorView): { tops: number[]; heights: number[] } {
  const n = view.state.doc.lines;
  const heights: number[] = new Array<number>(n);
  const starts = new Map<number, number>();
  for (const b of view.viewportLineBlocks) {
    const a = view.state.doc.lineAt(b.from).number - 1;
    const z = view.state.doc.lineAt(Math.max(b.from, Math.min(b.to, view.state.doc.length))).number - 1;
    const each = b.height / Math.max(1, z - a + 1);
    for (let i = a; i <= z && i < n; i++) heights[i] = each;
    starts.set(a, b.top);
  }
  const unit = view.defaultLineHeight || 20;
  for (let i = 0; i < n; i++) if (heights[i] === undefined) heights[i] = unit;
  const tops: number[] = new Array<number>(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const real = starts.get(i);
    if (real !== undefined) acc = real;
    tops[i] = acc;
    acc += heights[i]!;
  }
  return { tops, heights };
}

/* ------------------------------ component ------------------------------ */

export function Minimap({ tabId, view, docText }: MinimapProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modelRef = useRef<MinimapModel | null>(null);
  const scrollRef = useRef({ scrollTop: 0, clientH: 0, contentH: 0 });
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [palette, setPalette] = useState<MinimapPalette>(INITIAL_PALETTE);

  /** mirror the editor's scroll numbers + the column's box into state */
  const readSnapshot = useCallback((): Snapshot | null => {
    const panel = panelRef.current;
    if (!panel) return null;
    const sc = view?.scrollDOM;
    const s: Snapshot = {
      panelW: panel.clientWidth || MINIMAP_WIDTH_PX,
      panelH: panel.clientHeight,
      scrollTop: sc?.scrollTop ?? 0,
      clientH: sc?.clientHeight ?? 0,
      contentH: sc?.scrollHeight ?? 0,
    };
    scrollRef.current = { scrollTop: s.scrollTop, clientH: s.clientH, contentH: s.contentH };
    setSnap((prev) =>
      prev &&
      Math.abs(prev.panelW - s.panelW) < 0.5 &&
      Math.abs(prev.panelH - s.panelH) < 0.5 &&
      Math.abs(prev.scrollTop - s.scrollTop) < 0.5 &&
      prev.clientH === s.clientH &&
      prev.contentH === s.contentH
        ? prev
        : s,
    );
    return s;
  }, [view]);

  /** rebuild + repaint the ink, and refresh the slider geometry */
  const repaint = useCallback(() => {
    const panel = panelRef.current;
    const canvas = canvasRef.current;
    if (!panel || !canvas) return;
    const s = readSnapshot() ?? {
      panelW: MINIMAP_WIDTH_PX,
      panelH: panel.clientHeight,
      scrollTop: 0,
      clientH: 0,
      contentH: 0,
    };
    const pw = s.panelW;
    const ph = s.panelH;
    const pal = minimapPalette(panel);
    setPalette((prev) =>
      prev.colors.bg === pal.colors.bg && prev.sliderFillHover === pal.sliderFillHover ? prev : pal,
    );
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, MINIMAP_MAX_DPR));
    // One source for the lattice: the same metrics object sizes the canvas, builds the
    // model's columns and drives the paint pass, so the picture cannot be laid out for a
    // resolution the canvas it lands in does not have (ruling 60).
    const ink = inkMetricsFor(pw, ph, dpr);
    if (canvas.width !== ink.canvasW) canvas.width = ink.canvasW;
    if (canvas.height !== ink.canvasH) canvas.height = ink.canvasH;
    // jsdom hands back a null context for <canvas>: the model and the slider are still
    // built (and asserted by tests), there is simply nothing to draw into.
    const ctx = canvas.getContext("2d");

    if (!view || ph <= 0) {
      modelRef.current = null;
      if (ctx) {
        ctx.fillStyle = pal.colors.bg;
        ctx.fillRect(0, 0, ink.canvasW, ink.canvasH);
      }
      return;
    }
    const text = view.state.doc.toString();
    const lineCount = view.state.doc.lines;
    // the same §7.4.1 block stream the preview and the outline consume, so a fence body
    // or a setext heading reads identically in all three surfaces
    const blocks = splitBlocks(text);
    const kinds = blockKindPerLine(blocks, lineCount);
    const levels: number[] = new Array<number>(lineCount).fill(0);
    for (const h of outlineFromBlocks(blocks)) {
      if (h.line >= 1 && h.line <= lineCount) levels[h.line - 1] = h.level;
    }
    const m = lineMetrics(view);
    const model = buildMinimapModel(text, {
      panelH: ph,
      contentH: s.contentH,
      tops: m.tops,
      heights: m.heights,
      blockKinds: kinds,
      levels,
      metrics: ink,
      // the picture's vertical axis is capped at the same compression the 82-column lattice
      // applies horizontally; without it a short doc's `scale = 1` stretches the pitch and
      // every word reads as a vertical bar
      charWidthPx: view.defaultCharacterWidth || 0,
    });
    modelRef.current = model;
    if (ctx) paintMinimapInk(ctx, model, pal.colors, ink);
  }, [view, readSnapshot]);

  // ink rebuild after an edit / tab switch / remount — debounced, because the document
  // changes on every keystroke while the picture only needs to follow its shape
  useEffect(() => {
    if (!view) {
      repaint();
      return undefined;
    }
    const timer = setTimeout(() => repaint(), MINIMAP_INK_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [view, docText, tabId, repaint]);

  // the scroller's own events keep the slider in step with the viewport
  useEffect(() => {
    if (!view) return undefined;
    const sc = view.scrollDOM;
    const onScroll = () => readSnapshot();
    sc.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => repaint());
    ro.observe(sc);
    return () => {
      sc.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [view, readSnapshot, repaint]);

  // settings and mode change the *metrics* the picture is built from: word wrap changes
  // every wrapped line's height, font size/line height change all of them, live mode
  // renders widgets, and the theme changes the palette. CodeMirror re-measures
  // asynchronously, so the repaint runs once now and once after the next frame.
  const settings = useSettings((s) => s.settings);
  // F-16: the palette below is read out of the *painted* theme's tokens, and under
  // 跟随系统 an OS flip leaves `settings.theme` untouched — only the resolved value moves.
  const paintedTheme = useTheme((s) => s.resolved);
  const mode = useMode((s) => s.mode);
  useEffect(() => {
    if (!view) return undefined;
    repaint();
    const raf = requestAnimationFrame(() => repaint());
    return () => cancelAnimationFrame(raf);
  }, [
    view,
    repaint,
    mode,
    settings.wordWrap,
    settings.fontSize,
    settings.lineHeight,
    settings.fontFamily,
    settings.showLineNumbers,
    paintedTheme,
    settings.liveHideMarkers,
  ]);

  /* ------------------------------ interaction ------------------------------ */

  /** panel y → the editor line there → that line's real pixel top, and the caret too */
  const jumpToPanelY = useCallback(
    (y: number) => {
      const model = modelRef.current;
      const sc = view?.scrollDOM;
      if (!model || !sc) return;
      const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
      const target = Math.min(maxTop, Math.max(0, scrollYAtPanelY(model, y)));
      sc.scrollTop = target;
      const line = lineAtPanelY(model, y);
      try {
        const l = view!.state.doc.line(line);
        view!.dispatch({ selection: { anchor: l.from } });
      } catch {
        // the document changed between the model build and the click: the scroll still
        // landed where the user aimed, which is the part that must not break
      }
    },
    [view],
  );

  const onPointerDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const panel = panelRef.current;
      if (!panel || !view) return;
      e.preventDefault();
      const rect = panel.getBoundingClientRect();
      const panelH = rect.height || panel.clientHeight;
      const sc = view.scrollDOM;
      const s = scrollRef.current;
      const maxScroll = Math.max(0, s.contentH - s.clientH);
      const sr = sliderRect(s.scrollTop, s.clientH, s.contentH, panelH);
      const y = e.clientY - rect.top;
      const grabInside = maxScroll > 0 && y >= sr.y && y <= sr.y + sr.h;
      const grabOffset = grabInside ? y - sr.y : 0;
      setDragging(true);
      if (!grabInside) jumpToPanelY(y);
      const move = (ev: MouseEvent) => {
        const my = ev.clientY - rect.top;
        if (grabInside) sc.scrollTop = scrollTopFromSliderDrag(my, grabOffset, panelH, sr.h, maxScroll);
        else jumpToPanelY(my);
        readSnapshot();
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        setDragging(false);
        readSnapshot();
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    },
    [view, jumpToPanelY, readSnapshot],
  );

  /* ------------------------------ render ------------------------------ */

  const slider = useMemo(() => {
    if (!snap || !view) return null;
    if (snap.contentH <= 0 || snap.panelH <= 0) return null;
    // no slider when everything already fits: it would claim there is more to see
    if (snap.contentH <= snap.clientH) return null;
    return sliderRect(snap.scrollTop, snap.clientH, snap.contentH, snap.panelH);
  }, [snap, view]);

  const shown = hover || dragging;
  const fill = shown ? palette.sliderFillHover : palette.sliderFillIdle;
  const border = shown ? palette.sliderBorderHover : palette.sliderBorderIdle;

  return (
    <div
      ref={panelRef}
      className="minimap"
      data-testid="minimap"
      data-width={MINIMAP_WIDTH_PX}
      data-hover={shown ? "1" : "0"}
      data-tab={tabId}
      aria-hidden="true"
      title={t("minimap.hint")}
      style={{
        // the frozen slider numbers are published for app.css (transition + :hover rule)
        // so the stylesheet and this component cannot state different values
        ["--mm-slider-idle" as string]: String(MINIMAP_SLIDER_OPACITY_IDLE),
        ["--mm-slider-hover" as string]: String(MINIMAP_SLIDER_OPACITY_HOVER),
        ["--mm-slider-border-idle" as string]: MINIMAP_SLIDER_BORDER_IDLE_PCT,
        ["--mm-hover-ms" as string]: `${MINIMAP_HOVER_TRANSITION_MS}ms`,
        width: `${MINIMAP_WIDTH_PX}px`,
        minWidth: `${MINIMAP_WIDTH_PX}px`,
        flex: "0 0 auto",
        // load-bearing, so inline rather than only in the stylesheet: the ink canvas and
        // the slider are absolutely positioned inside this column, and the canvas must be
        // clipped to it (a rounded-up paint row may cross the last edge by <1px)
        position: "relative",
        overflow: "hidden",
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onMouseDown={onPointerDown}
    >
      <canvas
        ref={canvasRef}
        data-testid="minimap-canvas"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }}
      />
      {slider ? (
        <div
          data-testid="minimap-slider"
          className="minimap__slider"
          data-shown={shown ? "1" : "0"}
          style={{
            position: "absolute",
            left: 0,
            width: "100%",
            top: `${slider.y}px`,
            height: `${slider.h}px`,
            background: fill,
            border: `1px solid ${border}`,
            boxSizing: "border-box",
            cursor: "grab",
          }}
        />
      ) : null}
    </div>
  );
}
