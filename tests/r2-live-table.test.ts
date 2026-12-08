/**
 * 《03》 R-10 (§5.10) — 表格被一条静态底色横切，hover 名不副实。
 *
 * 症状（用户语言）：表格每一行都铺着一层底色，鼠标没碰它也是亮的 ——《00》 §6.4:496
 * 要的是「单元格按 monospace 对齐 + 分隔行淡化 + hover 行列高亮」，hover 高亮是
 * hover 时才有的 affordance，不是 block 的静态属性。修复把静态铺底删掉，换成
 * 首末行各一条 1px --border 线（§5.10），行高亮改由 hoverLinePlugin 跟随指针。
 *
 * 本文件分两半钉住：
 *  A. 装饰规格层（m5-live 的 harness）：first/delim/last 令牌逐行落位；分隔行恰好
 *     也是边缘行时令牌必须叠加而不是互斥；md-live-table 行装饰不再携带任何背景
 *     （无 attrs、无静态规则）；`md-live-table-hover` 绝不从 decorateTable 流出 ——
 *     它是 pointer 插件独有的。
 *  B. pointer 层：挂真实的 createState + livePreviewExtension，在 jsdom 里向
 *     contentDOM 派发带 clientY 的 pointermove，钉住「落点行获得 hover 类、换行则
 *     类跟着走、移出即移除（§5.10）」「同一次停留内不重复派发（行号未变直接
 *     return）」「绝不允许点完留在某个状态上」的触摸裁决。
 *
 * css: false（vitest.config）——断言只走类名令牌与源文件文本，不读计算样式。
 * jsdom 没有真实布局：CM 量到 .cm-line 矩形恒为 0，第二次测量起行块高度全塌、
 * posAtCoords 的 Y→行映射崩坏（probe 实测）。B 半部分把行矩形钉成 tests/setup.ts
 * 伪造矩形自报的高度，再等空事务把高度估算收敛、每次发送前从 view.posAtCoords
 * 反扫目标行的 Y —— 坐标永远由 view 自己给出，测试里没有行数×行高这类魔数。
 *
 * 解析器事实（如实记录，不迁就实现注释）：tables.ts 注释说「`| --- |` 在第一行是
 * 合法 GFM」，但本仓库锁定的 lezer GFM 把单行表和分隔行打头的两行表都解析成
 * Paragraph —— 「单行表同时拿到 first+last」这条路径今天不可达。分隔行叠加边缘
 * 令牌的加法路径由「表头 + 分隔行」两行表在 last 边缘证明；若解析器升级后开始
 * 产出这种 Table，degenerate 用例会失败并把这件事喊出来。
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { ensureSyntaxTree } from "@codemirror/language";
import { collectLiveDecorations } from "../src/editor/decorations/collect";
import type { DecoSpec, LiveContext } from "../src/editor/decorations/spec";
import { createState } from "../src/editor/kernel";

type LineSpec = Extract<DecoSpec, { op: "line" }>;

// 经变量传路径：Vite 会把字面量 `new URL("…", import.meta.url)` 改写成 http 资源
// URL，fileURLToPath 随即拒绝（p0-color-contract 的 read 先例）。
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const LIVE_PREVIEW_SRC = read("../src/editor/livePreview.ts");

const THREE_LINE = "| 列一 | 列二 |\n| --- | --- |\n| 1 | 2 |\n";
const TWO_LINE = "| a | b |\n| --- | --- |\n";

function tableLineSpecs(doc: string): { specs: LineSpec[]; all: DecoSpec[]; ctx: LiveContext } {
  // 与 m5-live 同一套 harness：产品真实的 markdown 配置 + 全量树。
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, codeLanguages: languages })],
  });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  expect(tree, "parser must produce a full tree").not.toBeNull();
  const ctx: LiveContext = { state, from: 0, to: state.doc.length, markers: "dim", revealed: new Set<number>() };
  const all = collectLiveDecorations(ctx, tree!);
  const specs = all.filter((s): s is LineSpec => s.op === "line" && s.cls.split(" ").includes("md-live-table"));
  return { specs, all, ctx };
}

const tokens = (cls: string) => cls.split(" ").sort();
const atLine = (specs: LineSpec[], ctx: LiveContext, lineNo: number) => {
  const lineFrom = ctx.state.doc.line(lineNo).from;
  const hits = specs.filter((s) => s.from === lineFrom);
  expect(hits, `line ${lineNo} must carry a table line decoration`).toHaveLength(1);
  return hits[0]!;
};

describe("R-10 A：装饰规格层 —— 首末行边框令牌 + 静态底色清零", () => {
  it("三行表：first 只在首行、delim 只在分隔行、last 只在末行", () => {
    const { specs, all, ctx } = tableLineSpecs(THREE_LINE);
    expect(specs).toHaveLength(3);
    expect(tokens(atLine(specs, ctx, 1).cls)).toEqual(["md-live-table", "md-live-table-first"]);
    expect(tokens(atLine(specs, ctx, 2).cls)).toEqual(["md-live-table", "md-live-table-delim"]);
    expect(tokens(atLine(specs, ctx, 3).cls)).toEqual(["md-live-table", "md-live-table-last"]);
    // hover 令牌是 hoverLinePlugin 独有的，装饰收集不许顺手 emit（§5.10：
    // hover 是 pointer 事件的结果，不是解析结果）
    expect(all.some((s) => "cls" in s && s.cls.includes("md-live-table-hover"))).toBe(false);
  });

  it("分隔行恰好是末行时，delim 与 last 令牌叠加而不是互斥", () => {
    // 「表头 + 分隔行」两行表（GFM 合法的最小表）：第 2 行既是分隔行又是边缘行。
    // tables.ts 的 edge 拼接是加法，这里钉的就是它真的加了法。
    const { specs, ctx } = tableLineSpecs(TWO_LINE);
    expect(specs).toHaveLength(2);
    expect(tokens(atLine(specs, ctx, 1).cls)).toEqual(["md-live-table", "md-live-table-first"]);
    expect(tokens(atLine(specs, ctx, 2).cls)).toEqual([
      "md-live-table",
      "md-live-table-delim",
      "md-live-table-last",
    ]);
  });

  it("单行表 / 分隔行打头的表在当前 lezer 里根本不是 Table —— 如实记录", () => {
    // tables.ts 声称「`| --- |` on line 1 is legal GFM」并由此推出单行表拿两个
    // 边缘令牌；cmark 风格解析器（本仓库所用 lezer GFM）不接受无表头的表，两种
    // degenerate 形状都退化为 Paragraph。加法保证由 last 边缘用例证明；此用例是
    // 解析器行为的哨兵 —— 若将来某天它开始产出 Table，这里会失败并迫使补上
    // 单行表双令牌的断言。
    for (const doc of ["| --- |\n", "| --- |\n| 1 |\n"]) {
      const state = EditorState.create({
        doc,
        extensions: [markdown({ base: markdownLanguage, codeLanguages: languages })],
      });
      const tree = ensureSyntaxTree(state, state.doc.length, 5000);
      expect(tree).not.toBeNull();
      expect(tree!.topNode.getChild("Table"), JSON.stringify(doc)).toBeNull();
    }
  });

  it("静态底色已死：行装饰不带 attrs，主题不再给裸 .cm-line.md-live-table 铺背景", () => {
    const { specs, ctx } = tableLineSpecs(THREE_LINE);
    for (const no of [1, 2, 3]) {
      // §5.10 修复后 hover 只能来自 pointer 事件 —— 行装饰若不携带任何内联样式，
      // 「没碰也是亮的」就没有第二条通路。
      expect(atLine(specs, ctx, no).attrs, `line ${no}`).toBeUndefined();
    }
    // 主题的原始文本是 css:false 下唯一的证人（p0-color-contract 先例）。
    // 1) 静态铺底的选择器整个消失 —— first/last/delim/hover 都是它的派生令牌，
    //    裸串 `".cm-line.md-live-table"` 后紧跟引号只可能来自静态规则本身。
    expect(LIVE_PREVIEW_SRC).not.toMatch(/"\.cm-line\.md-live-table"\s*:/);
    // 2) §5.10「block 首末行各加一条 1px --border 线」——线在 theme 里真实存在，
    //    用的还是既有令牌（裁决：不新增第二个数）。
    expect(LIVE_PREVIEW_SRC).toMatch(/"\.cm-line\.md-live-table-first":\s*\{\s*borderTop:\s*"1px solid var\(--border/);
    expect(LIVE_PREVIEW_SRC).toMatch(/"\.cm-line\.md-live-table-last":\s*\{\s*borderBottom:\s*"1px solid var\(--border/);
    // 3) 分隔行淡化保留；hover 底色走 --bg-hover，且背景只出现在 hover 规则上。
    expect(LIVE_PREVIEW_SRC).toMatch(/"\.cm-line\.md-live-table-delim":\s*\{\s*opacity:/);
    expect(LIVE_PREVIEW_SRC).toMatch(/"\.cm-line\.md-live-table-hover":\s*\{\s*background:\s*"var\(--bg-hover/);
    const tableRules = LIVE_PREVIEW_SRC.split("\n").filter((l) => l.includes(".cm-line.md-live-table"));
    const withBackground = tableRules.filter((l) => l.includes("background"));
    expect(withBackground.map((l) => l.trim())).toEqual([
      expect.stringContaining(".cm-line.md-live-table-hover"),
    ]);
    // 4) 需求原话住在样式旁边（R-10 的判据是「规格与实现同一处」，不是注释里转述一遍）
    expect(LIVE_PREVIEW_SRC).toContain("单元格按 monospace 对齐 + 分隔行淡化 + hover 行列高亮");
  });
});

/* ------------------------------------------------------------------ */
/* B. pointer 层：真实插件 + jsdom 内派发 pointermove                     */
/* ------------------------------------------------------------------ */

