/**
 * F-07 / 《01》§5.2.3 —— Live 阅读排版实验的**布局取证**。
 *
 * §5.2.3 把「标题/段落使用阅读字体」写成**条件实验**：只有确认「光标、选区、表格对齐不跳」
 * 才允许开启。这个判断本质是**排版**判断，而 jsdom 没有排版引擎（`tests/setup.ts` 把
 * `getClientRects` 钉成常量），所以在 jsdom 里断言「不跳」是一句同义反复 —— 换字体不会让
 * 任何东西移动，测试也就永远绿。§7 未收口项 4 当年据此写下「本机无法取证」。
 *
 * 那句话的**前提是错的**：本机就装着 Chromium 引擎（Chrome/Edge），而 CDP 能走 Node 内置
 * 的 WebSocket。`scripts/layout-probe.mjs` 因此直接驱动真实引擎，在同一条文档上做
 * 「等宽基线 vs 阅读字体实验 vs 撤销」三态量测。本文件是那把尺子的**门禁**：
 *
 *   - 证据成立（实验会让排版跳动）⇒ 实验**保持关闭**是已被证明的决策，「本机无法取证」那条
 *     前提随之作废，《01》已把它从「未收口项」移入「勘误」；
 *   - 哪天量出来真的不跳（换了字体栈/度量）⇒ 断言会响，提示重新评估而不是默默继续关着。
 *
 * 这样 §5.2.3 那句「仅在确认后开启」第一次有了可复跑的取证装置，而不是一句无法证伪的托词。
 *
 * 环境不具备时（无 Chromium）整组 skip —— 缺的是**装置**，不是缺陷，不能让它把套件弄红。
 *
 * 因此本文件**不在** `test:unit` 里（见 package.json 的 --exclude）：同一句话在没有浏览器的
 * 机器上绿、在有浏览器的机器上做了真量测，两种绿含义不同，混进门禁只会让人以为量测跑过了。
 * 它由 `npm run test:layout` 单独跑，CI 里挂在非阻断的 layout job 上。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
// jsdom installs its own global `URL`, whose instances Node's `fileURLToPath`
// rejects ("The URL must be of scheme file"), so the URL class comes from node:url.
import { fileURLToPath, URL as NodeURL } from "node:url";

const PROBE = fileURLToPath(new NodeURL("../scripts/layout-probe.mjs", import.meta.url));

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
// 一条真实浏览器量测远慢于 jsdom 断言：给这组单独放宽超时，不动全局 testTimeout。
const maybe = (name: string, fn: () => void) => (haveApparatus ? it : it.skip)(name, fn, 200_000);

/** `scripts/layout-probe.mjs` 的 verdict 形状（只声明本文件用到的字段）。 */
interface LayoutEvidence {
  url: string;
  chrome: string;
  ok: boolean;
  baselineFace: string;
  experimentFace: string;
  monoBaseline: boolean;
  gridMonospacedBaseline: boolean;
  gridMonospacedExperiment: boolean;
  runsSpreadBaseline: number;
  runsSpreadExperiment: number;
  advanceBaseline: number;
  advanceExperiment: number;
  advancePct: number;
  faceChanged: boolean;
  caretBaseline: number | null;
  caretExperiment: number | null;
  caretDelta: number | null;
  selDelta: number | null;
  tableColSpreadBaseline: number | null;
  tableColSpreadExperiment: number | null;
  tableHolds: boolean;
  lineHeightBaseline: number;
  lineHeightExperiment: number;
  faceControls: {
    controlWidth: number;
    monospaceWidth: number;
    stackWidth: number;
    stackIsProportional: boolean;
  } | null;
  restoredMatchesBaseline: boolean;
  preconditionMet: boolean;
}

/**
 * 量测一次，全体断言共用。每次 `run([])` 都要拉起一个真实的浏览器进程，
 * 逐条重跑会把这组测试变成几十秒的重复劳动，而读数是同一份。
 */
