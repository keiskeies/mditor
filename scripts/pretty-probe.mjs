#!/usr/bin/env node
/*
 * C-05 `text-wrap: pretty` 导出末行取证（《04》§5.3 / 裁决 55 / P-4）。
 *
 * 裁决 55 说 `text-wrap: pretty`「仅导出用」：预览不加（性能代价，官方明说 favors
 * better layout over speed）、编辑器更不能加（CodeMirror 自己的渲染不吃这条 CSS），
 * 只有导出（一次性生成）承担 pretty 的重排成本。但「仅导出」的前提是 pretty 在真实
 * 引擎上**确实改变了末行**——P-4「规范可用 ≠ 子特性可用」，text-wrap 的 MDN Baseline
 * 带星号（*may have varying levels of support*），所以必须量：同一段文本在 pretty 与
 * 默认（plain）断线下的末行几何是否有可观测差异。
 *
 * 量什么（全部从真实 Chromium 的布局矩形读，不从 CSS 文本读）：
 *   1. **末行几何**：一段足够长、中英混排的文本，按一系列宽度摆放，对比
 *      `text-wrap: pretty` 与不声明（默认）的【行数】与【末行宽度】。pretty 的机制是
 *      「减少末行孤儿」——把悬在末行的孤词平衡回前一行，于是行数变少或末行变宽。
 *      任一宽度下出现行数差或末行差 > 1px ⇒ pretty 在本引擎有可观测差异。
 *   2. **computed 解析**：`text-wrap: pretty` 不被引擎认识时 computed 不会解析成
 *      pretty——这是「不支持」与「支持但无差异」的分界，两种情况都要诚实披露。
 *
 * 判据（threshold 依据）：
 *   - 行数差 > 0，或末行宽差 > 1px（排除亚像素舍入），任一宽度命中即 PASS；
 *   - 全部宽度无差异 ⇒ NO OBSERVABLE DIFFERENCE：按裁决 55 的精神，导出侧仍可加
 *     pretty（一次性生成，无性能顾虑），但**必须**诚实披露「本机量不到差异」—
 *     由门禁断言披露文本存在，不允许静默加属性当没这回事；
 *   - computed 不解析 ⇒ 引擎不支持：不加，门禁断言代码不带该属性。
 *
 * Exit codes（vitest 门禁据此判定）：
 *   0 探针运行并产出读数（真 VERDICT，无论差异有无）；
 *   2 本机无装置（无 Chromium / 服务不起 / Node 无 WebSocket）——诚实跳过；
 *   1 探针运行了但拿不到可量状态（故障，不是跳过）。
 */
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { openSession, reportCapability, evaluate } from "./browser-harness.mjs";

/* ------------------------------ arg parsing ------------------------------ */

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const TIMEOUT_MS = Number(arg("--timeout", "60000"));
const URL_OVERRIDE = arg("--url", null);

const log = (...a) => console.error("[pretty-probe]", ...a);

/* ------------------------------ the shipped surface ------------------------------ */

async function loadShipped() {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
    appType: "custom",
  });
  try {
    const model = await server.ssrLoadModule("/src/fs/exportHtmlModel.ts");
    const layout = await server.ssrLoadModule("/src/preview/readingLayout.ts");
    return { exportCss: model.builtinCss("dark"), layout: layout, kill: () => server.close() };
  } catch (e) {
    await server.close();
    throw e;
  }
}

/* ------------------------------ the measurement ------------------------------ */

/**
 * Runs *inside the page*. Scans a width band and, at every step, lays the same
 * mixed text twice — `text-wrap: pretty` vs default — and compares line count and
 * last-line width. A paragraph long enough to leave orphans is the trigger; any
 * width where the two differ is evidence that pretty actually rebalances.
 */
