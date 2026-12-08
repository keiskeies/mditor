/**
 * 《01》§5.7「2.4.7 焦点可见」/ SC 1.4.11 的**真实绘制取证**。
 *
 * `tests/p0-focus-ring-contract.test.ts` 对 app.css 的**文本**立约：ring 只声明一次、
 * 不得降级/抑制、内描边只能出现在枚举选择器上。那份契约管得住「声明」，管不住「画出来」——
 * jsdom 不应用任何样式表（`vitest.config.ts` 的 `css: false`），`tests/setup.ts` 还把
 * `getClientRects` 钉成常量。所以 FUNCTIONAL.md 连着四轮写下同一句托词：
 *
 *   「焦点环『看得见』在 jsdom 无法取证（css: false）……只证明声明存在且唯一，不证明浏览器画出那圈像素」
 *
 * 这句话的**前提是对的，结论是错的**：jsdom 确实取不了证，但本机装着真实的 Chromium 引擎，
 * CDP 又能走 Node 内置的 WebSocket。`scripts/focus-paint-probe.mjs` 因此直接驱动真实引擎，
 * 用真实按键（`:focus-visible` 由 Chromium 依据「用户上一次怎么交互」推导，合成
 * KeyboardEvent 走的是指针路径，量不到键盘环）把暗/亮 × 欢迎/文档/预览/菜单/设置 二十个界面
 * 各走一遍，量每一站**焦点到达时新出现的那一圈**（不是「聚焦元素自己那一圈」——
 * `.cm-editor:has(.cm-content:focus-visible)` 画在包裹层、`.settings__check:focus-visible +
 * .settings__toggle` 画在兄弟节点，按 `activeElement` 取样的探针会把这两处判成「没有环」）。
 *
 * 本文件是那把尺子的门禁，对比度**不在这里重算**：走 `src/theme/contrastModel.ts`
 * （仓库唯一的 WCAG 口径，由 vite 直接引入），阈值取该模块已导出的 `AA_LARGE`——
 * SC 1.4.11 对非文本对比的要求与它同值，不是本文件挑的数。
 *
 * 环境不具备时（无 Chromium）整组 skip：缺的是**装置**，不是缺陷。
 * 但装置在时拿不到读数**必须红**：把空转当通过，等于让坏掉的探针发绿证。
 *
 * 同 p2-live-reading-layout：本文件**不在** `test:unit` 里（见 package.json 的 --exclude），
 * 由 `npm run test:focus` 单独跑，CI 挂在非阻断的 focus 作业。
 *
 * 量测跑在探针**自己拉起**的应用上（`browser-harness.mjs` 的 `ensureServer`，除非显式
 * 传 `--url`）。这不是洁癖：早先它会复用「端口上恰好有谁」，一台改动前起跑、之后没再
 * 热更新的 dev server 让探针量到旧样式表，于是负对照「通过」、变异「无效」——一整套
 * 假绿。量测者不能悄悄继承别人手上的服务器。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
// jsdom 会装自己的全局 `URL`，其实例会被 Node 的 `fileURLToPath` 拒收
// （"The URL must be of scheme file"），故 URL 类取自 node:url。
import { fileURLToPath, URL as NodeURL } from "node:url";
import { AA_LARGE, contrastOf, round2 } from "../src/theme/contrastModel";

const PROBE = fileURLToPath(new NodeURL("../scripts/focus-paint-probe.mjs", import.meta.url));

// The surface names are a type, not a `Record<string, …>`: the probe walks a fixed
// list, so naming it here turns `surfaces["setting"]` into a compile error instead of
// an `undefined` that survives until `.swept` throws. Whether each cell actually
// produced readings stays a runtime claim — the report is parsed JSON, so no type can
// vouch for it; see 「五个界面在两套主题下都真的量到了停靠点」.
const SURFACES = ["welcome", "document", "preview", "menu", "settings"] as const;
type Surface = (typeof SURFACES)[number];
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

interface Reading {
  target?: string;
  ring: boolean;
  insetRing: boolean;
  outlineStyle: string;
  outlineWidth: number;
  outlineOffset: number;
  outline: { raw: string; hex: string | null; alpha: number | null; unparsed?: boolean } | null;
  backdrop: { raw: string; hex: string | null; alpha: number; from: string } | null;
  ringPoints: number;
  insideViewport: number;
  insideClipEdge: number;
  clipped: boolean;
  clipper: string | null;
}

interface Stop {
  target: string;
  text: string;
  focusVisible: boolean;
  ownRing: boolean;
  own: Reading;
  gained: (Reading & { target?: string; sig?: string })[];
  indicator: boolean;
}

/** 一个控件聚焦并**等过渡落定**之后的读数（R-17 的透明按钮专用）。 */
interface RevealedStop extends Reading {
  target: string;
  text: string;
  focusVisible: boolean;
  opacityWhenFocused: number;
}

