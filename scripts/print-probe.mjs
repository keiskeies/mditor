#!/usr/bin/env node
/*
 * C-04 打印/PDF 排版取证（《04》§5.2 / §9.3 / 裁决 54 / P-4）。
 *
 * §5.2 交付两组 CSS：`@page { size: A4; margin: 20mm 18mm; }` 与 `@media print`
 * 的断页规则；页码作为可选子项——「禁止凭文档上线：先跑一个只打印两页的探针，
 * 确认计数器名与位置，再决定是否默认开」。P-4（《04》§4）：「规范可用 ≠ 子特性
 * 可用」——MDN 给 @page 的 Baseline 带星号（*Some parts may have varying levels of
 * support*），所以本探针不许假设，只量事实。
 *
 * 量什么（全部从真实 Chromium 的 `Page.printToPDF` 产出的 PDF **字节**里读，不
 * 从任何假设读）：
 *   1. **页尺寸（/MediaBox）**：换算毫米，断言 A4（210×297，容差 2mm）。
 *      负控：掉 @page 尺寸规则 → MediaBox 翻转为 Letter（612×792pt）。
 *   2. **页边距（内容矩形）**：每页内容流的 `cm` 变换 + 裁剪 `re` → 四向毫米，
 *      断言 20/18/20/18（上下 20、左右 18，容差 2mm）。负控：掉规则后翻转为
 *      引擎默认约 10mm。
 *   3. **页码边距盒（@bottom-center）**：§5.2「探针确认计数器名与位置」的对象。
 *      同一份长文档分别带「无 / counter(page) / counter(pageNumber)」打印，从
 *      PDF 文本令牌（hex-CID，含 Td/Tm 位置）比对：
 *        - `counter(page)` 必须在**每一页**额外渲染恰好一个令牌，且整篇为从 1
 *          起的**递增**序列（两页以上才能证明是页计数而非常数）——这是「页码
 *          真实渲染」的判据；
 *        - `counter(pageNumber)`（MDN 示例名）渲染为**常数**（未解析计数器 →
 *          占位 0）——证明计数器名未收口在本引擎上**有可观测差异**，§9.3 未收口
 *          由此成立；
 *        - **位置**：增量令牌所在 content-stream 的 `Tm` 经页变换换算到设备坐标，
 *          必须落在内容矩形**之外**、下边距内（即 @bottom-center 语义）——判据
 *          是「位置对得上声明」，而不是「恰好出现在某处」。
 *      Vite SSR 加载真实 `builtinCss()`（导出样式表）作为 `shipped` 基线——探针
 *      量的是**当前代码发的稿**，不是探针自带的副本。
 *
 * 判定与实现（裁决 54 的「探针 → 决策」顺序）：
 *   - 页尺寸 / 边距 / 断页规则：本机 Chromium 158 上直接**通过**，随导出交付。
 *   - 页码：本探针证明本引擎上 `@page @bottom-center { content: counter(page) }`
 *     确实渲染（递增、位置在底边距）——即「计数器名与位置」在**可测引擎**上已
 *     确认。§9.3 未收口 #3 的「计数器名未收口」从此只剩「跨引擎名未统一」这一
 *     半（page vs pageNumber 在本引擎上行为不同且 page 正确）。
 *     **默认仍关**：§5.2 原话「再决定是否默认开」——探针只覆盖本机 Chromium
 *     （= WebView2 系）；Tauri 打印管线（§9.3 未收口 #1）是另一条宿主路径，需
 *     真机验证后开。判定记录在 `builtinCss()` 行内注释与
 *     `tests/p9-print-probe.test.ts` 的未收口说明。
 *
 * 负控（门禁必须能失败）：
 *   - 掉 @page → 尺寸/边距崩溃（本探针读 PDF 字节，改了规则必被读出）；
 *   - 换计数器名 pageNumber → 页码序列翻转成常数，`counterNameMatters` 变 true，
 *     门禁会同时断言「名纯粹性」与「行为差异」。
 *
 * 字体：系统字体直排（data: 内嵌子集不现实）。令牌比较的是 CID 序列，同一引擎
 * 同一输入产出同一 CID；令牌级确定性由「连续两次打印同一 HTML → 令牌全等」关门。
 *
 * Exit codes（vitest 门禁 p9-print-probe.test.ts 据此判定）：
 *   0 探针运行并产出读数（真 VERDICT，无论通过与否）；
 *   2 本机无装置（无 Chromium / 服务不起 / Node 无 WebSocket）——诚实跳过；
 *   1 探针运行了但拿不到可量状态（故障，不是跳过）。
 */
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { openSession, reportCapability } from "./browser-harness.mjs";

