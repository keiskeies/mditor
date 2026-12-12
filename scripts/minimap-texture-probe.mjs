#!/usr/bin/env node
/*
 * 裁决 60 / 「这个右侧缩略图太缩略了吧」 —— minimap 纹理的**真实像素取证**。
 *
 * 用户给的对比图（Sublime 的缩略图 vs mditor 的实心色块）说明一件事：jsdom 与纯层单测
 * 能证明「占用图有空列」，但证明不了屏幕上真有底色缝隙。缝隙是**绘制**属性：旧实现格距
 * 1.8367 CSS-px 而笔宽 2px，第二笔在第一笔结束前就开始，于是一段文字必然连成实心条——
 * 占用图里再多的空列也会被涂掉。这一条只能读真实 Chromium 的真实像素。
 *
 * 量法（被量页面见 `scripts/p11-minimap-fragment.mjs`：**真实** `Minimap` 组件挂在真
 * CodeMirror 上，墨由真实 `paintMinimapInk` 画）：
 *
 *   1. 逐行扫描 90px 列内每一行，取两个行：**最稀疏的有墨行**（背景像素最多的那一行——旧实现
 *      正是把这种含空列的行涂成实心条）与**墨段最粗的那一行**。
 *   2. 沿这两类行扫水平线，读出「墨段长度」「背景间隙数量」以及全画布最大墨段跨度占比。
 *   3. **正判据**：最稀疏行墨段数 ≥ 8（每字一段）且至少 1 个**内部**背景间隙（两端留白不计）；
 *      全画布最粗墨段 ≤ dpr+1 设备像素（一笔恒为 1 CSS 像素，加列位取整的 1px 余量）。
 *      判「最粗行」而非「最幸运行」，否则「CJK 一字点亮两格」这种融合只有 Latin 行的稀疏度
 *      被量到、真正融合的中文行反而漏网。
 *   4. **负控**：同页并置一个复刻旧晶格的 canvas（1.8367 CSS-px 格距、2px 笔宽、CJK 点亮
 *      两列）。它必须读成**零间隙的实心**——这既证明判据能咬人，也证明旧读数的成因是晶格
 *      而不是字体。
 *   5. deviceScaleFactor 1 与 2 各测一遍（每次都用哨兵色证明组件真的重绘过）：backing store
 *      必须更宽（真分辨率），而墨段数与「文字填满列的比例」必须基本不变（图形几何不随显示器
 *      变化），且笔宽随之翻倍（2× 换来更锐的笔画而非更多列）。
 *
 * Exit codes（vitest 门禁据此判定）：
 *   0 探针运行并产出读数（真 VERDICT，无论通过与否）；
 *   2 本机无装置（无 Chromium / 服务不起 / Node 无 WebSocket）——诚实跳过；
 *   1 探针运行了但拿不到可量状态（故障，不是跳过）。
 */
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { openSession, reportCapability, evaluate } from "./browser-harness.mjs";
import { P11_INK_PROBE_HTML } from "./p11-minimap-fragment.mjs";

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const TIMEOUT_MS = Number(arg("--timeout", "60000"));
const URL_OVERRIDE = arg("--url", null);

const log = (...a) => console.error("[minimap-texture-probe]", ...a);

/**
 * Load the frozen §5.1 lattice through Vite SSR, purely to report the shipped constants
 * next to the reading.
 *
 * The negative control is deliberately not built from a module export: shipping a second
 * entry that produces the old lattice would put a fake surface in `src`. The control is
 * written out inside the probe page from the expressions the fix replaced, and this block
 * only proves the probe and the shipped module agree about the numbers they claim.
 */
async function loadShipped() {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
    appType: "custom",
  });
  try {
    const geom = await server.ssrLoadModule("/src/editor/minimapGeometry.ts");
    return {
      kill: () => server.close(),
      geom: {
        width: geom.MINIMAP_WIDTH_PX,
        padX: geom.MINIMAP_PAD_X,
        cellCssPx: geom.MINIMAP_CELL_CSS_PX,
        markCssPx: geom.MINIMAP_MARK_CSS_PX,
        maxDpr: geom.MINIMAP_MAX_DPR,
        cols: geom.MINIMAP_COLS,
        // The vertical promise, read from the same module the paint pass uses. The ratio gate
        // compares the *pixels* against this rather than against a second copy of 0.6 — a number
        // restated in a probe is a number that can drift away from what ships.
        bandFraction: geom.MINIMAP_INK_BAND_FRACTION,
        stripeMinCssPx: geom.MINIMAP_INK_STRIPE_MIN_CSS_PX,
      },
    };
  } catch (e) {
    await server.close();
    throw e;
  }
}

/**
 * Serve the probe page from a vite server we own.
 *
 * The page has to be answered *by* vite — that is the only same-origin way to run it
 * through `transformIndexHtml`, so its bare imports (`react`, `@codemirror/view`) and its
 * `/src/...` imports resolve exactly as the app's own `index.html` does.
 *
 * `enforce: "pre"` is not decoration. `middlewares.use()` appends, and vite's history/SPA
 * rewrite runs before appended handlers, so an ordinary middleware asking for
 * `/p11-minimap-ink.html` never sees it — the router answers with the app shell instead and
 * the probe silently measures `index.html`. Registering the handler as a pre-plugin puts it
 * in front of the rewrite, which is the difference between a reading and a false one.
 *
 * Handing that URL to `openSession()` is the documented opt-in: the harness then measures
 * *this* server rather than borrowing a human's dev server on port 1420.
 */