// 表体在第 3–5 行（同 m5-live 的 SAMPLE：前后空行包夹，保证 lezer 产出 Table）。
// 末尾再放第二张表：边缘类必须**每张表各一处**，不是全文首末各一处 —— 装饰器按
// Table 节点遍历，这一点只有挂起来数得出来（A 半按 doc 分例，证不了多表）。
const POINTER_DOC = [
  "前段",
  "",
  "| 列一 | 列二 |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "后段",
  "",
  "| 列三 | 列四 |",
  "| :-: | :-: |",
  "| 3 | 4 |",
].join("\n");
const ROW_HEAD_TEXT = "| 列一 | 列二 |";
const ROW_DELIM_TEXT = "| --- | --- |";
const ROW_BODY_TEXT = "| 1 | 2 |";

const views: EditorView[] = [];

/** Per-view dispatch tally: the plugin's repaint is an empty transaction, so a
 *  dispatch counter is the cheap signal for "this move cost a repaint". */
const tallies = new WeakMap<EditorView, { n: number }>();

function mountLive(doc: string): EditorView {
  const view = new EditorView({
    state: createState({ doc, mode: "live", live: {}, wordWrap: false, fontSize: 14, lineHeight: 1.5, lineNumbers: false }),
    parent: document.body,
  });
  views.push(view);
  const tally = { n: 0 };
  tallies.set(view, tally);
  const real = view.dispatch.bind(view);
  (view as unknown as { dispatch: (...a: unknown[]) => void }).dispatch = (...a: unknown[]) => {
    tally.n++;
    return real(...(a as never[]));
  };
  view.requestMeasure();
  return view;
}

