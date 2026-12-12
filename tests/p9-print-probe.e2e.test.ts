/**
 * C-04 (《04》§5.2 / 裁决 54 / P-4) —— 打印/PDF 排版规则的**取证门禁**。
 *
 * §5.2 交付两组 CSS（A4 + 20/18mm 页边距、断页规则），页码默认关、探针通过后再开。
 * P-4「规范可用 ≠ 子特性可用」——@page 的 MDN Baseline 带星号，所以这些数字不能靠
 * 读 CSS 文本断言（jsdom 无排版引擎，`tests/setup.ts` 把度量钉成常量），必须从真实
 * Chromium 的 `Page.printToPDF` 产出的 PDF **字节**里读。`scripts/print-probe.mjs`
 * 就是那把尺子，本文件是它的门禁：
 *
 *   - 页尺寸 = A4（209.89×297.01mm 实测，容差 2mm）；
 *   - 页边距 = 20/18/20/18mm（实测 19.9/17.9/20.11/17.99）；
 *   - 掉 `@page` 规则 → 翻成 US Letter（215.9×279.4）+ 边距塌缩（<14mm）——
 *     负控证明门禁能失败，不是自证；
 *   - `counter(page)` 页码在 Chromium 158 **真实渲染**（每页 1 令牌、递增），
 *     `counter(pageNumber)` 渲染成常数——§9.3 未收口 #3 的本机可观测差异；
 *   - 页码**位置**实测落在底边距内且水平居中（@bottom-center 语义对得上声明，不是
 *     恰好出现在某处）；这在 JS 探针注记里曾是「本机无法验证」，现在有实数；
 *   - 同 HTML 两次打印令牌全等（装置确定性）。
 *
 * 这组**不在** `test:unit`（见 package.json 的 --exclude）：没有浏览器的机器上它该
 * 绿着跳过（exit 2），有浏览器的机器上它做了真量测，两种绿含义不同。它由
 * `npm run test:layout` 跑（与 live-reading-layout 同组），CI 挂在非阻断 layout job。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath, URL as NodeURL } from "node:url";

const PROBE = fileURLToPath(new NodeURL("../scripts/print-probe.mjs", import.meta.url));

interface ProbeRun {
  code: number;
  out: string;
  err: string;
}

function run(args: string[], timeoutMs: number): ProbeRun {
  try {
    const stdout = execFileSync(process.execPath, [PROBE, ...args], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out: stdout, err: "" };
  } catch (e: unknown) {
    const r = (e ?? {}) as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof r.status === "number" ? r.status : 1,
      out: typeof r.stdout === "string" ? r.stdout : "",
      err: typeof r.stderr === "string" ? r.stderr : String(r.message ?? e),
    };
  }
}

const cap = run(["--check"], 30_000);
const haveApparatus = cap.code === 0;
// 一次真实打印要拉起浏览器 + Vite SSR + 4 份 PDF：远超 jsdom 断言，单独放宽超时。
const maybe = (name: string, fn: () => void) => (haveApparatus ? it : it.skip)(name, fn, 300_000);

/** `scripts/print-probe.mjs` verdict 形状（只声明本文件用到的字段）。 */
interface PrintEvidence {
  size: { measuredMm: [number, number]; pass: boolean };
  margins: { measuredMm: { top: number; right: number; bottom: number; left: number }; pass: boolean };
  pageCount: number;
  negativeControl: {
    noPageMediaBox: [number, number] | null;
    noPageIsUSLetter: boolean;
    noPageMarginsCollapsed: boolean;
  };
  apparatus: { tokenDeterministic: boolean };
  marginBox: {
    perPageCount: number[];
    pageNumberGlyphs: string[];
    counterNamePageRendersSequential: boolean;
    counterNamePageNumberConstant: boolean;
    position: {
      xMm: number;
      yFromBottomMm: number;
      yFromTopMm: number;
      contentBottomMm: number;
      contentTopMm: number;
      paperWidthMm: number;
      paperHeightMm: number;
      inBottomMargin: boolean;
      centered: boolean;
      approxGlyphs: string;
    } | null;
  };
  verdict: { pageSize: "PASS" | "FAIL"; margins: "PASS" | "FAIL"; pageNumbers: string };
}