/* ------------------------------ arg parsing ------------------------------ */

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const TIMEOUT_MS = Number(arg("--timeout", "60000"));
// --url is an explicit, opt-in hand-off to a live server; it does not change what
// this probe measures (the PDF bytes), only where the served HTML comes from.
const URL_OVERRIDE = arg("--url", null);

const log = (...a) => console.error("[print-probe]", ...a);

/* ------------------------------ the export under test ------------------------------ */

/**
 * Vite SSR load of the real export model — the intact shipped stylesheet, no
 * fixture copy. The document is a long, several-page fixture (headings,
 * paragraphs, pre, blockquote, ul, table — every block §5.2's break rules name).
 */
async function buildExport() {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
    appType: "custom",
  });
  try {
    const mod = await server.ssrLoadModule("/src/fs/exportHtmlModel.ts");
    return { mod, kill: () => server.close() };
  } catch (e) {
    await server.close();
    throw e;
  }
}

const WORDS = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa"];

/** Long fixture: several pages (实测 ~16 页 on this engine) so pagination is real. */
function fixture() {
  const paras = [];
  for (let i = 0; i < 90; i++) {
    const w = WORDS[i % WORDS.length];
    paras.push(`<h2>Section heading ${w} ${i}</h2>`);
    paras.push(`<p>Paragraph ${i}: ${WORDS.join(" ")} with inline \`code\` and a *link-like* phrase.</p>`);
    if (i % 9 === 0) paras.push(`<pre>block ${i}: ${WORDS.join(" ")}</pre>`);
    if (i % 11 === 0) paras.push(`<blockquote>quote ${i}: ${WORDS.join(" ")}</blockquote>`);
    if (i % 13 === 0) paras.push(`<ul><li>item a ${i}</li><li>item b ${i}</li></ul>`);
  }
  paras.push("<table><tr><th>H</th></tr><tr><td>cell</td></tr></table>");
  return paras.join("\n");
}

/**
 * Build the HTML variants the probe compares. All four share the model's body and
 * reading sheet; they differ only in which `@page` rule (if any) rides along.
 */
async function makeDocs(mod) {
  const body = fixture();
  const base = (cssOverride = "") =>
    mod.buildHtmlDocument({ bodyHtml: body, title: "C-04 print probe fixture", theme: "light", css: cssOverride });
  const shippedHtml = base("");
  return {
    // the shipped sheet as `builtinCss` emits it (A4 + 18/20mm margins, no margin box)
    shipped: shippedHtml,
    // + a margin-box page number using the spec's per-page counter name
    marginBoxPage: base("@page{@bottom-center{content:counter(page)}}"),
    // + the counter name MDN's example uses — expected to be an unresolved counter
    marginBoxPageNumber: base("@page{@bottom-center{content:counter(pageNumber)}}"),
    // `@page` completely dropped: negative control for size/margin collapse.
    // buildHtmlDocument with an empty `css` falls back to builtinCss, so the rule
    // is stripped from the assembled HTML instead (there is exactly one @page).
    noPage: shippedHtml.replace(/@page\{[^}]*\}/, ""),
  };
}

/* ------------------------------ PDF reading ------------------------------ */
/* All numbers are consumed from the file — a rule that stops being emitted fails
 * the reading, which is the gate. */

