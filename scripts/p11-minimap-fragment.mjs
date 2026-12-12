/**
 * The page `scripts/minimap-texture-probe.mjs` measures.
 *
 * It is a string served (through vite's own `transformIndexHtml`, so bare imports and the
 * app's transform pipeline behave exactly as they do for `index.html`) by the probe's own
 * middleware, because the point of the measurement is the *shipped* surface: the real
 * `Minimap` component, the real `paintMinimapInk`, the real theme tokens, mounted on a real
 * CodeMirror `EditorView` inside real Chromium. A hand-copied canvas would only prove that
 * the probe can draw what the probe intended.
 *
 * Four canvases sit beside the app's, and each one is a *different* rejected lattice:
 *
 *  - The `#mm-host` / `#mm-cjk-host` / `#mm-latin-host` canvases — the app's, filled by the
 *    component's own paint pass from a mixed, a Chinese-only and a Latin-only document. The two
 *    single-script columns exist because the claims a picture of text must support cannot be
 *    read off one mixed canvas: a Latin letter seam is exactly as narrow as a fused Chinese
 *    pair, and a space-free Chinese row makes "a space stays open" unanswerable.
 *  - `mm-legacy` — **round one** (the 「太缩略了」 look): a 90/(2·4+41) ≈ 1.8367 CSS-px step
 *    painted 2 px wide, two lit columns per CJK glyph. The step is narrower than the ink, so
 *    the second stroke starts before the first ends. It must read as **zero interior
 *    daylight**: a run of text is a slab and a space does not exist.
 *  - `mm-comb` / `mm-comb-latin` — **round two** (the 「怎么成这样了」 look): a 2 CSS-px step with
 *    a 1 CSS-px stroke and one lit column per wide glyph. The step is twice the ink, so
 *    background is guaranteed between *any* two columns — including inside every word. It must
 *    read as a **uniform** texture: every run the same width, and the *same* width on a
 *    20-character and a 2-character line whatever the text says. If the shipped canvas's "ink
 *    varies with the text" criterion does not reject this, the instrument cannot see a comb and
 *    no reading from it can be trusted.
 *  - `mm-v-slab` / `mm-v-thin` — **round three**, both readings of it (「缩略图怎么越来越高了」 and
 *    「间隔比例完全不对」). These two differ from the shipped picture **only in y**: the horizontal
 *    lattice is the shipped one (82 one-CSS-px columns, a wide glyph lights both of its columns,
 *    ink fills the advance), the same ten Chinese lines, the same colours. `mm-v-slab` fills each
 *    line's whole band; `mm-v-thin` paints an absolute 3 CSS px in a 22 CSS px pitch. Both read
 *    as a *good picture* to every horizontal criterion above — same blob vocabulary, same word
 *    widths, same seams — which is exactly why the vertical measurement exists. If these two are
 *    not rejected by the column scan, no vertical reading from this page means anything.
 *
 * The fixture is prose only on purpose. A rule row is a deliberate full-width hairline and
 * a heading row a deliberate bar; mixing them in would let a "sparsest row" scan wander
 * onto ink that is *meant* to be continuous and blur what the numbers mean.
 */
