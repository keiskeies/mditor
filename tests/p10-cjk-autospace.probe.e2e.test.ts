/**
 * C-05 (《04》§5.3 / 裁决 55 / P-4) —— `text-autospace` 中西文间距的**取证门禁**。
 *
 * 裁决 55 说 `text-autospace: normal` 「探针通过才做」：P-4「规范可用 ≠ 子特性可用」
 * ——text-autospace 不是所有引擎都实现（Chromium 158 是否为真、MDN Baseline 的星号
 * 都不许假设），所以这份门禁不读 CSS 文本，而断言 `scripts/autospace-probe.mjs` 在
 * 真实 Chromium 上的读数与代码状态**一致**：
 *
 *   - 引擎支持且量到间距（「中文English中文」里 Latin 串两侧出现字距增量、整段同步
 *     增宽）⇒ 代码必须带 `text-autospace: normal`（预览 `.preview-doc` 字面镜像 +
 *     导出 `body` 插值），且负控咬人：`none` 归零（noneMatchesBase）、textContent
 *     逐字不变（sourceUntouched）、空格对照更宽（证明量的是字距不是空格）；
 *   - 引擎不支持/支持但量不到间距 ⇒ 代码**不得**带该属性（裁决 55「探针不过则不做」），
 *     并披露 UNSUPPORTED——两种绿含义不同，都在这份门禁里分开断言。
 *
 * 本组**不在** `test:unit`（见 package.json 的 --exclude）：没有浏览器的机器上该绿着
 * 跳过（exit 2），有浏览器的机器上做了真量测。由 `npm run test:layout` 跑。
 *
 * 附带的诚实披露线（支持但无间距时也需要）：探针 verdict 的 SUPPORTED BUT NO SPACING
 * 分支要求代码回退——「加了却量不到」与「不支持」同样不能静默上生产。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";

import { builtinCss } from "../src/fs/exportHtmlModel.js";

const PROBE = fileURLToPath(new NodeURL("../scripts/autospace-probe.mjs", import.meta.url));
const PREVIEW_CSS = readFileSync(fileURLToPath(new NodeURL("../src/preview/preview.css", import.meta.url)), "utf8");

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
const maybe = (name: string, fn: () => void) => (haveApparatus ? it : it.skip)(name, fn, 200_000);

/** `scripts/autospace-probe.mjs` verdict 形状（只声明本文件用到的字段）。 */
interface AutoSpaceEvidence {
  ok: boolean;
  engine: { agent: string };
  property: { supported: boolean; computedNormal: string; computedNone: string };
  widths: {
    baseLatin: number;
    normalLatin: number;
    noneLatin: number;
    basePara: number;
    normalPara: number;
    nonePara: number;
    spaceControlPara: number;
    spaceControlLatin: number;
  };
  deltas: { latinGain: string; latinGainNone: string; paraGain: string };
  controls: { sourceUntouched: boolean; noneMatchesBase: boolean; spaceControlWider: boolean };
  verdict: string;
}

let cached: AutoSpaceEvidence | null = null;
let cachedErr: Error | null = null;
function measure(): AutoSpaceEvidence {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 120_000);
  if (r.code !== 0) {
    cachedErr = new Error(
      `autospace 量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as AutoSpaceEvidence;
  } catch {
    cachedErr = new Error(`autospace 量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

describe("§5.3 C-05 text-autospace 中西文间距取证（裁决 55）", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实间距量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("探针产出的是真读数（exit 0 且 JSON 可解析；拿不到读数即故障，不是跳过）", () => {
    const m = measure();
    expect(m.ok).toBe(true);
    expect(typeof m.property.supported).toBe("boolean");
  });

  maybe("决策链：引擎支持且量到间距 ⇒ 代码带属性且负控咬人；不支持 ⇒ 代码回退且披露", () => {
    const m = measure();
    const supported = m.property.supported && m.verdict.includes("PASS");
    if (supported) {
      // —— 支持并生效：代码必须带（阅读面两侧）——
      expect(m.verdict).toContain("PASS");
      // 预览侧：`.preview-doc` 字面镜像（@container 拒绝 var()，样式表读不到常量）
      expect(PREVIEW_CSS).toMatch(/text-autospace:\s*normal\s*;/);
      // 导出侧：body 插值同值
      for (const theme of ["dark", "light"] as const) {
        expect(builtinCss(theme)).toMatch(/text-autospace:normal/);
      }
      // —— 负控必须能咬人：none 归零、源码未动、空格对照更宽（字距不是空格）——
      expect(m.controls.noneMatchesBase, "text-autospace:none 必须回到 base，否则量到的不是这个属性").toBe(true);
      expect(m.controls.sourceUntouched, "间距必须来自字距，CSS 不得插入空格字符改源码").toBe(true);
      expect(m.controls.spaceControlWider, "空格对照必须比 normal 更宽，证明 normal 的增量是字距").toBe(true);
      // 间距读数本身（>1px 阈值的实测量，探针 verdict 已核实）
      expect(m.widths.normalLatin, "normal 的 Latin 串必须比 base 宽（字距出现）").toBeGreaterThan(m.widths.baseLatin);
      expect(m.widths.normalPara, "整段必须同步增宽（两侧字距都在）").toBeGreaterThan(m.widths.basePara);
      expect(m.widths.noneLatin, "none 的 Latin 串必须与 base 相同（属性关闭即回到原点）").toBe(m.widths.baseLatin);
    } else {
      // —— 不支持 / 支持但量不到间距：代码必须回退，并披露——
      expect(m.verdict).toMatch(/UNSUPPORTED|SUPPORTED BUT NO SPACING/);
      expect(PREVIEW_CSS, "引擎不支持时预览不得声明该属性（探针不过则不做）").not.toMatch(/text-autospace/);
      expect(builtinCss("dark"), "引擎不支持时导出不得声明该属性").not.toMatch(/text-autospace/);
      expect(builtinCss("light")).not.toMatch(/text-autospace/);
    }
  });
});