async function frames(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
  await new Promise((r) => setTimeout(r, 0));
}

/**
 * jsdom 的事实（probe 实测）：行块高度来自 CM 对子元素 getBoundingClientRect 的
 * 读取，而 jsdom 里 .cm-line 的矩形恒为 0 —— 第二个测量周期起所有行块塌成高度
 * 0，posAtCoords 的 Y→行映射随之崩坏。把每个 .cm-line 的矩形钉成 setup.ts 的
 * Range 伪造矩形所报告的高度（同一个数，不是新发明的行高），测量层从此稳定；
 * 首个空事务会让 CM 的高度估算收敛到这个值（probe：14px 估算 → 伪矩形高度），
 * 所以坐标必须在那之后再向 view 现取 —— 见 pointerReady。
 */
const LINE_H = document.createRange().getBoundingClientRect().height;

function pinLineRects(view: EditorView): void {
  for (const el of view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")) {
    if (!Object.prototype.hasOwnProperty.call(el, "getBoundingClientRect")) {
      const rect = new DOMRect(0, 0, 100, LINE_H);
      el.getBoundingClientRect = () => rect;
    }
  }
}

/**
 * jsdom 的 contentDOM 矩形恒为全零，onPointerMove 的 inside 门会拒绝一切事件。
 * 桩成罩住正文的矩形：宽高只是「文本列存在且非零」的声明，取 view 实测的
 * contentHeight 与视口宽度，不预设任何行高行数。
 */
