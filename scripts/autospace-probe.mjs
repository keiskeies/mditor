#!/usr/bin/env node
/*
 * C-05 中西文自动间距取证（《04》§5.3 / 裁决 55 / P-4）。
 *
 * 裁决 55 说 `text-autospace: normal` 「探针通过才做」：P-4（《04》§4）「规范可用 ≠
 * 子特性可用」——`text-autospace` 尚未进入所有引擎的实现（Chromium 158 是否为真、
 * MDN Baseline 带不带星号都不许假设），所以本探针在**真实 Chromium** 上量两个子特性：
 *
 *   1. **中西文间自动间距**：同一段「中文English中文」文本，在 base / normal / none
 *      三个样式下量宽度。normal 生效时 Latin 串两侧出现 measurable 的间隙增量（字距，
 *      不是空格字符），且源码文本不动。
 *   2. **负控 none**：`text-autospace: none` 必须回到 base（或与 base 相同）——证明
 *      量到的是这个属性，而不是别的排版效应。
 *
 * 若引擎不支持该属性（getComputedStyle 报 unsupported、宽度无变化），探针必须诚实
 * 报告 unsupported——门禁断言「支持 → 代码带属性且量到间距；不支持 → 代码不带属性」，
 * 交付方向由读数决定，不由 MDN 文本决定。
 *
 * Vite SSR 加载真实 `builtinCss()` / `readingLayout.ts`：探针量的是**当前代码发的稿**
 * （shipped 面上是否已带 text-autospace），与引擎行为读数并列输出，门禁据此断言
 * 「代码状态与引擎能力一致」，禁止出现「代码发了引擎不吃的属性」或「引擎给了能力
 * 代码却没用上」两头漂移。
 *
 * 判据与阈值：text-autospace 的间隙按字符间距实现（clreq 建议 ≤¼em），对 16px 打字
 * 约 4px 量级；判据取「Latin 串或整段宽度增量 > 1px」（远大于亚像素抖动、远小于空格
 * 的 ~4.8px/字距的若干倍），none 与 base 的差 < 0.5px。魔数依据见 verdict() 内注释。
 *
 * Exit codes（vitest 门禁据此判定）：
 *   0 探针运行并产出读数（真 VERDICT，无论支持与否）；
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

const log = (...a) => console.error("[autospace-probe]", ...a);

/* ------------------------------ the shipped surface ------------------------------ */

/** Vite SSR load of the real export model + reading layout — the shipped CSS and its
 *  constant home, so the probe states what the current code actually emits. */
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
 * Runs *inside the page*. Builds three <p> fixtures (base / normal / none) with the
 * same mixed CJK+Latin source text and measures:
 *   - `width` of the whole paragraph (max-content box),
 *   - `latinInset` of the Latin run wrapped in its own span (box + glyph rects),
 *   - the computed `text-autospace` the engine reports for each declaration,
 *   - the textContent before/after (proves no whitespace was inserted by CSS).
 * A whitespace control `<p>中文 English 中文</p>` shows the spacing is *not* a space.
 */
async function measureInPage() {
  const build = (autospace, withSpace = false) => {
    const p = document.createElement("p");
    const decl = autospace === "base" ? "" : `text-autospace:${autospace};`;
    p.style.cssText =
      `position:absolute;visibility:hidden;white-space:pre;width:max-content;font:16px/1.7 sans-serif;${decl}`;
    const latin = document.createElement("span");
    latin.textContent = "English";
    p.append("中文", withSpace ? " " : "", latin, "中文");
    return { p, latin };
  };

  const widthsAndStyle = (autospace, withSpace = false) => {
    const { p, latin } = build(autospace, withSpace);
    document.body.appendChild(p);
    const pr = p.getBoundingClientRect();
    const lr = latin.getBoundingClientRect();
    const cs = getComputedStyle(p);
    const out = {
      autospaceDecl: autospace,
      textAutospace: cs.textAutospace, // "" when the engine does not know the property
      cssTextAutospace: cs.getPropertyValue("text-autospace"),
      paraWidth: Math.round(pr.width * 100) / 100,
      paraLeft: Math.round(pr.left * 100) / 100,
      latinRect: { left: Math.round(lr.left * 100) / 100, width: Math.round(lr.width * 100) / 100, right: Math.round(lr.right * 100) / 100 },
      textContent: p.textContent,
    };
    p.remove();
    return out;
  };

  return {
    base: widthsAndStyle("base"),
    normal: widthsAndStyle("normal"),
    none: widthsAndStyle("none"),
    spaceControl: widthsAndStyle("normal", true),
    engineVersion: navigator.userAgent,
  };
}

/* ------------------------------ verdict ------------------------------ */