let cached: LayoutEvidence | null = null;
let cachedErr: Error | null = null;
function measure(): LayoutEvidence {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 180_000);
  // 装置在 `--check` 时已确认存在，真跑却拿不到读数只可能是量测自身坏了。
  // 这里**必须**失败：把拿不到读数当成通过，等于让一个空转的装置发绿证 —— 正是
  // 本轮要消除的那类假绿。
  if (r.code !== 0) {
    cachedErr = new Error(
      `布局量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as LayoutEvidence;
  } catch {
    cachedErr = new Error(`布局量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

describe("§5.2.3 Live 阅读排版实验的布局取证", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实排版量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("基线直出行确实是等宽的：§5.2.3 前置条件所说的栅格确实存在", () => {
    const m = measure();
    expect(m.ok).toBe(true);
    expect(m.monoBaseline, `直出基线字体应仍是 §5.3.2「编辑器」那一行等宽栈，实测 ${m.baselineFace}`).toBe(true);
    // 等宽的判据是渲染本身：三段各 10 个**不同**字符，等宽面里像素全等。
    expect(m.gridMonospacedBaseline, `三段等长字符串的宽度差应≈0，实测 ${m.runsSpreadBaseline}px`).toBe(true);
  });

  maybe("阅读字体确实把栅格变成比例宽度：差异来自字宽，不是字号或行高", () => {
    const m = measure();
    expect(m.faceChanged, "注入必须真的换掉字形，否则量的是空气").toBe(true);
    // 三段字符串在比例面里必然不等宽 —— 这就是栅格消失的机理本身。
    expect(m.runsSpreadExperiment, `比例面下三段宽度差应>0，实测 ${m.runsSpreadExperiment}px`).toBeGreaterThan(1);
    // 行高没变，说明量到的是横向栅格被换掉，而不是别的排版扰动混了进来。
    expect(m.lineHeightExperiment, "行高不该变，否则分不清是字宽还是行距在动").toBe(m.lineHeightBaseline);
  });

  maybe("表格栏位确实会散开：这违反的是 §5.2.3 写死的「直出表格保持等宽对齐」", () => {
    const m = measure();
    expect(m.tableColSpreadBaseline, "等宽基线里同一源列必须严格对齐").toBe(0);
    expect(m.tableColSpreadExperiment, "换成比例字体后同一源列必须散开，否则不构成反证").toBeGreaterThan(2);
  });

  maybe("撤销实验后几何完全复原：说明量的是排版本身，不是单向扰动", () => {
    const m = measure();
    expect(m.restoredMatchesBaseline, "撤掉 font-family 覆盖后必须回到基线，否则读数不可信").toBe(true);
  });

  maybe("量到的是比例宽度字形，而不是等宽基线的残留", () => {
    const m = measure();
    const f = m.faceControls;
    expect(f, "量测必须报告字体对照结果").toBeTruthy();
    // §5.3.2 的阅读栈以比例字体收尾（system-ui / sans-serif），无论本机装了栈里的
    // 哪一款，它渲染出的宽度都不该等于等宽基准 —— 等于的话说明量到的仍是栅格本身。
    expect(f!.stackWidth, `阅读栈宽度不应等于等宽基准：${f!.stackWidth} vs ${f!.monospaceWidth}`).not.toBe(f!.monospaceWidth);
    expect(f!.stackIsProportional, "阅读栈必须渲染成比例宽度，否则实验根本没有改变栅格").toBe(true);
    // 刻意不断言「栈里哪一款字体生效」：本机 stackWidth 与一个必然不存在的字体同宽
    // （都落到默认 sans 兜底），「全都没解析」与「雅黑解析了而它恰好也是默认 sans」
    // 在这种量法下无法区分，报出来只会诱导出比数据更强的结论。
  });

  maybe("裁决：§5.2.3 的前置条件在真实引擎下不成立，实验保持关闭", () => {
    const m = measure();
    // 判定只建立在**与 CodeMirror 缓存无关**的两项实机上：栅格是否仍是等宽、表格源列是否仍对齐。
    // 光标 x 没有进入判定 —— 它是 CM 按 init 时缓存的度量摆出来的，而本量测是越过 CM 直接换样式表，
    // 「光标没跟过去」里混着注入方式的成分，不足以代表真正按主题实现的版本。故仅记录，不作证据。
    expect(m.gridMonospacedExperiment, "栅格必须真的被换掉，否则这次量测不构成反证").toBe(false);
    expect(m.tableHolds, "表格源列必须真的散开，否则不构成反证").toBe(false);
    expect(m.preconditionMet, "若哪天栅格与表格都能留住，这条断言要求重新评估是否开启实验").toBe(false);
    // 供人工复核的实机数字（不参与判定）
    expect(m.advancePct).toBeGreaterThan(5);
  });
});