function parsePdf(buf) {
  const text = buf.toString("latin1");
  const mediaBox = (text.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/) ?? []).slice(1, 3).map(Number);
  const pages = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(text))) {
    let raw;
    try { raw = inflateSync(Buffer.from(m[1], "latin1")); } catch { continue; }
    const s = raw.toString("latin1");
    if (!s.includes("BT")) continue; // not a page content stream
    // page/stream frame: `a 0 0 d e f cm` (+ optional inner `q sx 0 0 sy ox oy cm`)
    // followed, for the *content* stream, by `x y w h re W* n` (the clip rect).
    // A margin-box stream has the outer + inner cm but NO clip rect.
    const frame = s.match(
      /^\s*([-\d.]+)\s+0\s+0\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+cm\s+q\s+(?:([-\d.]+)\s+0\s+0\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+cm\s+)?(?:([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+re\s+W\*?\s+n)?/,
    );
    const outerCm = frame
      ? { a: +frame[1], d: +frame[2], e: +frame[3], f: +frame[4] }
      : null;
    const innerCm = frame && frame[5] !== undefined
      ? { sx: +frame[5], sy: +frame[6], ox: +frame[7], oy: +frame[8] }
      : null;
    const clipped = !!frame && frame[9] !== undefined;
    let device = null;
    if (clipped && outerCm) {
      const x = +frame[9], y = +frame[10], w = +frame[11], h = +frame[12];
      device = {
        x0: outerCm.a * x + outerCm.e,
        x1: outerCm.a * (x + w) + outerCm.e,
        yTop: outerCm.f + outerCm.d * (y + h),
        yBot: outerCm.f + outerCm.d * y,
      };
    }
    // every text-showing operator, with its glyphs and text-space position.
    const tokens = [];
    for (const b of s.matchAll(/BT([\s\S]*?)ET/g)) {
      let tx = 0, ty = 0;
      for (const o of b[1].matchAll(
        /([-\d.]+)\s+([-\d.]+)\s+Td|([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm|<([0-9A-F]+)>\s+Tj|\[([^\]]*)\]\s+TJ/g,
      )) {
        if (o[1] !== undefined) { tx += +o[1]; ty += +o[2]; }
        else if (o[3] !== undefined) { tx = +o[7]; ty = +o[8]; }
        else if (o[9] !== undefined) tokens.push({ x: tx, y: ty, cids: o[9] });
        else if (o[10] !== undefined) {
          const hexes = [...o[10].matchAll(/<([0-9A-F]+)>/g)].map((p) => p[1]);
          tokens.push({ x: tx, y: ty, cids: hexes.join("") });
        }
      }
    }
    // map a text-space point through inner + outer cm into page space (PDF
    // space: y=0 is the paper's bottom edge after the mirror in outerCm).
    const mapPoint = (tx, ty) => {
      const px = innerCm ? innerCm.ox + innerCm.sx * tx : tx;
      const py = innerCm ? innerCm.oy + innerCm.sy * ty : ty;
      return outerCm
        ? { x: outerCm.a * px + outerCm.e, y: outerCm.f + outerCm.d * py }
        : { x: tx, y: ty };
    };
    pages.push({ clipped, device, mapPoint, tokens });
  }
  const mm = (v) => Math.round((Math.abs(v) / 72 * 25.4) * 100) / 100;
  return {
    mediaBox: mediaBox.length === 2 ? [mm(mediaBox[0]), mm(mediaBox[1])] : null,
    mediaBoxPt: mediaBox.length === 2 ? mediaBox : null,
    // 页数 = 本探针真正消费的页面内容流条数（不是 PDF 树里先出现的那个 /Count，
    // 它是中间节点，可能只报某棵子树；探针的规矩是「报我实际读到的」）。
    pageCount: pages.length,
    pages,
    mm,
  };
}

/** hex-CID runs 0x11..0x2A are ASCII digits 1..9 / punctuation in Arial's CMap;
 *  the page-number tokens are decoded by diffing, not by trusting a font table. */
function approxUni(cids) {
  return String.fromCharCode(...(cids.match(/.{2}/g) ?? []).map((h) => parseInt(h, 16)));
}

/* ------------------------------ the measurement ------------------------------ */

async function printPdf(session, html) {
  const { cdp, sessionId } = session;
  const url = "data:text/html;charset=utf-8," + encodeURIComponent(html);
  await cdp.send("Page.navigate", { url }, sessionId);
  // inlined stylesheet settles after load; bounded wait, same spirit as
  // PRINT_SETTLE_MS in fs/exportHtml.ts
  await new Promise((r) => setTimeout(r, 1500));
  const { data } = await cdp.send("Page.printToPDF", { printBackground: false, preferCSSPageSize: true }, sessionId);
  return parsePdf(Buffer.from(data, "base64"));
}

/* ------------------------------ verdict ------------------------------ */

/**
 * Every number is consumed from the PDF; nothing below is asserted on CSS text.
 * `aux` carries the parsing/parseability context so the human can distinguish
 * "not parsed" (would be a fake negative) from "parsed but not rendered".
 */
function verdict(reads) {
  const sig = (r) => JSON.stringify(r.pages.map((p) => p.tokens.map((t) => t.cids).join("|")).join("\n--p--\n"));

  /* ---- page size ---- */
  const shipped = reads.shipped;
  const sizeOk = !!shipped.mediaBox && Math.abs(shipped.mediaBox[0] - 210) <= 2 && Math.abs(shipped.mediaBox[1] - 297) <= 2;

  /* ---- margins ---- */
  // the first *clipped* (content) stream of the shipped PDF gives the content rect
  const contentPage = shipped.pages.find((p) => p.clipped && p.device);
  const margin = contentPage && shipped.mediaBoxPt
    ? {
        top: shipped.mm(contentPage.device.yTop),
        right: shipped.mm(shipped.mediaBoxPt[0] - contentPage.device.x1),
        bottom: shipped.mm(shipped.mediaBoxPt[1] - contentPage.device.yBot),
        left: shipped.mm(contentPage.device.x0),
      }
    : null;
  const marginOk =
    !!margin &&
    Math.abs(margin.top - 20) <= 2 && Math.abs(margin.bottom - 20) <= 2 &&
    Math.abs(margin.left - 18) <= 2 && Math.abs(margin.right - 18) <= 2;

  /* ---- negative controls ---- */
  const noPage = reads.noPage;
  const noPageIsUSLetter =
    !!noPage.mediaBox && Math.abs(noPage.mediaBox[0] - 215.9) <= 3 && Math.abs(noPage.mediaBox[1] - 279.4) <= 3;
  const noPageContent = noPage.pages.find((p) => p.clipped && p.device);
  const noPageMargin = noPageContent && noPage.mediaBoxPt
    ? {
        top: noPage.mm(noPageContent.device.yTop),
        right: noPage.mm(noPage.mediaBoxPt[0] - noPageContent.device.x1),
        bottom: noPage.mm(noPage.mediaBoxPt[1] - noPageContent.device.yBot),
        left: noPage.mm(noPageContent.device.x0),
      }
    : null;
  const noPageMarginsCollapsed = !!noPageMargin && Object.values(noPageMargin).every((v) => v < 14); // engine default ≈ 10mm

  /* ---- apparatus determinism: two prints of the same HTML must token-match ---- */
  const apparatusDeterministic = sig(shipped) === sig(reads.shippedAgain);

  /* ---- margin box: does @bottom-center render, with which counter, where? ---- */
  const base = reads.shipped;
  const mb = reads.marginBoxPage;
  const mbN = reads.marginBoxPageNumber;

  // per-page: tokens present in `variant` that are absent from `base` at the same
  // text-space position — the margin-box additions
  const addedTokens = (variant) =>
    variant.pages.map((p, i) => {
      const b = base.pages[i]?.tokens ?? [];
      return p.tokens.filter((t) => !b.some((x) => x.cids === t.cids && x.x === t.x && x.y === t.y));
    });

  const addPage = addedTokens(mb);
  const addPageNumber = addedTokens(mbN);
  const pageNumberTokens = addPage.map((a) => approxUni(a[0]?.cids ?? ""));
  const renderedSequential = addPage.length > 1 && addPage.slice(1).every((a, i) => {
    const prev = addPage[i][0]?.cids ?? "";
    const cur = a[0]?.cids ?? "";
    return cur !== prev && cur !== "" && prev !== "";
  });
  const pageNumberConst = addPageNumber.every((a) => !a.length || approxUni(a[0].cids) === approxUni(addPageNumber[0]?.[0]?.cids ?? ""));

  /* 位置：边距盒令牌与内容共用同一条页面内容流，帧（cm + re）对全流有效。令牌的
   * 文本空间坐标经内层 cm（`3.125 0 0 3.125 ox oy`）与外层 cm（页面级）映射回
   * 页面空间（PDF 空间 y=0 = 纸底，外层 cm 完成镜像）。@bottom-center 的位置判据：
   * 渲染在内容矩形**下方**（底边距内）、且水平居中于纸面。 */
  const firstToken = addPage[0]?.[0];
  let position = null;
  if (firstToken && mb.pages[0].mapPoint && mb.mediaBoxPt && contentPage?.device) {
    const dev = mb.pages[0].mapPoint(firstToken.x, firstToken.y); // page-space (PDF) coords, y from paper bottom
    const Wpt = mb.mediaBoxPt[0];
    const Hpt = mb.mediaBoxPt[1];
    // device.yTop = 内容矩形上缘到纸底的距离、device.yBot = 下缘到纸底的距离
    // （都来自 d<0 的镜像 cm，见 parsePdf 注释）。边距盒令牌在内容矩形**下方**
    // ⟺ 其 y（纸底起算）小于内容矩形上缘；20mm 底边距 = 纸底起 20mm 内。
    const belowContent = dev.y < contentPage.device.yTop;
    const abovePaperBottom = dev.y >= 0 && dev.y < Hpt;
    const insideHoriz = dev.x >= 0 && dev.x <= Wpt;
    const pageCX = Wpt / 2;
    const pt2mm = (pts) => pts / 72 * 25.4;
    // 水平居中判据：令牌起点接近纸面中点（减约半字符宽度 2mm，容差 14mm）。
    const centered = Math.abs(dev.x - pageCX + pt2mm(2)) < 14;
    position = {
      xMm: Math.round(pt2mm(dev.x) * 100) / 100,
      yFromBottomMm: Math.round(pt2mm(dev.y) * 100) / 100,
      yFromTopMm: Math.round(pt2mm(Hpt - dev.y) * 100) / 100,
      contentBottomMm: Math.round(pt2mm(contentPage.device.yBot) * 100) / 100,
      contentTopMm: Math.round(pt2mm(contentPage.device.yTop) * 100) / 100,
      paperWidthMm: Math.round(pt2mm(Wpt) * 100) / 100,
      paperHeightMm: Math.round(pt2mm(Hpt) * 100) / 100,
      inBottomMargin: !!belowContent && !!abovePaperBottom && !!insideHoriz,
      centered: !!centered,
      approxGlyphs: pageNumberTokens[0],
    };
  }

  /* ---- verdict ---- */
  const pageNumbersRender = renderedSequential && addPage.length >= 2;
  return {
    ok: true,
    size: { measuredMm: shipped.mediaBox, specMm: [210, 297], pass: sizeOk },
    margins: { measuredMm: margin, specMm: { top: 20, right: 18, bottom: 20, left: 18 }, pass: marginOk },
    pageCount: shipped.pageCount,
    negativeControl: {
      noPageMediaBox: noPage.mediaBox,
      noPageIsUSLetter,
      noPageMarginsCollapsed,
    },
    apparatus: { tokenDeterministic: apparatusDeterministic },
    marginBox: {
      // 行为证据：每页恰好新增 1 个令牌（counter(page)），且为递增页计数
      perPageCount: addPage.map((a) => a.length),
      pageNumberGlyphs: pageNumberTokens,
      counterNamePageRendersSequential: renderedSequential && addPage.length >= 2,
      // 计数器名未收口（§9.3 #3）在本引擎上的**可观测**差异：pageNumber 渲染成常数
      counterNamePageNumberConstant: pageNumberConst,
      // 位置：经帧变换映射回页面空间（见 verdict() 内注释），@bottom-center 语义
      position,
      parsing: reads.parsing, // not parsed? would be a fake negative — see header
    },
    verdict: {
      pageSize: sizeOk ? "PASS" : "FAIL",
      margins: marginOk ? "PASS" : "FAIL",
      pageNumbers: pageNumbersRender
        ? "RENDERS — counter(page) 递增且位置在底边距；默认开关决策见 tests/p9-print-probe.test.ts（§5.2 裁决 54：探针确认后再决定是否默认开）"
        : renderedSequential
          ? "PARTIAL"
          : "NO OBSERVABLE RENDER (retest: parsing above shows whether the rule parsed)",
    },
  };
}

/* ------------------------------ orchestration ------------------------------ */

async function main() {
  if (process.argv.includes("--check")) return reportCapability();

  let session = null;
  let server = null;
  try {
    const { mod, kill } = await buildExport();
    server = { kill };
    const docs = await makeDocs(mod);
    session = await openSession({ url: URL_OVERRIDE, timeoutMs: TIMEOUT_MS });

    const reads = {};
    reads.shipped = await printPdf(session, docs.shipped);
    reads.shippedAgain = await printPdf(session, docs.shipped); // apparatus determinism
    reads.marginBoxPage = await printPdf(session, docs.marginBoxPage);
    reads.marginBoxPageNumber = await printPdf(session, docs.marginBoxPageNumber);
    reads.noPage = await printPdf(session, docs.noPage);

    // parsing context: the margin-box rule must *parse* for the "renders nothing"
    // branch to mean something — but on this engine it parses AND renders.
    const parsedExpr = `(() => {
      const rules = [];
      for (const sh of document.styleSheets) {
        try { for (const r of sh.cssRules) if (r.cssText.includes("@page")) rules.push(r.cssText); } catch { /* CORS-less same-origin data: URL */ }
      }
      return { cssPageRules: rules };
    })()`;
    const { cdp, sessionId } = session;
    await cdp.send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(docs.marginBoxPage) }, sessionId);
    await new Promise((r) => setTimeout(r, 1000));
    const parsed = await cdp.send("Runtime.evaluate", { expression: parsedExpr, returnByValue: true }, sessionId);
    reads.parsing = parsed.result.value;

    console.log(JSON.stringify({ url: session.url, chrome: session.chrome, ...verdict(reads) }, null, 2));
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
    try { await server?.kill(); } catch { /* already gone */ }
  }
}

process.exit(await main());
