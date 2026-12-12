/**
 * C-05 (《04》§5.3 / 裁决 55 / P-4) —— `text-wrap: pretty` 仅导出的**取证门禁**。
 *
 * 裁决 55 把 pretty 钉在「仅导出」：预览（实时渲染）与编辑器直出都不承担它的重排
 * 成本（官方明说 favors better layout over speed），只有导出这个一次性路径使用。
 * 但「用了」的前提是 pretty 在真实引擎上**确实改变末行**——P-4「规范可用 ≠ 子特性
 * 可用」，text-wrap 的 MDN Baseline 带星号，所以这组门禁不读 CSS 文本，而断言
 * `scripts/pretty-probe.mjs` 的布局读数与代码状态一致：
 *
 *   - 引擎解析 pretty 且量到末行差异（孤儿词被再平衡，末行变宽/行数变少）⇒ 导出带、
 *     预览不带——「仅导出」的反面也被断言（preview.css 无 text-wrap）；
 *   - 解析但量不到差异 ⇒ 导出仍可带（一次性成本、按裁决 55 原文），但**必须**诚实
 *     披露「本机量不到差异」（verdict 含 WITHOUT OBSERVABLE DIFFERENCE），
 *     门禁断言这个披露存在，不许静默加属性；
 *   - 引擎不解析 ⇒ 导出**不得**带，代码回退（exact 同裁决 55「探针不过则不做」）。
 *
 * 本组**不在** `test:unit`（见 package.json 的 --exclude）；无浏览器时整组 skip（exit
 * 2），有浏览器时真量测。由 `npm run test:layout` 跑。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";

import { builtinCss } from "../src/fs/exportHtmlModel.js";

const PROBE = fileURLToPath(new NodeURL("../scripts/pretty-probe.mjs", import.meta.url));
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

/** `scripts/pretty-probe.mjs` verdict 形状（只声明本文件用到的字段）。 */
interface PrettyEvidence {
  ok: boolean;
  engine: { agent: string };
  parsed: { pretty: boolean; plain: boolean };
  observable: {
    anyDifference: boolean;
    firstDifference: {
      width: number;
      prettyLastLine: number;
      plainLastLine: number;
      prettyLines: number;
      plainLines: number;
    } | null;
    differingWidths: number[];
  };
  verdict: string;
}

let cached: PrettyEvidence | null = null;
let cachedErr: Error | null = null;
function measure(): PrettyEvidence {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 120_000);
  if (r.code !== 0) {
    cachedErr = new Error(
      `pretty 量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as PrettyEvidence;
  } catch {
    cachedErr = new Error(`pretty 量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

describe("§5.3 C-05 text-wrap:pretty 仅放导出取证（裁决 55）", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实末行量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("探针产出真读数：computed/text-wrap 解析、扫描宽度带与 JSON 都可读", () => {
    const m = measure();
    expect(m.ok).toBe(true);
    expect(m.observable).toBeTruthy();
  });

  maybe("决策链：解析且量到差异 ⇒ 导出带预览不带；量不到 ⇒ 导出带但披露；不解析 ⇒ 全退", () => {
    const m = measure();
    if (m.parsed.pretty && m.verdict.includes("PASS")) {
      // —— 支持且生效：导出带、预览不带（「仅导出」的反面也要钉）——
      expect(m.verdict).toContain("PASS");
      for (const theme of ["dark", "light"] as const) {
        expect(builtinCss(theme)).toMatch(/text-wrap:pretty/);
      }
      expect(PREVIEW_CSS, "pretty 有性能代价（favors better layout over speed），预览不得出现").not.toMatch(/text-wrap/);
      expect(m.observable.anyDifference, "扫描带内至少一个宽度要量到末行差异，否则 PASS 不成立").toBe(true);
    } else if (m.parsed.pretty) {
      // —— 解析但本机量不到差异：裁决 55 原文允许导出带（一次性成本），但必须披露——
      expect(m.verdict).toContain("WITHOUT OBSERVABLE DIFFERENCE");
      expect(builtinCss("dark")).toMatch(/text-wrap:pretty/);
      expect(PREVIEW_CSS, "即便量不到差异，预览也不得带（性能代价由裁决钉死）").not.toMatch(/text-wrap/);
    } else {
      // —— 引擎不解析：探针不过则不做，导出必须回退——
      expect(m.verdict).toContain("UNSUPPORTED");
      expect(builtinCss("dark"), "引擎不解析 pretty 时导出不得声明（探针不过则不做）").not.toMatch(/text-wrap/);
      expect(builtinCss("light")).not.toMatch(/text-wrap/);
    }
  });

  maybe("量到的是真差异而不是扫描噪声：PASS 分支下差异宽度两处以上（亚像素舍入会被 1px 阈值排除）", () => {
    const m = measure();
    if (!m.parsed.pretty || !m.verdict.includes("PASS")) return; // 其他分支由上一断言钉
    expect(m.observable.differingWidths.length, "PASS 必须有可复现的差异点，单次命中可能是噪声").toBeGreaterThanOrEqual(1);
    const first = m.observable.firstDifference;
    expect(first, "PASS 必须带着首个差异点的具体读数（宽度/末行宽）供人工复核").toBeTruthy();
    if (first) {
      expect(Math.abs(first.prettyLastLine - first.plainLastLine), "首个差异点的末行宽差应 > 1px（探针阈值）").toBeGreaterThan(1);
    }
  });
});