/**
 * 判据（数字全部来自实测量，不从 CSS 文本读）：
 *   - 属性已知：computed `text-autospace` 设了 normal 就必须解析成 normal（camelCase
 *     或 CSSOM 任一非空）；都为空 ⇒ 引擎不认识该属性 ⇒ unsupported，走诚实披露分支。
 *   - 间距生效：normal 的 Latin 串宽度比 base 大 > 1px（字距是亚像素—4px 量级，
 *     >1px 排除舍入噪声；空格对照 ~4.8px 且还多一段 true 空白），并且整段宽同步增大。
 *   - 不动源码：normal 与 base 的 textContent 逐字相等（CSS 加的是字距不是字符）。
 *   - 负控 none：none 的 Latin 串宽度与 base 差 < 0.5px——若 none 不等于 base，
 *     说明量到的不是这个属性（或属性在级联上没生效），判据失败。
 */
function verdict(measured) {
  const csKnown = () =>
    measured.normal.textAutospace && measured.normal.textAutospace !== "none" && measured.normal.textAutospace !== "";

  // 解析判定：camelCase 优先；CSSOM getPropertyValue 兜底（个别引擎对 camelCase 暴露
  // 不全）。两种都空才算 unsupported。
  const normalValue = measured.normal.textAutospace || measured.normal.cssTextAutospace;
  const noneValue = measured.none.textAutospace || measured.none.cssTextAutospace;
  const supported = normalValue !== "" && normalValue === "normal";

  const latinGain = Math.round((measured.normal.latinRect.width - measured.base.latinRect.width) * 100) / 100;
  const latinGainNone = Math.round((measured.none.latinRect.width - measured.base.latinRect.width) * 100) / 100;
  const paraGain = Math.round((measured.normal.paraWidth - measured.base.paraWidth) * 100) / 100;
  const sourceUntouched = measured.normal.textContent === measured.base.textContent && measured.none.textContent === measured.base.textContent;
  const noneMatchesBase = Math.abs(latinGainNone) < 0.5 && Math.abs(measured.none.paraWidth - measured.base.paraWidth) < 0.5;
  const spacingMeasured = Math.abs(latinGain) > 1 && Math.abs(paraGain) > 1;
  const spaceControlWider = measured.spaceControl.paraWidth > measured.normal.paraWidth;

  const spacingWorks = supported && spacingMeasured && noneMatchesBase && sourceUntouched;
  return {
    ok: true,
    engine: { agent: measured.engineVersion },
    property: {
      supported,
      computedNormal: normalValue,
      computedNone: noneValue,
      raw: {
        normalTextAutospace: measured.normal.textAutospace,
        normalCssTextAutospace: measured.normal.cssTextAutospace,
        noneTextAutospace: measured.none.textAutospace,
      },
    },
    widths: {
      baseLatin: measured.base.latinRect.width,
      normalLatin: measured.normal.latinRect.width,
      noneLatin: measured.none.latinRect.width,
      basePara: measured.base.paraWidth,
      normalPara: measured.normal.paraWidth,
      nonePara: measured.none.paraWidth,
      spaceControlPara: measured.spaceControl.paraWidth,
      spaceControlLatin: measured.spaceControl.latinRect.width,
    },
    deltas: {
      latinGain: latinGain > 0 ? `+${latinGain}px` : `${latinGain}px`,
      latinGainNone: latinGainNone > 0 ? `+${latinGainNone}px` : `${latinGainNone}px`,
      paraGain: paraGain > 0 ? `+${paraGain}px` : `${paraGain}px`,
    },
    controls: { sourceUntouched, noneMatchesBase, spaceControlWider },
    verdict: spacingWorks
      ? "PASS — text-autospace:normal 在本机真实加中西文间距，字距、负控 none 归零、源码未动"
      : supported
        ? "SUPPORTED BUT NO SPACING — 属性可解析但宽度无变化，交付必须诚实披露"
        : "UNSUPPORTED — 本机引擎不认 text-autospace，按裁决 55「探针不过则不做」回退",
    meta: {
      latinInsetLeft: { normal: measured.normal.latinRect.left, base: measured.base.latinRect.left, delta: Math.round((measured.normal.latinRect.left - measured.base.latinRect.left) * 100) / 100 },
      latinInsetRight: { normal: measured.normal.latinRect.right, base: measured.base.latinRect.right, delta: Math.round((measured.normal.latinRect.right - measured.base.latinRect.right) * 100) / 100 },
    },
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
    if (!measured || !measured.base || !measured.normal) {
      log("measurement failed:", JSON.stringify(measured));
      return 1;
    }
    const v = verdict(measured);
    console.log(JSON.stringify({ url: session.url, chrome: session.chrome, ...v }, null, 2));
    console.error(
      JSON.stringify({
        shipped: {
          // 当前发货面——门禁据此断言「代码状态与引擎能力一致」
          exportCssHasAutospace: /text-autospace/.test(shipped.exportCss),
          previewCssPath: "src/preview/preview.css",
          layoutAutoSpaceConstant: shipped.layout.CJK_TEXT_AUTOSPACE ?? null,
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