interface SurfaceRun {
  surface: string;
  theme: string;
  appliedTheme: { want: string; painted: string; via: string };
  ready: boolean;
  note: string;
  swept: Stop[];
  revealed: RevealedStop[];
  chain: unknown[];
}

interface ProbeReport {
  url: string;
  chrome: string;
  ok: boolean;
  themes: Record<Theme, { surfaces: Record<Surface, SurfaceRun> }>;
  control: SurfaceRun & { afterKill: { swept: Stop[] } };
}

function run(args: string[], timeoutMs: number): { code: number; out: string; err: string } {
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
// 一次真实浏览器量测：整份报告约 12s，单界面重跑约 4s。给这组单独放宽超时，
// 不动全局 testTimeout——jsdom 断言不需要为浏览器的启动买单。
const maybe = (name: string, fn: () => void) => (haveApparatus ? it : it.skip)(name, fn, 120_000);

let cached: ProbeReport | null = null;
let cachedErr: Error | null = null;
function report(): ProbeReport {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 180_000);
  // 装置已由 --check 确认存在，真跑却拿不到读数只可能是量测自身坏了。
  // 这里必须失败：拿不到读数当成通过，正是本轮要消除的那类假绿。
  if (r.code !== 0) {
    cachedErr = new Error(
      `焦点绘制量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as ProbeReport;
  } catch {
    cachedErr = new Error(`量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

/** 每一界面每一主题都产出的停靠点。 */
function allStops(): { theme: string; surface: string; stop: Stop }[] {
  const out: { theme: string; surface: string; stop: Stop }[] = [];
  for (const theme of THEMES) {
    for (const surface of SURFACES) {
      const surfaceRun = report().themes[theme].surfaces[surface];
      for (const stop of surfaceRun.swept) out.push({ theme, surface, stop });
    }
  }
  return out;
}

/** 焦点到达时真实出现在屏幕上的那一圈：元素自己画的，或由兄弟/包裹层代画的。 */
function paintedRings(stop: Stop): Reading[] {
  return [stop.own, ...stop.gained].filter((r) => r.ring && r.outline && (r.outline.alpha ?? 0) > 0);
}

describe("§5.7 SC 2.4.7 焦点环的真实绘制取证", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实绘制量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("五个界面在两套主题下都真的量到了停靠点", () => {
    const r = report();
    expect(r.ok).toBe(true);
    for (const theme of THEMES) {
      for (const surface of SURFACES) {
        const s = r.themes[theme].surfaces[surface];
        // `ready` 为假意味着界面没打开成——那这一格量的是空气，不能算通过。
        expect(s.ready, `${theme}/${surface} 未能进入目标界面：${s.note}`).toBe(true);
        expect(s.swept.length, `${theme}/${surface} 没有产出任何停靠点读数`).toBeGreaterThan(3);
      }
    }
    // 文档态必须量到编辑器：审计最关心的那一面（编辑器）曾在早先草稿里因 FOCUSABLE
    // 漏掉 contenteditable 而静默缺席，sweep 依旧报「零缺失」。
    expect(r.themes.dark.surfaces.document.swept.some((s) => s.target.includes("cm-content"))).toBe(true);
  });

  maybe("主题确实被切换到位：断的是浏览器实际画出的那套，不是请求值", () => {
    for (const theme of THEMES) {
      for (const surface of SURFACES) {
        const a = report().themes[theme].surfaces[surface].appliedTheme;
        // `applyTheme` 是全仓库唯一写 `dataset.theme` 的地方（F-16），探针越过它直接写属性
        // 会被应用的 effect 静默还原；故此处断言的是「页面实际渲染的主题」。
        expect(a.painted, `${theme}/${surface} 实际渲染成 ${a.painted}（经 ${a.via}）`).toBe(theme);
      }
    }
  });

  maybe("每一站都有可见焦点指示：不只看聚焦元素自己那一圈", () => {
    // `indicator` 的定义是「焦点到达这一刻，文档里新出现了笔画」。这个口径是刻意的：
    // 静止态就带着的描边是装饰，不是指示器（探针据此与静止快照做差）。而「新出现的
    // 那一圈」可能画在别处——包裹层或兄弟节点——所以判据不能挂在 activeElement 上。
    const missing = allStops().filter(({ stop }) => !stop.indicator);
    expect(
      missing.map(({ theme, surface, stop }) => `${theme}/${surface}: ${stop.target}`),
      "焦点到达后文档里没有任何新笔画（=没有焦点指示器）",
    ).toEqual([]);
  });

  maybe("量到的每一站都真的是键盘焦点：:focus-visible 为真", () => {
    const falseVis = allStops().filter(({ stop }) => stop.focusVisible !== true);
    // Chromium 依「用户上一次怎么交互」推导 :focus-visible。真实 Tab 之后成立；若哪天
    // 不成立，说明量的是指针路径，整份报告的键盘焦点主张作废。
    expect(
      falseVis.map(({ theme, surface, stop }) => `${theme}/${surface}: ${stop.target}`),
      "存在 focusVisible 非真的停靠点：真实按键链断了，本轮读数不可采信",
    ).toEqual([]);
  });

  maybe("焦点环画出来就看得见：未被裁到看不见、未被视口切掉", () => {
    const clipped = allStops().flatMap(({ theme, surface, stop }) =>
      paintedRings(stop)
        .filter((r) => r.clipped || r.insideViewport < r.ringPoints)
        .map((r) => ({
          where: `${theme}/${surface} ${stop.target} → ${r.target ?? stop.target}`,
          clipper: r.clipper,
          clipEdge: `${r.insideClipEdge}/${r.ringPoints}`,
          viewport: `${r.insideViewport}/${r.ringPoints}`,
        })),
    );
    // 判据是绘制事实而非审美：六枚采样点落在环的中线上，任一点落在
    // `overflow: hidden|clip` 祖先或视口之外 ⇒ 那部分像素用户拿不到。
    // 可滚动的 overflow:auto|scroll 不计入裁切——用户能把那截墨滚回来。
    expect(clipped, "焦点环被裁切或切出视口").toEqual([]);
  });

  maybe("焦点环对紧邻底色达到 SC 1.4.11 的 3:1：用仓库唯一的对比度口径计算", () => {
    const low: string[] = [];
    for (const { theme, surface, stop } of allStops()) {
      for (const r of paintedRings(stop)) {
        if (!r.outline || !r.backdrop || r.outline.unparsed || !r.outline.hex || !r.backdrop.hex) continue;
        // 半透明的环按「环+底」的实底已归一（探针用渲染器自身换算，非本文件做算术），
        // 这里只处理确实有底色的实环；alpha 极低的环在上面已被 alpha>0 的门槛放行判断。
        if ((r.outline.alpha ?? 1) <= 0) continue;
        const ratio = contrastOf(r.outline.hex, r.backdrop.hex);
        expect(ratio, `${theme}/${surface} ${stop.target} 的环 ${r.outline.hex} 无可计算底色`).not.toBeNull();
        if (!contrastMeetsFloor(ratio!)) {
          low.push(`${theme}/${surface} ${stop.target} → ${r.target ?? stop.target}: ${r.outline.hex} 对 ${r.backdrop.hex}@${r.backdrop.from} = ${round2(ratio!)}`);
        }
      }
    }
    // 阈值不是这里挑的：SC 1.4.11 要求焦点指示这类非文本元素相对相邻色 ≥3:1，
    // 仓库把同一个数作为 AA_LARGE 导出（WCAG 把它列为大文本阈值，非文本的阈值同为 3:1）。
    expect(low, "焦点环对紧邻底色低于非文本对比底线").toEqual([]);
  });

  maybe("代画的两处间接焦点指示各自成立：编辑器与设置开关", () => {
    const r = report();
    for (const theme of THEMES) {
      // 焦点在 .cm-content（contenteditable，无 tabindex），环画在 .cm-editor 包裹层。
      const cm = r.themes[theme].surfaces.document.swept.find((s) => s.target.includes("cm-content"));
      expect(cm, `${theme}: 文档态没量到 .cm-content`).toBeTruthy();
      expect(cm!.own.ring, `${theme}: .cm-content 自己不该有环（环由包裹层代画）`).toBe(false);
      const editorRing = cm!.gained.find((g) => (g.target ?? "").includes("cm-editor"));
      expect(editorRing, `${theme}: .cm-editor 上没有出现环`).toBeTruthy();
      expect(editorRing!.ring).toBe(true);

      // 真正的 checkbox 是透明的，环画在可见的 .settings__toggle 上。
      const check = r.themes[theme].surfaces.settings.swept.find((s) => s.target === "input.settings__check");
      expect(check, `${theme}: 设置态没量到 settings__check`).toBeTruthy();
      const toggleRing = check!.gained.find((g) => (g.target ?? "").includes("settings__toggle"));
      expect(toggleRing, `${theme}: .settings__toggle 上没有出现环`).toBeTruthy();
      expect(toggleRing!.ring).toBe(true);
    }
  });

  maybe("R-17 代码块复制按钮：预览子树里那枚按钮真的画出键盘环", () => {
    // 这一格是《03》R-17 验收清单里「键盘 Tab 聚焦按钮时可见并有焦点环」那一条的取证。
    // 为什么不能只靠上面几条：按钮静止时 `opacity: 0`（preview.css），靠
    // `pre:focus-within` 才现形——它既不在菜单栏也不在状态栏，只有把预览真正挂载
    // （分栏模式）才会出现在焦点树里，所以探针必须有 preview 这一站。
    // 读的是 `revealed` 而不是 `swept`：现形挂在 120ms 的 opacity 过渡上，同步扫描读到
    // 的是过渡途中的值，而「环画出来了」与「用户看得见」恰恰在透明这件事上会分家。
    const r = report();
    for (const theme of THEMES) {
      const surface = r.themes[theme].surfaces.preview;
      expect(surface.ready, `${theme}: 分栏预览没挂载出复制按钮：${surface.note}`).toBe(true);
      const btn = surface.revealed.find((s) => s.target.includes("mditor-copy"));
      expect(btn, `${theme}: 焦点树里没有扫到 .mditor-copy（预览未渲染代码块？）`).toBeTruthy();
      expect(btn!.focusVisible, `${theme}: 复制按钮不是键盘焦点`).toBe(true);
      // 现形与画环是两件事：opacity 决定看不看得见，outline 决定焦点在哪。两者都要真。
      expect(btn!.opacityWhenFocused, `${theme}: 聚焦后按钮仍是透明的（:focus-within 未接住键盘）`).toBeGreaterThan(0.9);
      expect(btn!.ring, `${theme}: 复制按钮聚焦后没有描边`).toBe(true);
      expect(btn!.clipped, `${theme}: 复制按钮的环被祖先裁切（${btn!.clipper}）`).toBe(false);
      expect(btn!.insideViewport, `${theme}: 复制按钮的环有采样点被视口切掉`).toBe(btn!.ringPoints);
    }
  });

  maybe("负对照：抹掉 ring 声明后指示器归零，证明量的是这套声明", () => {
    const c = report().control;
    // 对照先照常用真 Tab 量一遍（有环），再注入 `outline: none / box-shadow: none`，
    // 然后重新量。若抹掉声明后环还在，那量到的就不是这套特性，整套绿证作废。
    expect(c.swept.filter((s) => s.indicator).length, "对照基线本身没量到环，注入无从反证").toBeGreaterThan(0);
    const survivors = c.afterKill.swept.filter((s) => s.indicator);
    expect(
      survivors.map((s) => s.target),
      "抹掉 outline/box-shadow 后仍有指示器：探针测的并非这些声明",
    ).toEqual([]);
  });
});

/**
 * SC 1.4.11 的对比底线。数值直接取自 contrastModel 导出的 AA_LARGE（3），
 * 而非在本文件写死 3:1——避免同一个阈值在仓库里出现两个互不知情的副本。
 */
function contrastMeetsFloor(ratio: number): boolean {
  return ratio >= AA_LARGE;
}