async function measureInPage() {
  // 中英混排、词长交错：末行容易悬孤词（英文词），这正是 pretty 的触发场景。
  const TEXT =
    "这一段落混排了中文与英文词汇，例如 typography, line breaking, justification, " +
    "hyphenation, widow, orphan 等术语，它们在不同宽度下可能把最后的单词挤到末行。";

  const widths = [];
  for (let w = 240; w <= 760; w += 20) widths.push(w);

  const measurements = [];
  let anyDifference = false;
  let firstDiff = null;
  const computed = { pretty: null, plain: null, cssPretty: null };

  for (const w of widths) {
    const mk = (isPretty) => {
      const p = document.createElement("p");
      p.style.cssText =
        `position:absolute;visibility:hidden;font:16px/1.7 sans-serif;width:${w}px;margin:0;` +
        (isPretty ? "text-wrap:pretty;" : "text-wrap:plain;");
      p.textContent = TEXT;
      document.body.appendChild(p);
      const cs = getComputedStyle(p);
      let rects;
      try {
        const range = document.createRange();
        range.selectNodeContents(p);
        rects = Array.from(range.getClientRects());
      } catch {
        rects = [];
      }
      const out = {
        width: w,
        lines: rects.length,
        lastLineWidth: rects.length ? Math.round(rects[rects.length - 1].width * 100) / 100 : 0,
        textWrap: cs.textWrap,
        cssTextWrap: cs.getPropertyValue("text-wrap"),
      };
      p.remove();
      return out;
    };

    const pretty = mk(true);
    const plain = mk(false);
    computed.pretty = pretty.textWrap || pretty.cssTextWrap;
    computed.plain = plain.textWrap;
    computed.cssPretty = pretty.cssTextWrap;

    const lineDelta = pretty.lines - plain.lines;
    const lastDelta = Math.round((pretty.lastLineWidth - plain.lastLineWidth) * 100) / 100;
    const differs = Math.abs(lastDelta) > 1;
    if (differs && firstDiff === null) firstDiff = { width: w, pretty, plain };
    anyDifference = anyDifference || differs;
    measurements.push({
      width: w,
      plainLines: plain.lines,
      prettyLines: pretty.lines,
      plainLastLine: plain.lastLineWidth,
      prettyLastLine: pretty.lastLineWidth,
      lastLineDelta: lastDelta > 0 ? `+${lastDelta}px` : `${lastDelta}px`,
      lineDelta: lineDelta === 0 ? 0 : `${lineDelta > 0 ? "+" : ""}${lineDelta}`,
      differs,
    });
  }

  return {
    textLength: TEXT.length,
    measurements,
    anyDifference,
    firstDifference: firstDiff,
    computed,
    engineVersion: navigator.userAgent,
    parsed: { pretty: computed.pretty === "pretty", plain: computed.plain === "plain" },
  };
}

/* ------------------------------ verdict ------------------------------ */

/**
 * 判据（不读 CSS 文本，只读布局与 computed）：
 *   - parsed.pretty === false ⇒ 引擎不认识该值 ⇒ UNSUPPORTED；
 *   - parsed 但全部宽度无差异 ⇒ SUPPORTED WITHOUT OBSERVABLE DIFFERENCE，
 *     交付侧「仅导出加 pretty」仍成立（一次性成本），但门禁必须看到诚实披露；
 *   - 任一宽度末行差 > 1px（或行数差）⇒ PASS — pretty 真实改变了末行。
 */
function verdict(measured) {
  const prettyParsed = measured.parsed.pretty;
  const hasObservableDiff = measured.anyDifference;
  return {
    ok: true,
    engine: { agent: measured.engineVersion },
    parsed: measured.parsed,
    computed: measured.computed,
    scan: { widths: measured.measurements.length, textLength: measured.textLength },
    observable: {
      anyDifference: hasObservableDiff,
      firstDifference: measured.firstDifference
        ? {
            width: measured.firstDifference.width,
            prettyLastLine: measured.firstDifference.pretty.lastLineWidth,
            plainLastLine: measured.firstDifference.plain.lastLineWidth,
            prettyLines: measured.firstDifference.pretty.lines,
            plainLines: measured.firstDifference.plain.lines,
          }
        : null,
      differingWidths: measured.measurements.filter((m) => m.differs).map((m) => m.width),
    },
    verdict: !prettyParsed
      ? "UNSUPPORTED — 本机引擎不解析 text-wrap:pretty，按裁决 55「探针不过则不加」回退"
      : hasObservableDiff
        ? "PASS — text-wrap:pretty 在本机真实改变末行（孤儿词被再平衡），导出侧可安全承担一次性重排"
        : "SUPPORTED WITHOUT OBSERVABLE DIFFERENCE — 属性可解析但本机量不到末行差异；若导出仍加，必须诚实披露",
  };
}

/* ------------------------------ orchestration ------------------------------ */

async function main() {
  if (process.argv.includes("--check")) return reportCapability();

  let session = null;
  let shipped = null;
  try {
    shipped = await loadShipped();
    session = await openSession({ url: URL_OVERRIDE, timeoutMs: TIMEOUT_MS });
    const measured = await evaluate(session, measureInPage);
    if (!measured || !Array.isArray(measured.measurements)) {
      log("measurement failed:", JSON.stringify(measured));
      return 1;
    }
    const v = verdict(measured);
    console.log(JSON.stringify({ url: session.url, chrome: session.chrome, ...v }, null, 2));
    console.error(
      JSON.stringify({
        shipped: {
          exportCssHasTextWrap: /text-wrap/.test(shipped.exportCss),
          layoutWrapConstant: shipped.layout.EXPORT_TEXT_WRAP_PRETTY ?? null,
        },
      }),
    );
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
    try { await shipped?.kill(); } catch { /* already gone */ }
  }
}

process.exit(await main());