export const P11_INK_PROBE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>mditor minimap ink probe</title>
<style>
  html, body { margin: 0; height: 100%; background: #1b1e23; }
  #wrap { display: flex; gap: 12px; padding: 8px; align-items: flex-start; }
  /* Three editors side by side: the mixed document (CJK + Latin, the reported README shape), a
     CJK-only one and a Latin-only one. The two single-script columns exist because the two claims
     a picture of text must support cannot be read off the mixed one — in it, a Latin within-word
     seam is exactly as narrow as a fused Chinese pair, and a space-free Chinese row makes "a
     space stays open" unanswerable. */
  #editor { width: 470px; height: 520px; overflow: auto; border: 1px solid #333; }
  #editor-cjk { width: 300px; height: 520px; overflow: auto; border: 1px solid #333; }
  #editor-latin { width: 300px; height: 520px; overflow: auto; border: 1px solid #333; }
  .cm-editor { background: #1b1e23; color: #d6d9de; }
  .cm-scroller { font: 14px/22px Consolas, monospace; }
  #panel { display: flex; gap: 8px; height: 520px; }
  #mm-host { display: flex; height: 520px; }
  #mm-cjk-host { display: flex; height: 520px; }
  #mm-latin-host { display: flex; height: 520px; }
  #mm-legacy, #mm-comb, #mm-comb-latin, #mm-v-slab, #mm-v-thin { width: 90px; height: 520px; background: #1b1e23; }
</style>
</head>
<body>
<div id="wrap">
  <div id="editor"></div>
  <div id="editor-cjk"></div>
  <div id="editor-latin"></div>
  <div id="panel">
    <div id="mm-host"></div>
    <div id="mm-cjk-host"></div>
    <div id="mm-latin-host"></div>
    <canvas id="mm-legacy"></canvas>
    <canvas id="mm-comb"></canvas>
    <canvas id="mm-comb-latin"></canvas>
    <canvas id="mm-v-slab"></canvas>
    <canvas id="mm-v-thin"></canvas>
  </div>
</div>
<script type="module">
import * as React from "react";
import { createRoot } from "react-dom/client";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
// imported, not <link>ed: vite's dev server serves CSS as a JS module, so a stylesheet
// tag would fetch the module source and apply none of it. Same three files main.tsx loads.
import "/src/theme/tokens.css";
import "/src/theme/dark.css";
import "/src/app.css";
import { Minimap } from "/src/editor/Minimap.tsx";

document.documentElement.dataset.theme = "dark";

/* Prose only, CJK first (the reported case: a Chinese README read as blue slabs), then
   Latin. Every line stays under the column's 40 columns even at the 89-device-px canvas the
   component actually measures, so no row saturates by clipping — clipping is a different
   question from fusing, and a fixture that clips could not witness the ragged right edge. */
const CJK = [
  "这是一段中等长度的中文文字",
  "缩略图里应该是短划线而不是色条",
  "词与词之间要留有可见的缝隙",
  "段落宽度在这里能一眼看出来",
  "第二段的第一行紧接上一段",
  "第二段仍然继续用于验证参差",
  "第三段写得明显更短一些",
  "中文正文没有空格靠一笔笔点出",
  "两笔之间不留底色整段就连成条",
  "最后一行到此结束便于对照",
];
const LATIN = [
  "The quick brown fox jumped over.",
  "A second sentence shows the edge.",
  "Words keep daylight between them.",
  "One more line of Latin prose here.",
  "Short line pulls the edge in.",
  "The last line of the block ends.",
];
const DOC = CJK.concat([""], LATIN).join("\\n");
const CJK_DOC = CJK.join("\\n");

const editorEl = document.getElementById("editor");
const editorCjkEl = document.getElementById("editor-cjk");
const view = new EditorView({ state: EditorState.create({ doc: DOC }), parent: editorEl });
const viewCjk = new EditorView({ state: EditorState.create({ doc: CJK_DOC }), parent: editorCjkEl });

const root = createRoot(document.getElementById("mm-host"));
const mount = () => root.render(React.createElement(Minimap, { tabId: "probe", view, docText: DOC }));
mount();

/* Two columns of one-script-only lines, because the two claims a picture of text has to
   support cannot be read off a mixed canvas.

   CJK-only: ruling 60 (round two) says a Chinese line reads as a **dense block** — it carries
   no inter-word daylight — so this is where "wider blobs and denser ink than the round-two
   control painted from the same lines" is checked. Asking this canvas for interior gaps would
   fail a *correct* picture, which is exactly the mistake the previous gate made.

   Latin-only: words are 1..12 characters and every multi-blob row contains a real space, so
   this is where "a word spans several columns" and "a space stays open" are checked. On the
   mixed canvas a space-free Chinese row makes the second demand unanswerable, and a Latin
   letter seam is exactly as narrow as a fused Chinese pair makes the first one ambiguous. */
const rootCjk = createRoot(document.getElementById("mm-cjk-host"));
const mountCjk = () => rootCjk.render(React.createElement(Minimap, { tabId: "probe-cjk", view: viewCjk, docText: CJK_DOC }));
mountCjk();

const LATIN_DOC = LATIN.join("\\n");
const editorLatinEl = document.getElementById("editor-latin");
const viewLatin = new EditorView({ state: EditorState.create({ doc: LATIN_DOC }), parent: editorLatinEl });
const rootLatin = createRoot(document.getElementById("mm-latin-host"));
const mountLatin = () => rootLatin.render(React.createElement(Minimap, { tabId: "probe-latin", view: viewLatin, docText: LATIN_DOC }));
mountLatin();

/* Two **different** rejected lattices, painted from the same Chinese fixture lines, so each
   one answers only its own question.

   Round one ("太缩略了"): 41 columns at a 1.8367 CSS-px step painted 2px wide, two lit
   columns per wide glyph. Step < ink, so the second stroke begins before the first ends —
   this must read as a slab with zero interior daylight.

   Round two ("怎么成这样了"): 41 columns at the same step but painted MARK = floor(step/2)
   wide, one lit column per wide glyph. Step > ink, so background is guaranteed between *any*
   two columns. This is the one that went green on every "is there a gap" criterion: it does
   have gaps, it just has them inside every word. It must therefore read as **uniform** — the
   same run width and the same seam width whatever the text says, and the same texture on a
   long line and a short one. That is the criterion the shipped canvas is held to. */
const W = 90, PAD = 4, COLS = 41, PANEL_H = 520;
const step = W / (2 * PAD + COLS);
const wide = (cp) => cp >= 0x2e80 && cp <= 0x9fff;

/** Round one's mask: a wide glyph lights both of its columns. */
function slabOf(line) {
  const mask = new Uint8Array(COLS);
  let col = 0;
  for (const ch of line) {
    const w = wide(ch.codePointAt(0)) ? 2 : 1;
    if (ch !== " " && col < COLS) mask[col] = 1;
    if (w === 2 && col + 1 < COLS) mask[col + 1] = 1;
    col += w;
    if (col >= COLS) break;
  }
  return mask;
}

/** Round two's mask: a wide glyph advances two columns but lights one. */
function combOf(line) {
  const mask = new Uint8Array(COLS);
  let col = 0;
  for (const ch of line) {
    const w = wide(ch.codePointAt(0)) ? 2 : 1;
    if (ch !== " " && col < COLS) mask[col] = 1;
    col += w;
    if (col >= COLS) break;
  }
  return mask;
}

/** Paint one control canvas with the given masks, stroke width, row rhythm and lattice step. */
function paintControl(cv, masks, markCssPx, lineH, stepCssPx) {
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(PANEL_H * dpr);
  const cx = cv.getContext("2d");
  cx.fillStyle = "#1b1e23";
  cx.fillRect(0, 0, cv.width, cv.height);
  const rowH = Math.max(1, Math.round(lineH * dpr * 0.9));
  const mark = Math.max(1, Math.round(markCssPx * dpr));
  cx.fillStyle = "#8b919b";
  masks.forEach((mask, i) => {
    const y = Math.round(i * lineH * dpr * 0.9);
    for (let c = 0; c < COLS; c++) {
      if (!mask[c]) continue;
      cx.fillRect(Math.round((PAD + c * stepCssPx) * dpr), y, mark, rowH);
    }
  });
  return dpr;
}

/* Two **different** rejected readings of round three, laid out with the shipped horizontal
   lattice and the same Chinese lines, so the column scan below is the only thing that can tell
   them from a correct picture. Round three went wrong twice in the *same* dimension: the ink
   first filled the whole line band (「缩略图怎么越来越高了」 — stacked bars read as vertical
   stripes), then an absolute 3 CSS-px stripe in a 22 CSS-px pitch (「间隔比例完全不对」 — 0.14 of
   the pitch where the editor itself paints 13 of 21, i.e. 0.62). Both keep the horizontal
   texture exactly right, so both pass every x criterion; the vertical ratio is what separates
   them. Ink is one flat non-background grey: the scan classifies pixels against the modal colour
   and measures runs, so the shade only has to be *not* the background — the ratio is the same
   whatever the alpha blending produced. */
const GLYPH_RGB = [53, 56, 62];
/** One Chinese line's lit columns on the **shipped** lattice: 82 one-CSS-px columns, a wide
    glyph advances two and lights both. Not the 41-column lattice the round-one/round-two
    controls use — those are horizontal lattices; here only y may differ from the shipped one. */
function shippedMask(line) {
  const mask = new Uint8Array(82);
  let col = 0;
  for (const ch of line) {
    const w = wide(ch.codePointAt(0)) ? 2 : 1;
    for (let k = 0; k < w && col + k < 82; k++) if (ch !== " ") mask[col + k] = 1;
    col += w;
    if (col >= 82) break;
  }
  return mask;
}
/** Paint the same lines at one stripe height per line: null fills the whole band. */
function paintVertical(cv, stripeCss, lineCss, dpr) {
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(PANEL_H * dpr);
  const cx = cv.getContext("2d");
  cx.fillStyle = "#1b1e23";
  cx.fillRect(0, 0, cv.width, cv.height);
  const cell = Math.max(1, Math.round(1 * dpr));
  cx.fillStyle = "rgb(" + GLYPH_RGB[0] + ", " + GLYPH_RGB[1] + ", " + GLYPH_RGB[2] + ")";
  CJK.forEach((line, i) => {
    const bandTop = Math.round(i * lineCss * dpr);
    const bandH = Math.round(lineCss * dpr);
    const sh = stripeCss === null ? bandH : Math.min(bandH, Math.max(1, Math.round(stripeCss * dpr)));
    const sy = bandTop + Math.floor((bandH - sh) / 2);
    const mask = shippedMask(line);
    for (let c = 0; c < 82; c++) {
      if (!mask[c]) continue;
      cx.fillRect(Math.round((PAD + c) * dpr), sy, cell, sh);
    }
  });
}

/* What the **real document** does vertically, measured rather than assumed. The user's complaint
   compared two pictures — the thumbnail against the editor — so the probe's vertical criterion
   must compare them too, not the thumbnail against a number in a module. The editor's own ink:
   line-box figure is read off the scroller's **computed** style and its resolved line box (which
   is what the reader actually sees, not the CSS shorthand — CodeMirror's own leading wins over
   the page's line-height), for both scripts the fixture uses, by the same actualBoundingBox
   metrics the paint pass could never fake: a glyph's ink extent against the line box it lives in.
   Exposed as a function rather than a constant because the font may not be resolved at boot, and
   because the probe calls it once per scaling. */
window.__editorInkRatios = () => {
  const scroller = document.querySelector("#editor-cjk .cm-scroller") || document.querySelector(".cm-scroller");
  if (!scroller) return { err: "no editor scroller to measure" };
  const cs = getComputedStyle(scroller);
  const lh = parseFloat(cs.lineHeight);
  if (!(lh > 0)) return { err: "line-height did not resolve" };
  const cx = document.createElement("canvas").getContext("2d");
  cx.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
  const ratioOf = (s) => {
    const m = cx.measureText(s);
    const ink = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    return Number((ink / lh).toFixed(4));
  };
  return {
    err: null,
    font: cs.font,
    lineHeightPx: lh,
    latin: ratioOf("The quick brown fox jumped over."),
    cjk: ratioOf("这是一段中等长度的中文文字"),
    caps: ratioOf("ABCDEFGH"),
  };
};

/* Latin control lines for the comb: two very different lengths, because "uniform whatever the
   text says" can only be shown by giving it two different texts. Same 41-column lattice. */
const LATIN_CONTROL = [
  "Supercalifragilistic",
  "ax",
];

const drawControls = () => {
  // Round one: the step came from 90 / (2·4 + 41), i.e. the columns were fitted to the
  // *device* width of a 1× column, and the stroke was a fixed 2 px — wider than the step.
  paintControl(document.getElementById("mm-legacy"), CJK.map(slabOf), 2, 22, step);
  // Round two, both figures as it actually shipped: a 2 **CSS**-px step (41 columns tiling the
  // 82 CSS px between the paddings) and a 1 CSS-px stroke, half of it. Pinning either figure in
  // device pixels makes the control a different lattice, and then the density and width ratios
  // below compare unlike things. In particular the step is **not** the narrow one above: at
  // 1.8367 the rounding of successive Latin columns collides into 2-px blobs, which is a defect
  // of the *slab* lattice and would make this control's texture depend on the fixture for the
  // wrong reason.
  paintControl(document.getElementById("mm-comb"), CJK.map(combOf), 1, 22, 2);
  paintControl(document.getElementById("mm-comb-latin"), LATIN_CONTROL.map(combOf), 1, 22, 2);
  /* Round three, both readings, at the same 22 CSS-px pitch the editors' own font uses
     (font: 14px/22px Consolas above) so the bands are the editor's line boxes. */
  const d = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
  paintVertical(document.getElementById("mm-v-slab"), null, 22, d);
  paintVertical(document.getElementById("mm-v-thin"), 3, 22, d);
};
drawControls();

/* The component reads window.devicePixelRatio inside its paint pass, and a device-metrics
   override does not resize the scroller, so the ResizeObserver that normally follows a
   scaling change never fires. Nudging an editor's width makes its scroller report a new
   size, which is the app's own path to "re-measure and repaint" — no private hook. **Every**
   editor is nudged, because a column whose scroller never resized keeps its old backing store
   and would then contribute a 1× reading to a 2× pass. The width is read rather than
   hard-coded so the nudge can never push a line into soft wrap. */
let nudge = 0;
window.__forceRepaint = () => {
  nudge += 1;
  for (const el of [editorEl, editorCjkEl, editorLatinEl]) {
    const base = el.dataset.base || (el.dataset.base = String(el.offsetWidth));
    el.style.width = (Number(base) - (nudge % 2) * 2) + "px";
  }
  drawControls();
  return window.devicePixelRatio;
};
window.__probeReady = true;
</script>
</body>
</html>
`;