function stubContentRect(view: EditorView): DOMRect {
  const rect = new DOMRect(0, 0, window.innerWidth, Math.max(1, view.contentHeight));
  view.contentDOM.getBoundingClientRect = () => rect;
  return rect;
}

/**
 * 目标行的 clientY：在内容高度内逐像素反扫 posAtCoords，取第一个真正落进该行的
 * Y。每次发送前现扫 —— 坐标映射只在视图彻底落定后才是真值，写死的 Y 会静默指到
 * 别的行。
 */
function yForLine(view: EditorView, lineNo: number): number {
  const h = Math.max(1, view.contentHeight);
  for (let y = 0; y <= h; y++) {
    const pos = view.posAtCoords({ x: 0, y }, false);
    if (pos != null && view.state.doc.lineAt(pos).number === lineNo) return y;
  }
  throw new Error(`posAtCoords scan found no y mapping to line ${lineNo} (contentHeight=${h})`);
}

/**
 * 让坐标系进入可用状态：钉行矩形 → 桩正文矩形 → 空事务逼出首次高度收敛 →
 * 等它落定。自检：反扫出的 Y 必须真的映射回目标行，且过几帧后仍成立（映射若还
 * 在漂移，这里就失败，而不是让 hover 静默落在隔壁行上）。
 */
async function pointerReady(view: EditorView, checkLine = 4): Promise<void> {
  pinLineRects(view);
  stubContentRect(view);
  await frames(8);
  view.dispatch({}); // 触发一次完整测量：高度估算从 CSS 值收敛到伪矩形高度
  await frames(8);
  pinLineRects(view); // 收敛重绘可能换掉行元素，补钉
  const y = yForLine(view, checkLine);
  await frames(2);
  expect(yForLine(view, checkLine), "坐标映射必须已落定").toBe(y);
}

function sendPointer(view: EditorView, clientX: number, clientY: number, pointerType = "mouse"): void {
  view.contentDOM.dispatchEvent(
    new PointerEvent("pointermove", { clientX, clientY, pointerType, bubbles: true, cancelable: true }),
  );
}

/** 把指针移到第 lineNo 行：钉矩形补桩 + 现扫 Y + 发送，一步到位 */
function moveToLine(view: EditorView, lineNo: number, pointerType = "mouse"): number {
  pinLineRects(view);
  stubContentRect(view);
  const y = yForLine(view, lineNo);
  sendPointer(view, 10, y, pointerType);
  return y;
}

const hoverLines = (view: EditorView) => Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-line.md-live-table-hover"));

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  document.body.innerHTML = "";
});