async function openProbeSession({ timeoutMs, url }) {
  if (url) return { session: await openSession({ timeoutMs, url }), vite: null };
  const probePage = {
    name: "p11-minimap-ink-page",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url || "").split("?")[0];
        if (path !== "/p11-minimap-ink.html") {
          next();
          return;
        }
        try {
          const html = await server.transformIndexHtml(path, P11_INK_PROBE_HTML);
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(html);
        } catch (e) {
          res.statusCode = 500;
          res.end(String(e && e.message ? e.message : e));
        }
      });
    },
  };
  const vite = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "silent",
    plugins: [probePage],
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  await vite.listen();
  const base = vite.resolvedUrls?.local?.[0];
  if (!base) {
    await vite.close();
    throw new Error("vite did not report a local URL");
  }
  const session = await openSession({ timeoutMs, url: base + "p11-minimap-ink.html" });
  return { session, vite };
}

/**
 * Device-pixel scaling for a live session, plus proof that the ink was actually repainted
 * at the new scaling.
 *
 * The harness's `setViewport()` hard-codes `deviceScaleFactor: 1`, so the override happens
 * here. Then two things. The page drives the app's *own* re-measure-and-repaint path (the
 * component reads `devicePixelRatio` inside its paint pass, and a device-metrics override
 * never resizes the scroller, so no ResizeObserver would fire on its own). And **every** app
 * canvas is smeared with a sentinel colour first: each paint pass begins by filling the
 * whole backing store with the editor background, so the sentinel vanishing is direct
 * evidence that a paint pass ran *after* the override. Every canvas and not just the mixed
 * one — each column is a separate component instance carrying its own criteria, and a reading
 * taken from a stale backing store would be a false PASS. Requiring the canvas width to change
 * would not do — at 1× nothing changes size, and a silent no-op repaint is precisely the
 * failure worth catching.
 */
async function scaleAndSettle(session, dsf) {
  await session.cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1280, height: 900, deviceScaleFactor: dsf, mobile: false },
    session.sessionId,
  );
  const boot = await evaluate(session, () => {
    if (!window.__forceRepaint) return { err: "probe page never booted" };
    const c = document.querySelector("#mm-host canvas");
    return { err: null, dpr: window.devicePixelRatio, canvasW: c ? c.width : -1 };
  });
  if (boot.err) throw new Error(boot.err);

  const primed = await evaluate(session, () => {
    const cs = ["#mm-host", "#mm-cjk-host", "#mm-latin-host"].map((h) => document.querySelector(h + " canvas"));
    if (cs.some((c) => !c)) return { err: "the app rendered no minimap canvas" };
    for (const c of cs) {
      const cx = c.getContext("2d", { willReadFrequently: true });
      cx.fillStyle = "rgb(1, 2, 3)";
      cx.fillRect(0, 0, c.width, c.height);
    }
    window.__forceRepaint();
    return { err: null };
  });
  if (primed.err) throw new Error(primed.err);

  let repainted = false;
  let canvasW = boot.canvasW;
  for (let i = 0; i < 60 && !repainted; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const probe = await evaluate(session, () => {
      const cs = ["#mm-host", "#mm-cjk-host", "#mm-latin-host"].map((h) => document.querySelector(h + " canvas"));
      if (cs.some((c) => !c)) return { gone: false, w: -1 };
      let gone = true;
      for (const c of cs) {
        const cx = c.getContext("2d", { willReadFrequently: true });
        const d = cx.getImageData(0, 0, Math.min(8, c.width), Math.min(8, c.height)).data;
        let cleared = false;
        for (let k = 0; k < d.length; k += 4) {
          if (d[k] !== 1 || d[k + 1] !== 2 || d[k + 2] !== 3) { cleared = true; break; }
        }
        if (!cleared) gone = false;
      }
      return { gone, w: cs[0].width };
    });
    canvasW = probe.w;
    repainted = probe.gone;
    if (!repainted) await evaluate(session, () => window.__forceRepaint());
  }
  return { reportedDpr: boot.dpr, canvasW, repainted };
}

/**
 * Runs *inside the page*: reads the app's three minimap canvases and the negative-control
 * canvases and returns each one's ink-run shape.
 */