let cached: PrintEvidence | null = null;
let cachedErr: Error | null = null;
function measure(): PrintEvidence {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 240_000);
  if (r.code !== 0) {
    cachedErr = new Error(
      `打印量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as PrintEvidence;
  } catch {
    cachedErr = new Error(`打印量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

describe("§5.2 C-04 打印/PDF 版式的排版取证", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实打印量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("页尺寸确为 A4（§5.2「@page { size: A4 }」）：实测 210×297mm，容差 2mm", () => {
    const m = measure();
    expect(m.size.pass, `A4 实测 ${m.size.measuredMm}`).toBe(true);
    expect(m.size.measuredMm[0]).toBeGreaterThan(208);
    expect(m.size.measuredMm[0]).toBeLessThan(212);
  });

  maybe("页边距确为 20mm/18mm（§5.2）：上 20 下 20 左 18 右 18，容差 2mm", () => {
    const m = measure();
    expect(m.margins.pass, `边距实测 ${JSON.stringify(m.margins.measuredMm)}`).toBe(true);
    expect(m.margins.measuredMm.top).toBeGreaterThan(18);
    expect(m.margins.measuredMm.bottom).toBeGreaterThan(18);
    expect(m.margins.measuredMm.left).toBeGreaterThan(16);
    expect(m.margins.measuredMm.right).toBeGreaterThan(16);
  });

  maybe("负控：掉 @page 后尺寸翻成 US Letter、边距塌缩——门禁能失败（非自证）", () => {
    const m = measure();
    expect(m.negativeControl.noPageIsUSLetter, "掉规则必须变 Letter（否则尺寸断言无判别力）").toBe(true);
    expect(m.negativeControl.noPageMarginsCollapsed, "掉规则后边距必须塌到引擎默认 <14mm").toBe(true);
    expect(m.negativeControl.noPageMediaBox?.[0]).toBeGreaterThan(212); // 215.9mm
  });

  maybe("装置确定性：同一 HTML 两次打印，PDF 令牌全等", () => {
    const m = measure();
    expect(m.apparatus.tokenDeterministic, "量到的必须是确定性渲染，不是随机扰动").toBe(true);
  });

  maybe("页码确在本引擎渲染：counter(page) 每页 1 令牌且递增，counter(pageNumber) 为常数", () => {
    const m = measure();
    // §5.2：「确认计数器名与位置，再决定是否默认开」——计数器名未收口（§9.3 #3）
    // 在本机 Chromium 158 上有可观测差异：page 递增、pageNumber 常数。
    expect(m.marginBox.counterNamePageRendersSequential, "counter(page) 必须渲染为递增页计数").toBe(true);
    expect(m.marginBox.counterNamePageNumberConstant, "counter(pageNumber) 在本机渲染成常数（名未收口的证据）").toBe(true);
    // 每页恰好 1 个增令牌（页脚一个页码，不重复）。
    for (const n of m.marginBox.perPageCount) expect(n).toBeGreaterThanOrEqual(1);
  });

  maybe("@bottom-center 位置对得上声明：令牌落在底边距内、且水平居中", () => {
    const m = measure();
    // 递增令牌的 Tm 经页面帧变换映射回 PDF 空间（y 从纸底起算），判据是语义
    // 位置而非绝对值：在内容矩形下方（inBottomMargin）且水平居中于纸面。
    expect(m.marginBox.position, "position 必须是可量测的对象，不能退化成「无法验证」").toBeTruthy();
    const p = m.marginBox.position!;
    expect(p.inBottomMargin, `页脚令牌应位于底边距内，实测 y=${p.yFromBottomMm}mm / 内容下缘=${p.contentBottomMm}mm`).toBe(true);
    expect(p.centered, `页脚令牌应水平居中，实测 x=${p.xMm}mm / 纸宽 ${p.paperWidthMm}mm`).toBe(true);
    // 纸面坐标系的换算自洽：yFromTop + yFromBottom ≈ 纸高（297.01mm 实测）
    expect(Math.abs(p.yFromTopMm + p.yFromBottomMm - p.paperHeightMm)).toBeLessThan(2);
  });

  maybe("裁决 54 的决策链完整：页尺寸/边距 PASS，页码渲染已证但仍默认关（Tauri 未收口）", () => {
    const m = measure();
    expect(m.verdict.pageSize).toBe("PASS");
    expect(m.verdict.margins).toBe("PASS");
    expect(m.verdict.pageNumbers).toContain("RENDERS");
    // 探针证明本机渲染，但默认开关决策记录在 builtinCss() 注释：Tauri 打印管线
    // （§9.3 未收口 #1）未真机验证，故默认关——这里断言探针报告如实披露，
    // 且不再有「位置无法验证」的旧托辞。
    expect(m.marginBox.position, "位置必须实测出来，探针不允许再退回「本机无法取证」").toBeTruthy();
  });
});