describe("R-10 B：hover 跟随指针，移出即移除", () => {
  it("pointermove 落在分隔行 → 该行拿到 hover 类，且全页只有这一行", async () => {
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    moveToLine(view, 4);
    await frames(3); // 插件自己的 rAF resolve + 空事务微任务重绘都在这几帧里跑完
    const hovers = hoverLines(view);
    expect(hovers).toHaveLength(1);
    expect(hovers[0]!.textContent).toBe(ROW_DELIM_TEXT);
  });

  it("移到另一行 → 类跟着走，旧行卸下", async () => {
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    moveToLine(view, 3); // 表头
    await frames(3);
    expect(hoverLines(view)[0]?.textContent).toBe(ROW_HEAD_TEXT);
    moveToLine(view, 5); // 数据行
    await frames(3);
    const hovers = hoverLines(view);
    expect(hovers).toHaveLength(1);
    expect(hovers[0]!.textContent).toBe(ROW_BODY_TEXT);
  });

  it("§5.10「行号未变直接 return」：同 Y 的第二次移动不再排帧", async () => {
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    const yNew = moveToLine(view, 5); // 先让插件停在第 5 行
    await frames(8);
    expect(hoverLines(view)[0]?.textContent).toBe(ROW_BODY_TEXT);

    // rAF 计数必须在「派发事件的那个同步任务」里读：CodeMirror 自己的 rAF 帧间
    // 活动会污染异步计数（probe 实测），而同步窗口内新事件排了多少帧才是 gate 1
    // 的裁决现场。
    const realRaf = window.requestAnimationFrame;
    let n = 0;
    const spy = (cb: FrameRequestCallback): number => {
      n++;
      return realRaf(cb);
    };
    pinLineRects(view);
    stubContentRect(view);
    const yOther = yForLine(view, 3);
    expect(yOther).not.toBe(yNew);
    window.requestAnimationFrame = spy;
    sendPointer(view, 10, yOther); // 新 Y → 必须排帧（对照）
    const deltaNewY = n;
    window.requestAnimationFrame = realRaf;
    await frames(8);

    window.requestAnimationFrame = spy;
    n = 0;
    sendPointer(view, 10, yOther); // 已处理过的同一 Y → gate 1 直接 return
    const deltaSameY = n;
    window.requestAnimationFrame = realRaf;
    await frames(3);

    expect(deltaNewY).toBeGreaterThanOrEqual(1);
    expect(deltaSameY).toBe(0);
    expect(hoverLines(view)[0]?.textContent).toBe(ROW_HEAD_TEXT); // 停在第 3 行
  });

  it("移出正文区 / 移到非表格行 / pointerleave → hover 即除，不留残影", async () => {
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    moveToLine(view, 4);
    await frames(3);
    expect(hoverLines(view)).toHaveLength(1);

    const rect = stubContentRect(view);
    sendPointer(view, 10, rect.bottom + 1); // 纵向出界 = 指针离开文本列
    await frames(3);
    expect(hoverLines(view)).toHaveLength(0);

    moveToLine(view, 4);
    await frames(3);
    expect(hoverLines(view)).toHaveLength(1);

    moveToLine(view, 7); // 「后段」——不是表行，§5.10 只认表行
    await frames(3);
    expect(hoverLines(view)).toHaveLength(0);

    moveToLine(view, 4);
    await frames(3);
    expect(hoverLines(view)).toHaveLength(1);

    const tally = tallies.get(view)!;
    tally.n = 0;
    view.contentDOM.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await frames(3);
    expect(hoverLines(view)).toHaveLength(0); // 「绝不允许点完留在某个状态上」的鼠标版
    expect(tally.n, "清除只该花掉那一次重绘事务").toBe(1);
  });

  it("触摸不点亮：pointerType ≠ mouse 的 move 被整体忽略", async () => {
    // §5.10 步骤 4 的裁决 —— 触屏没有常驻指针，落下的底色会永远悬在任意文字上。
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    // 与 mouse 用例完全相同的坐标（上面证明过它能点亮），走 touch 通道必须不点亮。
    const tally = tallies.get(view)!;
    tally.n = 0;
    const y = moveToLine(view, 4, "touch");
    await frames(3);
    expect(hoverLines(view)).toHaveLength(0);
    expect(y).toBeGreaterThan(0);
    // 忽略发生在事件入口：连一次重绘都不该有（不只是「看不出区别」）。
    expect(tally.n).toBe(0);
  });

  it("边缘类每张表各一处，且 hover 从不改动文档字节与光标", async () => {
    const view = mountLive(POINTER_DOC);
    await pointerReady(view);
    // 两张表 ⇒ 两个 first、两个 last，按行号点数（A 半按单表分例，证不了多表计数）。
    const lineOf = (el: Element) => view.state.doc.lineAt(view.posAtDOM(el, 0)).number;
    expect(Array.from(view.dom.querySelectorAll(".cm-line.md-live-table-first")).map(lineOf)).toEqual([3, 9]);
    expect(Array.from(view.dom.querySelectorAll(".cm-line.md-live-table-last")).map(lineOf)).toEqual([5, 11]);

    const docBefore = view.state.doc.toString();
    const selBefore = view.state.selection.main.head;
    moveToLine(view, 4);
    await frames(3);
    expect(hoverLines(view)).toHaveLength(1);
    expect(view.state.doc.toString()).toBe(docBefore);
    expect(view.state.selection.main.head).toBe(selBefore);
  });
});