async function measureInPage() {
  const canvas = document.querySelector("#mm-host canvas");
  const cjkCanvas = document.querySelector("#mm-cjk-host canvas");
  const latinCanvas = document.querySelector("#mm-latin-host canvas");
  const control = document.getElementById("mm-legacy");
  const comb = document.getElementById("mm-comb");
  const combLatin = document.getElementById("mm-comb-latin");
  const vSlab = document.getElementById("mm-v-slab");
  const vThin = document.getElementById("mm-v-thin");
  if (!canvas || !cjkCanvas || !latinCanvas || !control || !comb || !combLatin || !vSlab || !vThin) {
    return { error: "probe page has no canvases" };
  }

  /** ink/background classification for one canvas's device pixels */
  const scan = (cv) => {
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { error: "no 2d context" };
    const w = cv.width;
    const h = cv.height;
    if (w <= 0 || h <= 0) return { error: "canvas has no backing store" };
    const img = ctx.getImageData(0, 0, w, h).data;
    // background = the modal colour (the paint pass fills the whole store with it first)
    const tally = new Map();
    for (let i = 0; i < img.length; i += 4) {
      const k = (img[i] << 16) | (img[i + 1] << 8) | img[i + 2];
      tally.set(k, (tally.get(k) || 0) + 1);
    }
    let bg = -1;
    let best = -1;
    for (const [k, n] of tally) if (n > best) { best = n; bg = k; }
    const isBg = (x, y) => {
      const i = (y * w + x) * 4;
      return ((img[i] << 16) | (img[i + 1] << 8) | img[i + 2]) === bg;
    };
    const inkPerRow = [];
    for (let y = 0; y < h; y++) {
      let n = 0;
      for (let x = 0; x < w; x++) if (!isBg(x, y)) n++;
      inkPerRow.push(n);
    }
    /**
     * Contiguous ink / background runs on one scanline, with the run order kept and the
     * padding trimmed from both ends. What is left in `gap` is strictly *interior*
     * daylight — a background stretch between two strokes — which is the only thing that
     * can mean "these two glyphs did not fuse". Counting the padding as a gap would make
     * every canvas look airy, including the solid one.
     */
    const runsIn = (y) => {
      const runs = [];
      let cur = 0;
      let prev = null;
      for (let x = 0; x < w; x++) {
        const b = isBg(x, y);
        if (prev === null) prev = b;
        if (b === prev) cur += 1;
        else {
          runs.push({ bg: prev, len: cur });
          prev = b;
          cur = 1;
        }
      }
      if (cur) runs.push({ bg: prev, len: cur });
      if (runs.length && runs[0].bg) runs.shift();
      if (runs.length && runs[runs.length - 1].bg) runs.pop();
      return {
        ink: runs.filter((r) => !r.bg).map((r) => r.len),
        gap: runs.filter((r) => r.bg).map((r) => r.len),
      };
    };
    // Questions, and the rows that answer them. The *sparsest* inked row is the one the
    // round-one lattice turned into a bar — the row with the most columns left empty, so if
    // even it has no daylight nothing does. `worstRun` is the widest ink blob anywhere: a
    // picture in which nothing is ever wider than one column has no words in it, whatever its
    // gaps look like.
    //
    // Seams are aggregated over the rows that *can* have one. A Chinese line has no spaces, so
    // requiring interior daylight on **every** row would fail a correct picture of Chinese —
    // which is exactly what the previous revision's gate did. A row with two or more blobs has
    // at least one interior boundary by construction, so `narrowestGap` asks the honest
    // question: where a space exists, is it open?
    let row = -1;
    let fewest = Infinity;
    let worstRun = 0;
    let minBlob = Infinity;
    let narrowestGap = Infinity;
    let spacedRows = 0;
    let spanFrac = 0;
    let inkTotal = 0;
    let inkedRows = 0;
    // the bottom edge of the ink, for the vertical-extent check: under the round-four cap a
    // short document lives in the top sliver of the column, while a stretched picture reaches
    // the panel's last row. The two are the same vRatio, so only an extent can tell them apart.
    let lastInkY = -1;
    // Every ink blob on the canvas, keyed by its width. A lattice whose step is twice its ink
    // gives exactly one entry here (every blob is one column) no matter what the text says —
    // which is precisely the defect the previous revision shipped and every "is there a gap"
    // criterion missed.
    const runWidths = new Map();
    for (let y = 0; y < h; y++) {
      if (inkPerRow[y] <= 0) continue;
      inkedRows += 1;
      inkTotal += inkPerRow[y];
      lastInkY = y;
      if (inkPerRow[y] < fewest) { fewest = inkPerRow[y]; row = y; }
      const r = runsIn(y);
      if (r.ink.length) {
        worstRun = Math.max(worstRun, Math.max(...r.ink));
        // canvas-wide narrowest blob, not the sparse row's: "2× buys sharper ink" must be asked
        // of the thinnest thing the lattice paints, wherever it happens
        minBlob = Math.min(minBlob, Math.min(...r.ink));
      }
      for (const n of r.ink) runWidths.set(n, (runWidths.get(n) || 0) + 1);
      // Only rows that *can* have a seam contribute. The previous revision wrote 0 here for
      // every space-free row, which pinned `narrowestGap` to 0 on any canvas containing a
      // Chinese line — a correct picture of Chinese then looked seamless to the gate.
      if (r.ink.length >= 2) {
        spacedRows += 1;
        narrowestGap = Math.min(narrowestGap, Math.min(...r.gap));
      }
      // How much of the column the text actually fills, over every inked row. This is the
      // scaling-invariance witness: a lattice pinned in *device* pixels keeps a 2-device-px
      // step at every scaling, so the same line fills half the column at 200 % and the number
      // here halves. A CSS-px lattice keeps it constant and buys only crisper strokes.
      let first = -1;
      let last = -1;
      for (let x = 0; x < w; x++) {
        if (isBg(x, y)) continue;
        if (first < 0) first = x;
        last = x;
      }
      if (first >= 0) spanFrac = Math.max(spanFrac, (last - first + 1) / w);
    }
    if (row < 0) return { error: "no ink at all" };
    /*
     * The **vertical** profile — ruling 60's third round, and the one dimension every criterion
     * above is blind to. All three rejected lattices differ from a correct picture along x; this
     * round differed only along y, so both of its readings (`缩略图怎么越来越高了` for a band
     * filled edge to edge, `间隔比例完全不对` for an absolute 3 CSS-px stripe) pass every
     * horizontal criterion unchanged: same blob vocabulary, same word widths, same seams.
     *
     * The measure is the picture's own rhythm: contiguous stretches of inked rows against the
     * background rows that separate them. `vRatio` = ink / (ink + gap) is what a reader compares
     * — ink against pitch, never ink alone — and it is dimensionless, so it survives every
     * scaling and every `scale = panelH / contentH` without a unit conversion. Height is not a
     * perceptual quantity; the shipped promise is that this ratio equals the document's own
     * ink:line-box figure (0.6), which is why 1.0 and 0.14 are both defects at *any* pitch.
     *
     * Medians, because two legitimate interruptions are not defects: the blank line between the
     * two blocks opens a double-width gap, and the padding trims off the ends. Both are single
     * outliers among ~16 interior boundaries.
     */
    const vRuns = [];
    {
      let cur = 0;
      let prev = null;
      for (let y = 0; y < h; y++) {
        const b = inkPerRow[y] <= 0;
        if (prev === null) prev = b;
        if (b === prev) cur += 1;
        else {
          vRuns.push({ bg: prev, len: cur });
          prev = b;
          cur = 1;
        }
      }
      if (cur) vRuns.push({ bg: prev, len: cur });
      if (vRuns.length && vRuns[0].bg) vRuns.shift();
      if (vRuns.length && vRuns[vRuns.length - 1].bg) vRuns.pop();
    }
    const vInkHeights = vRuns.filter((r) => !r.bg).map((r) => r.len);
    const vGapHeights = vRuns.filter((r) => r.bg).map((r) => r.len);
    const median = (a) => {
      if (!a.length) return 0;
      const s = a.slice().sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const vInkMed = median(vInkHeights);
    const vGapMed = median(vGapHeights);
    const shape = runsIn(row);
    return {
      canvasW: w,
      canvasH: h,
      // How far down the column the ink reaches, as a fraction of the canvas height. The
      // round-four cap keeps a short document's ink in the top sliver (≈ contentH×scale / h);
      // a stretched picture sends it all the way to the bottom. Fragments of a line at the pad
      // boundary count their own row, so the measure is (lastInkY+1)/h — never negative, and 1
      // exactly when the ink touches the last row.
      inkExtentFrac: lastInkY >= 0 ? Number(((lastInkY + 1) / h).toFixed(4)) : 0,
      vInkMed,
      vGapMed,
      vBands: vInkHeights.length,
      vGapCount: vGapHeights.length,
      vRatio: vInkMed + vGapMed > 0 ? Number((vInkMed / (vInkMed + vGapMed)).toFixed(4)) : 0,
      sparseRow: row,
      sparseRowInkPx: fewest,
      worstRun,
      minBlob: Number.isFinite(minBlob) ? minBlob : 0,
      narrowestGap: Number.isFinite(narrowestGap) ? narrowestGap : 0,
      spacedRows,
      spanFrac,
      inkRuns: shape.ink,
      gaps: shape.gap,
      maxRun: shape.ink.length ? Math.max(...shape.ink) : 0,
      minRun: shape.ink.length ? Math.min(...shape.ink) : 0,
      inkedRows,
      // ink pixels per inked row, as a fraction of the canvas width: how dense the picture is
      coverageFrac: Number((inkTotal / (inkedRows * w)).toFixed(4)),
      // blob widths → count, sorted. `size` is the texture's vocabulary; 1 means a fixed period
      runWidths: Array.from(runWidths.entries()).sort((a, b) => a[0] - b[0]),
      // The middle blob width in **CSS** px. This is the scaling-invariance witness for the
      // texture itself: exact histogram equality across scalings is too strict (a 1-occurrence
      // outlier appears when a rounded edge shifts by one device pixel), but the median blob
      // must not move — it is the same word measured twice.
      medianBlobDev: (() => {
        const flat = [];
        for (const [width, n] of runWidths) for (let i = 0; i < n; i++) flat.push(width);
        flat.sort((a, b) => a - b);
        return flat[Math.floor(flat.length / 2)];
      })(),
      distinctColours: tally.size,
    };
  };

  return {
    app: scan(canvas),
    // A canvas whose every inked row is a Chinese line. Ruling 60 (round two) says Chinese
    // reads as a **dense block**, because a Chinese line carries no inter-word daylight; this
    // canvas is where that claim is checked, and where it is compared against the round-two
    // control painted from the *same* lines.
    cjk: scan(cjkCanvas),
    // …and one whose every row is a Latin line. This is where the *word* claims are checked:
    // blob widths come from word lengths, and every row that has more than one blob has a real
    // space in it, so `minSeamSpaced` is a demand this canvas can meet and a fused lattice
    // cannot. Mixing the two scripts in one canvas makes both questions unanswerable.
    latin: scan(latinCanvas),
    control: scan(control),
    comb: scan(comb),
    combLatin: scan(combLatin),
    // Round three's two readings, same horizontal lattice and same lines as `cjk`: only y differs.
    vSlab: scan(vSlab),
    vThin: scan(vThin),
    dprNow: window.devicePixelRatio,
  };
}

/** The blob-width histogram as a plain object, for the JSON evidence. */
function hist(runWidths) {
  const o = {};
  for (const [w, n] of runWidths) o[w] = n;
  return o;
}

/** What the scan returned, reshaped for reporting. */
function shapeOf(kind, dpr, reading) {
  if (!reading || reading.error) return { kind, dpr, ok: false, why: (reading && reading.error) || "no reading" };
  const gaps = (reading.gaps || []).filter((g) => g > 0).length;
  return {
    kind,
    dpr,
    strokeCount: (reading.inkRuns || []).length,
    gapCount: gaps,
    maxRun: reading.maxRun,
    minRun: reading.minRun,
    minBlob: reading.minBlob,
    worstRun: reading.worstRun,
    narrowestGap: reading.narrowestGap,
    spacedRows: reading.spacedRows,
    canvasW: reading.canvasW,
    canvasH: reading.canvasH,
    inkExtentFrac: reading.inkExtentFrac,
    sparseRow: reading.sparseRow,
    sparseRowInkPx: reading.sparseRowInkPx,
    spanFrac: Number(reading.spanFrac.toFixed(4)),
    coverageFrac: reading.coverageFrac,
    vInkMed: reading.vInkMed,
    vGapMed: reading.vGapMed,
    vBands: reading.vBands,
    vGapCount: reading.vGapCount,
    vRatio: reading.vRatio,
    runWidthHist: hist(reading.runWidths),
    runWidthKinds: reading.runWidths.length,
    medianBlobDev: reading.medianBlobDev,
    inkedRows: reading.inkedRows,
    distinctColours: reading.distinctColours,
    inkRuns: reading.inkRuns,
    gaps: reading.gaps,
  };
}

/**
 * The verdict for one canvas at one scaling, against the two rejected lattices.
 *
 * Ruling 60 was revised once already, and the reason matters for what is measured here. The
 * previous gate asserted `worstRun ≤ dpr+1` ("every stroke is a hairline") and
 * `narrowestGap ≥ x` ("there is daylight"). Both were true of the picket fence — the fence is
 * *nothing but* hairlines and daylight. **A criterion the defect satisfies cannot be a gate.**
 *
 * What survives is that the ink must track the text, which has three readings:
 *
 *  1. **Blob vocabulary** (`runWidthKinds`): how many different widths the blobs come in. Words
 *     are 1..12 characters, so a picture of words has many; a lattice whose step is twice its
 *     ink has exactly **one** whatever the text says, and so does a slab.
 *  2. **A word spans several columns** (`worstRun ≥ 3×dpr`): if nothing is ever wider than one
 *     column, the picture has letters in it but no words.
 *  3. **The space survives** (`narrowestGap ≥ 1` device px, over rows that *have* a space):
 *     merging the letters of a word must not also merge across a space.
 *
 * Thresholds are **relative to the round-two control wherever they can be**, because the
 * absolute figure depends on the fixture: a 12-character Chinese line advances 24 of 82
 * columns, so an absolute "coverage ≥ 0.7" would demand ink that the text does not contain. The
 * control is painted from the *same* lines, so a ratio between the two is a claim about the
 * lattice rather than about the fixture.
 *
 * On the Chinese-only canvas criterion 3 is *deliberately not* applied: a Chinese line carries
 * no spaces, so one blob per row and zero interior daylight is the correct picture (「中文读成
 * 密块」). Asking it for gaps is precisely how the previous gate read a correct picture as a
 * failure.
 */
function judge(kind, reading, dpr, opts) {
  const s = shapeOf(kind, dpr, reading);
  if (s.ok === false) return s;
  const {
    minBlobKinds = 0,
    minWorstRunPx = 0,
    minBlobPx = 0,
    needSeam = false,
    maxCoverage = 1,
    wantVRatio = -1,
    minVBands = 0,
    vratioTol = 0.08,
    maxInkExtent = 1,
  } = opts || {};
  const checks = {
    vocabulary: s.runWidthKinds >= minBlobKinds,
    words: s.worstRun >= minWorstRunPx,
    blobWidth: s.minBlob >= minBlobPx,
    seam: !needSeam || (s.spacedRows >= 1 && s.narrowestGap >= 1),
    notSaturated: s.coverageFrac <= maxCoverage,
    // Round four: a uniform-scale picture keeps a short document in the top sliver of the
    // column — `inkExtentFrac` ≈ contentH×scale/h ≈ 0.1 here — while the stretched picture this
    // round replaced reaches the bottom (1.0) at the *same* vRatio. A ratio check alone cannot
    // tell them apart; the extent can. Deliberately not applied to the round-three controls:
    // their whole point is "identical to the shipped picture except the stripe", so giving
    // them an extent check would make them fail on something other than `vRhythm` and void
    // `vControlsReject`.
    extent: s.inkExtentFrac <= maxInkExtent,
    // Ruling 60, rounds three and four: the ink's share of its own pitch must equal the frozen
    // band fraction. In the *uniform-scale* picture (round four) the band is small (~3 CSS px),
    // so the ratio is quantised to device pixels and wobbles with the dpr — 2/3 at 1×, 3/6 at 2×
    // — which is why the shipped columns are judged with a wider `vratioTol` than the 0.08 that
    // served the 21px-band era. The target is the frozen `bandFraction`, not the editor's live
    // ink:box: a uniform picture is a shrunken copy whose stripe is 0.6 of its own pitch, and
    // `fractionAgreesWithEditor` separately keeps that frozen figure honest against the editor.
    vRhythm: wantVRatio < 0 || Math.abs(s.vRatio - wantVRatio) <= vratioTol,
    // A picture of separate lines has separate bands. Stacked slabs merge into one.
    vBands: s.vBands >= minVBands,
  };
  s.ok = Object.values(checks).every(Boolean);
  s.checks = checks;
  return s;
}

async function main() {
  if (process.argv.includes("--check")) return reportCapability();

  let session = null;
  let vite = null;
  let shipped = null;
  try {
    shipped = await loadShipped();
    const opened = await openProbeSession({ timeoutMs: TIMEOUT_MS, url: URL_OVERRIDE });
    session = opened.session;
    vite = opened.vite;
    const ready = await evaluate(session, () => !!window.__probeReady);
    if (!ready) {
      log("the probe page never reached __probeReady — the app module graph failed to boot");
      return 1;
    }
    const passes = [];
    for (const dsf of [1, 2]) {
      const settled = await scaleAndSettle(session, dsf);
      const r = await evaluate(session, measureInPage);
      if (!r || r.error || r.app.error || r.cjk.error || r.latin.error || r.control.error || r.comb.error || r.combLatin.error || r.vSlab.error || r.vThin.error) {
        log("canvas unreadable at dsf", dsf, JSON.stringify(r));
        return 1;
      }
      /* The vertical target is **the frozen band fraction** (round four): a uniform-scale
         picture's stripe is 0.6 of its own ~3 CSS px band by construction, so its dimensionless
         ink:pitch ratio equals the frozen figure — the editor's live ink:box is *no longer* the
         target, only the cross-check. If the font or line height changes until the frozen
         fraction no longer matches reality, `fractionAgreesWithEditor` below fails rather than
         the probe certifying a stale number. */
      const editor = await evaluate(session, () => (window.__editorInkRatios ? window.__editorInkRatios() : { err: "page has no ink probe" }));
      if (!editor || editor.err) {
        log("editor ink ratio unreadable at dsf", dsf, editor && editor.err);
        return 1;
      }
      const editorLow = Math.min(editor.latin, editor.cjk);
      // Round four: the vertical target is the frozen band fraction, not the editor's live
      // ink:box. A uniform-scale picture's stripe is 0.6 of its own (small) band by
      // construction, so its dimensionless ink:pitch ratio is exactly the frozen figure; the
      // wobble between 0.5 and 0.667 across dpr is pure device-pixel quantisation of a ~3 CSS
      // px band, hence the wider tolerance. `fractionAgreesWithEditor` keeps the frozen 0.6
      // honest against the live editor independently.
      const bandFrac = shipped.geom.bandFraction;
      passes.push({
        deviceScaleFactor: dsf,
        reportedDpr: settled.reportedDpr,
        repaintedAfterOverride: settled.repainted,
        editorInk: { lineHeightPx: editor.lineHeightPx, latin: editor.latin, cjk: editor.cjk, caps: editor.caps, target: editorLow },
        /* The real document (CJK then Latin, the reported README shape): a picture of it must
           have a blob vocabulary, a word wide enough to see, and an open space wherever the
           text has one. The saturation ceiling is deliberately loose — a dense document is
           allowed to be dense; the two controls are what prove the scanner can see a bad look. */
        app: judge("shipped-minimap", r.app, dsf, {
          minBlobKinds: 4,
          minWorstRunPx: 3 * dsf,
          needSeam: true,
          wantVRatio: bandFrac,
          vratioTol: 0.12,
          minVBands: 5,
          // the fixture is a short document, so uniform scale must keep its ink in the top
          // sliver of the column (~0.06); the stretched picture this round replaced fills it
          maxInkExtent: 0.4,
        }),
        /* Latin only: where the word claims are made precisely, because every multi-blob row here
           contains a real space and the blob widths *are* word lengths. One blob per letter also
           makes this the canvas where "2× buys sharper ink" is honest. */
        latin: judge("shipped-minimap-latin-only", r.latin, dsf, {
          minBlobKinds: 4,
          minWorstRunPx: 3 * dsf,
          needSeam: true,
          wantVRatio: bandFrac,
          vratioTol: 0.12,
          maxInkExtent: 0.4,
        }),
        /* Chinese only: a dense block (ruling 60, round two). The one criterion a mixed canvas
           cannot witness — that a wide glyph lights **both** of its columns — is checked against
           `comb`, painted from the *same* lines with the lights-one lattice: filling the advance
           doubles the ink of a wide glyph, so that ratio is a claim about the lattice rather than
           about the fixture. No seam criterion: a Chinese line has no spaces to leave open. */
        cjk: judge("shipped-minimap-cjk-only", r.cjk, dsf, {
          minBlobPx: 2 * dsf,
          maxCoverage: 0.99,
          wantVRatio: bandFrac,
          vratioTol: 0.12,
          maxInkExtent: 0.4,
        }),
        control: shapeOf("legacy-slab-control", dsf, r.control),
        comb: shapeOf("round-two-comb-control", dsf, r.comb),
        combLatin: shapeOf("round-two-comb-control-latin", dsf, r.combLatin),
        /* Round three's two readings, judged with the **same criteria and the same target** as the
           shipped Chinese column — same lines, same horizontal lattice, same frozen fraction. They
           then fail exactly one check, `vRhythm`, and pass every other one. That is the whole
           point: an x-only gate cannot see either of them (the comb's story all over again), so if
           one of them failed on a horizontal check too, the vertical reading would be doing no
           work of its own. The controls keep the *default strict* tolerance: their ratios sit on
           opposite sides of 0.6 (≈1.0 filled, ≈0.14 absolute), so 0.08 rejects both cleanly. */
        vSlab: judge("round-three-band-fill-control", r.vSlab, dsf, {
          minBlobPx: 2 * dsf,
          maxCoverage: 0.99,
          wantVRatio: bandFrac,
        }),
        vThin: judge("round-three-absolute-stripe-control", r.vThin, dsf, {
          minBlobPx: 2 * dsf,
          maxCoverage: 0.99,
          wantVRatio: bandFrac,
        }),
      });
    }

    const allAppOk = passes.every((p) => p.app.ok && p.latin.ok && p.cjk.ok);
    /* Round one's defect: a run of text with zero interior daylight. If this control reads as
       airy, the scanner cannot see fusing and no "the app has gaps" reading means anything. */
    const allControlsSolid = passes.every((p) => p.control.gapCount === 0 && p.control.worstRun > p.control.canvasW * 0.3);
    /* Round two's defect: ink that is one column wide no matter what the text says. It must read
       as **uniform** — exactly one blob width, and the *same* blob width on a 20-character Latin
       line and a 2-character one — while the shipped column, read on the same lines, has a
       vocabulary. That contrast is the whole discriminator: the fence has hairlines and daylight
       in abundance, so only "the ink comes in several widths" separates it from a picture of
       words. If this control were *not* uniform, the shipped side's vocabulary would prove
       nothing. Both controls are used: the Chinese one shares the shipped fixture so the density
       ratio is a lattice claim, and the Latin pair shows the texture follows the lattice, not the
       text — a claim one text cannot make. */
    const combUniform = passes.every(
      (p) =>
        p.comb.runWidthKinds === 1 &&
        p.comb.gapCount >= 1 &&
        p.comb.narrowestGap >= 1 &&
        p.combLatin.runWidthKinds === 1 &&
        p.comb.worstRun === p.combLatin.worstRun,
    );
    const combRicherThanFence = passes.every(
      (p) => p.latin.runWidthKinds > p.comb.runWidthKinds && p.cjk.runWidthKinds > p.comb.runWidthKinds,
    );
    // Filling the advance doubles the ink of a wide glyph against the lights-one lattice on the
    // same lines. 1.5× leaves room for the real component skipping blank lines and for the
    // control's rounding, neither of which the other one does.
    const denserThanFence = passes.every((p) => p.cjk.coverageFrac > p.comb.coverageFrac * 1.5);
    // …and denser *because the ink merged*, not because there is simply more of it: the widest
    // Chinese blob must be several times the comb's single-column stroke. Coverage alone cannot
    // tell those two pictures apart, and only the merged one is a dense block.
    const widerThanFence = passes.every((p) => p.cjk.worstRun > p.comb.worstRun * 4);
    /* Round three's two readings must be rejected by the **vertical** check alone. Both are judged
       with the same criteria and the same live-measured editor ratio as the Chinese column, so a
       control whose only false check is `vRhythm` proves two things at once: the ratio gate bites,
       and it bites on y while the horizontal instrument still reads the very same picture as good.
       If a control failed on some other check, the vertical reading would be riding on a
       horizontal defect that isn't there. */
    const onlyRhythmFailed = (s) =>
      !s.checks.vRhythm &&
      s.checks.vocabulary &&
      s.checks.words &&
      s.checks.blobWidth &&
      s.checks.seam &&
      s.checks.notSaturated &&
      s.checks.vBands;
    const vControlsReject = passes.every((p) => onlyRhythmFailed(p.vSlab) && onlyRhythmFailed(p.vThin));
    // …and the frozen fraction must still be what the shipped font actually paints. The target
    // above is measured, not copied, so without this the probe would happily certify a thumbnail
    // that matches an editor nobody uses any more.
    const fractionAgreesWithEditor = passes.every(
      (p) => Math.abs(p.editorInk.target - shipped.geom.bandFraction) <= 0.08,
    );
    // Which claim broke decides which branch reports it, and the order matters: an instrument
    // that cannot see the two rejected looks invalidates every other reading, so it is checked
    // first. Each remaining failure mode gets its own branch because each has its own fix.
    const anyFlat = passes.some((p) => !p.latin.checks.vocabulary || !p.latin.checks.words);
    const anySeamless = passes.some((p) => !p.app.checks.seam || !p.latin.checks.seam);
    const anyCjkThin = passes.some((p) => !p.cjk.checks.blobWidth);
    const anyCjkSaturated = passes.some((p) => !p.cjk.checks.notSaturated);
    const anyWrongRhythm = passes.some(
      (p) => !p.app.checks.vRhythm || !p.cjk.checks.vRhythm || !p.latin.checks.vRhythm || !p.app.checks.vBands,
    );

    // Ruling 60 makes two claims at once, and they pull in opposite directions, so both are
    // measured. The backing store must grow with the display (a HiDPI column buys real
    // resolution, not blur) while the *picture* stays the same size inside it. The second is
    // the one that caught a real defect: pinning the lattice at 2 device px doubled the
    // canvas and halved how far a paragraph reached — same ink, half the column.
    const resolutionGrows = passes[1].app.canvasW > passes[0].app.canvasW;
    const spanDrift = Math.abs(passes[1].app.spanFrac - passes[0].app.spanFrac);
    const geometryInvariant = spanDrift <= 0.06;
    // The texture must be invariant too: the typical blob measured at 1× and at 2× is the same
    // width in CSS pixels. Histogram *equality* is too strict — a one-occurrence outlier appears
    // whenever a rounded edge shifts by a device pixel — so the median carries the claim.
    const medianCss = (s, dsf) => s.medianBlobDev / dsf;
    const textureDrift = Math.abs(medianCss(passes[1].latin, 2) - medianCss(passes[0].latin, 1));
    const textureInvariant = textureDrift <= 0.5;
    // …and 2× must actually buy sharper ink: the narrowest blob grows. A stroke pinned at 1 device
    // pixel keeps the geometry and throws the resolution away — the mirror-image defect.
    const inkScalesWithDpr = passes[1].latin.minBlob > passes[0].latin.minBlob;
    const repainted = passes.every((p) => p.repaintedAfterOverride);

    const allOk =
      allAppOk && allControlsSolid && combUniform && combRicherThanFence && vControlsReject &&
      fractionAgreesWithEditor &&
      denserThanFence && widerThanFence &&
      resolutionGrows && geometryInvariant && textureInvariant && inkScalesWithDpr && repainted;

    const ratioReadings = (s) =>
      passes.map((p) => `${p.deviceScaleFactor}x:${p[s].vRatio}（墨 ${p[s].vInkMed}/缝 ${p[s].vGapMed}）`).join(" ");
    // The vertical target as measured, per scaling — quoted in the failures so a reader can see
    // what the pictures were compared against without rerunning anything.
    const editorReadings = passes
      .map((p) => `${p.deviceScaleFactor}x:拉丁 ${p.editorInk.latin}/中日韩 ${p.editorInk.cjk}（行框 ${p.editorInk.lineHeightPx}px）`)
      .join(" ");
    const verdict = allOk
      ? "PASS — 真实像素里一段词是一团墨（拉丁列墨段宽度有多种、最宽者跨多列），有空格处必留底色，中文列比同文负控更密，纵向墨带占自身行距的比例读成冻结墨高比例（统一比例图形下该比值即冻结值本身；~3 像素带量化到设备像素，容差放宽；冻结比例与编辑器实测墨:行框仍相符），复刻两代旧晶格的负控分别读成实心与固定周期，复刻第三代两读的负控除纵向比例项外全数合格（即横向量具看不见它们），且缩放只改分辨率不改图形几何"
      : !allControlsSolid
        ? "CONTROL NOT SOLID — 负控未读成零间隙实心，说明量具测不到融合，本组读数不可信"
        : !combUniform
          ? "CONTROL NOT UNIFORM — 梳齿负控未读成固定周期（中文 " +
            passes.map((p) => `${p.deviceScaleFactor}x:${p.comb.runWidthKinds} 种/最宽 ${p.comb.worstRun}px`).join(" ") +
            "；拉丁 " +
            passes.map((p) => `${p.deviceScaleFactor}x:${p.combLatin.runWidthKinds} 种/最宽 ${p.combLatin.worstRun}px`).join(" ") +
            "），说明量具测不到「疏密不随文字变化」，本组读数不可信"
          : !combRicherThanFence
            ? "CONTROL NOT REJECTED — 出货列的墨段宽度种类不比梳齿负控多（" +
              passes.map((p) => `${p.deviceScaleFactor}x:拉丁 ${p.latin.runWidthKinds}/中文 ${p.cjk.runWidthKinds} vs 负控 ${p.comb.runWidthKinds}`).join(" ") +
              "），说明量具分不清词与梳齿"
            : !vControlsReject
              ? "VERTICAL CONTROL NOT REJECTED — 第三代两读负控未被纵向判据单独否决（填满覆盖带 " +
                ratioReadings("vSlab") + "；绝对 3 CSS 像素 " +
                ratioReadings("vThin") + "；实测目标 " + editorReadings + "；各负控判据 " +
                passes.map((p) => `${p.deviceScaleFactor}x:带 ${JSON.stringify(p.vSlab.checks)}/薄 ${JSON.stringify(p.vThin.checks)}`).join(" ") +
                "），说明纵向量具看不见节奏，本组纵向读数不可信"
              : !fractionAgreesWithEditor
                ? `FROZEN FRACTION STALE — 冻结的墨高比例 ${shipped.geom.bandFraction} 与编辑器实测的墨:行框不符（${editorReadings}）：图形或许仍自洽，但它已不是当前排版的缩略图`
                : !repainted
                ? "NO REPAINT — 覆盖缩放后组件未重绘，读数可能来自旧 backing store"
                : anySeamless
                  ? "SEAM CLOSED — 有空格的行里词缝不存在（最窄间隙读数 " +
                    passes.map((p) => `${p.deviceScaleFactor}x:混排 ${p.app.narrowestGap}px/拉丁 ${p.latin.narrowestGap}px`).join(" ") +
                    "），说明墨越过了列边界，空格又被涂掉了"
                  : anyFlat
                    ? "TEXTURE FLAT — 拉丁列墨段宽度只有 " +
                      passes.map((p) => `${p.deviceScaleFactor}x:${p.latin.runWidthKinds} 种/最宽 ${p.latin.worstRun}px`).join(" ") +
                      "，一段词未跨多列：疏密不随文字变化的纹理不是文字的图片（梳齿与实心条都长这样）"
                    : anyWrongRhythm
                      ? "RHYTHM WRONG — 纵向墨带占自身行距的比例未读成冻结墨高比例（目标 " + shipped.geom.bandFraction +
                        "，编辑器实测 " + editorReadings + "）：混排 " +
                        ratioReadings("app") + "；中文 " + ratioReadings("cjk") + "；拉丁 " + ratioReadings("latin") +
                        "（有墨带 " + passes.map((p) => `${p.deviceScaleFactor}x:${p.app.vBands} 段`).join(" ") +
                        "）——填满覆盖带读成 1，绝对高度读成另一个数，两者都不是文档的节奏"
                      : anyCjkThin
                        ? "CJK NOT WIDE — 中文列最窄墨段不足两列（读数 " +
                          passes.map((p) => `${p.deviceScaleFactor}x:${p.cjk.minBlob}px`).join(" ") +
                          "），说明宽字符又只点亮了一格，中文重成梳齿"
                    : anyCjkSaturated
                      ? "CJK SATURATED — 中文列几乎涂满整列，中文段落失去了参差右缘"
                      : !denserThanFence || !widerThanFence
                        ? "CJK NOT DENSER — 中文列未读成比同文梳齿负控更密的密块（密度 " +
                          passes.map((p) => `${p.deviceScaleFactor}x:${p.cjk.coverageFrac} vs ${p.comb.coverageFrac}`).join(" ") +
                          "；最宽墨段 " +
                          passes.map((p) => `${p.deviceScaleFactor}x:${p.cjk.worstRun} vs ${p.comb.worstRun}`).join(" ") +
                          "）"
                        // The scaling claims come *after* the picture claims on purpose. When the
                        // ink is wrong at 1×, every cross-scaling ratio is wrong too — an early
                        // mutation of the mask made the whole canvas one slab, which tripped the
                        // median-drift branch and blamed the rounding for a paint defect. A
                        // correct picture that drifts with the display is the only thing the
                        // drift readings can mean.
                        : !resolutionGrows
                          ? "NO RESOLUTION GAIN — 2× 未换来更宽的 backing store，ruling 60 的分辨率主张不成立"
                          : !geometryInvariant
                            ? `GEOMETRY DRIFTS — 2× 下同一段落填满列的比例从 ${passes[0].app.spanFrac} 变成 ${passes[1].app.spanFrac}（漂移 ${spanDrift.toFixed(4)}），图形随显示器缩放即缺陷`
                            : !textureInvariant
                              ? `TEXTURE DRIFTS — 最典型的墨段宽度在 1× 是 ${medianCss(passes[0].latin, 1)} CSS-px、2× 是 ${medianCss(passes[1].latin, 2)}（漂移 ${textureDrift.toFixed(3)}），缩放改变了图形而非只改变锐度`
                              : !inkScalesWithDpr
                                ? "INK NOT SHARPER — 2× 的最窄墨段未随之变宽（读数 " +
                                  passes.map((p) => `${p.deviceScaleFactor}x:${p.latin.minBlob}px`).join(" ") +
                                  "），说明墨被钉在设备像素上，缩放没换来锐度"
                                : "FAIL — 真实像素未读成词级图形（墨段种类、词缝或密度不达标），缩略图仍不是文字的图片";

    console.log(JSON.stringify({
      chrome: session.chrome,
      url: session.url,
      shipped: shipped.geom,
      passes,
      resolutionGrows,
      geometryInvariant,
      spanDrift: Number(spanDrift.toFixed(4)),
      textureInvariant,
      textureDrift: Number(textureDrift.toFixed(3)),
      inkScalesWithDpr,
      combUniform,
      combRicherThanFence,
      vControlsReject,
      fractionAgreesWithEditor,
      denserThanFence,
      widerThanFence,
      verdict,
    }, null, 2));
    return 0;
  } catch (e) {
    if (e && e.noApparatus) {
      log(e.message, "— this item cannot be evidenced on this machine");
      return 2;
    }
    log("error:", e && e.message ? e.message : String(e));
    return 1;
  } finally {
    try { await session?.dispose(); } catch { /* already gone */ }
    try { await vite?.close(); } catch { /* already gone */ }
    try { await shipped?.kill(); } catch { /* already gone */ }
  }
}

process.exit(await main());
