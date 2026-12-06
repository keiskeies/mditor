/**
 * M5 perf gate (§7.5: 「输入 P95 ≤ 30 ms」) and the module boundary red line
 * (§7.5: the editor chunk must never statically pull the heavy preview renderer;
 * the live decoration engine must stay view-free and unit-testable).
 *
 * (a) hot path at scale: the real collect+build pipeline over the product's
 *     working window (viewport ±50 lines) on an 8 万字符文档 — this is what a
 *     keystroke actually costs in Live.
 * (b) full pipeline: a real EditorView.dispatch through the ViewPlugin.
 * (c) boundary: structural guards over the sources via vite `?raw`.
 */
import { describe, expect, it } from "vitest";
import { EditorView, Decoration } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { createState, applyMode } from "../src/editor/kernel";
import { collectLiveDecorations, liveRange } from "../src/editor/decorations/collect";
import type { DecoSpec, LiveContext } from "../src/editor/decorations/spec";

function sampleDoc(targetChars: number): string {
  const blocks: ((i: number) => string)[] = [
    (i) => `## 小节 ${i}\n`,
    (i) => `正文 **粗体${i}** 与 *斜体* 以及 \`inline code\`，还有 [链接${i}](https://example.com/${i}) 和 ![图${i}](img/p${i}.png)。\n`,
    (i) => `- [ ] 待办 ${i}\n- [x] 已办 ${i}\n  1. 子项 ${i}\n`,
    (i) => `> 引用 ${i} 第一行\n> 引用 ${i} 第二行\n`,
    (i) => "```js\nfunction f" + i + "() { return " + i + "; }\n```\n",
    () => `| 列一 | 列二 |\n| --- | --- |\n| a1 | b1 |\n`,
    () => "---\n",
  ];
  const parts: string[] = [];
  let size = 0;
  let i = 0;
  while (size < targetChars) {
    const b = (blocks[i % blocks.length] as (n: number) => string)(i);
    parts.push(b, "\n");
    size += b.length + 1;
    i++;
  }
  return parts.join("");
}

function buildSpecs(specs: DecoSpec[]): number {
  const built = [];
  for (const s of specs) {
    if (s.op === "mark") built.push(Decoration.mark({ class: s.cls }).range(s.from, s.to));
    else if (s.op === "hide") built.push(Decoration.replace({}).range(s.from, s.to));
    else if (s.op === "line") built.push(Decoration.line({ class: s.cls }).range(s.from, s.from));
    else if (s.op === "widget-replace") built.push(Decoration.replace({}).range(s.from, s.to));
    else built.push(Decoration.widget({ widget: { enter: () => false, eq: () => true, updateDOM: () => false, toDOM: () => document.createElement("span") } as never, side: 1 }).range(s.pos));
  }
  built.sort((a, b) => a.from - b.from || b.to - a.to);
  return Decoration.set(built, true).size;
}

describe("m5 perf: 输入延迟（§7.5 typing P95 ≤ 30 ms）", () => {
  it("(a) 8 万字符文档：keystroke 热路径（视口±50 行 collect+build）P95 ≤ 30ms", () => {
    const doc = sampleDoc(80_000);
    expect(doc.length).toBeGreaterThanOrEqual(80_000);
    let state = createState({
      doc,
      mode: "live",
      live: { markers: "dim", docDir: "D:/docs" },
      wordWrap: false,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: false,
    });
    ensureSyntaxTree(state, state.doc.length, 5000);

    // Warm-up pass (not measured). §7.5's budget is about *steady-state* input
    // latency, and a cold V8 has to JIT-compile the collector, the tree query and
    // the Decoration builders first. Without this the first samples are 3-5x the
    // steady cost, so the P95 sampled whichever files vitest happened to run
    // concurrently in this worker — a flaky gate is worse than no gate.
    for (let w = 0; w < 40; w++) {
      const pos = state.doc.line(Math.min(200 + w, state.doc.lines)).from;
      state = state.update({ changes: { from: pos, insert: "x" }, selection: { anchor: pos + 1 } }).state;
      state = state.update({ changes: { from: pos, to: pos + 1, insert: "" } }).state;
      ensureSyntaxTree(state, state.doc.length, 5000);
      const a = state.selection.main.head;
      const r = liveRange(state, state.doc.lineAt(a).from, state.doc.lineAt(a).from + 400);
      buildSpecs(collectLiveDecorations({ state, from: r.from, to: r.to, markers: "dim", revealed: new Set() }));
    }

    const times: number[] = [];
    const keystrokes = 150;
    for (let k = 0; k < keystrokes; k++) {
      const t0 = performance.now();
      const lineNo = 200 + (k % 200); // 打字发生在一个滚动的视口里
      const pos = state.doc.line(Math.min(lineNo, state.doc.lines)).from;
      state = state.update({ changes: { from: pos, insert: k % 2 ? "x" : "" }, selection: { anchor: pos + (k % 2 ? 1 : 0) } }).state;
      if (k % 2 === 1) state = state.update({ changes: { from: pos, to: pos + 1, insert: "" } }).state;
      ensureSyntaxTree(state, state.doc.length, 5000);
      // 产品路径：EditorView.viewport ± 50 行缓冲
      const anchor = state.selection.main.head;
      const vpFrom = state.doc.lineAt(anchor).from;
      const r = liveRange(state, vpFrom, vpFrom + 400);
      const ctx: LiveContext = { state, from: r.from, to: r.to, markers: "dim", revealed: new Set([state.doc.lineAt(anchor).number]) };
      buildSpecs(collectLiveDecorations(ctx));
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] as number;
    console.log(
      `live keystroke P50=${(times[Math.floor(times.length / 2)] as number).toFixed(2)}ms P95=${p95.toFixed(2)}ms max=${times[times.length - 1] as number}ms doc=${doc.length} chars / ${state.doc.lines} lines`,
    );
    expect(p95).toBeLessThanOrEqual(30);
  });

  it("(b) 完整 dispatch 管线（ViewPlugin + 渲染调度）P95 ≤ 30ms", () => {
    const doc = sampleDoc(4_000); // jsdom 无布局 => viewport 是全档；用安装尺寸测全管线
    const view = new EditorView({
      state: createState({
        doc,
        mode: "live",
        live: { markers: "dim", docDir: "D:/docs", assetUrl: (p) => `asset:///${p}` },
        wordWrap: false,
        fontSize: 14,
        lineHeight: 1.5,
        lineNumbers: false,
      }),
      parent: document.createElement("div"),
    });
    const times: number[] = [];
    try {
      for (let k = 0; k < 60; k++) {
        const pos = view.state.doc.line(Math.min(20 + k, view.state.doc.lines)).from;
        const t0 = performance.now();
        view.dispatch({ changes: { from: pos, insert: "字" }, selection: { anchor: pos + 1 } });
        view.dispatch({ changes: { from: pos, to: pos + 1, insert: "" } });
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const p95 = times[Math.floor(times.length * 0.95)] as number;
      console.log(`live full-dispatch P95=${p95.toFixed(2)}ms max=${(times[times.length - 1] as number).toFixed(2)}ms`);
      expect(p95).toBeLessThanOrEqual(30);
      // mode switch budget (§7.5 ≤150ms): compartment swap on the real view
      const t1 = performance.now();
      applyMode(view, "source");
      applyMode(view, "live", { markers: "hide", docDir: "D:/docs" });
      const switchMs = performance.now() - t1;
      console.log(`live mode round-trip=${switchMs.toFixed(2)}ms`);
      expect(switchMs).toBeLessThanOrEqual(150);
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });
});

describe("m5 boundary: §7.5 模块红线", () => {
  const editorRaw = import.meta.glob("../src/editor/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("src/editor/** 只允许两条 preview 缝（lazy 动态导入 / blocks 纯分块）", () => {
    // M4 established seams: `preview/lazy.js` contains only dynamic imports, so
    // source mode never pays for the heavy chunk; `blocks.js` is a zero-import
    // leaf shared with the outline (FR-nav-01); `import type` is erased.
    // Everything else — pipeline, renderer, widgets — must stay out of the
    // editor chunk, and the live decoration engine especially so.
    const ALLOWED = /(?:preview\/lazy|preview\/blocks)/;
    const offenders: string[] = [];
    const paths = Object.keys(editorRaw);
    expect(paths.length).toBeGreaterThanOrEqual(20);
    for (const [p, text] of Object.entries(editorRaw)) {
      const stripped = text
        .split("\n")
        .filter((line) => !/^\s*import type\b/.test(line))
        .join("\n");
      const refs = stripped.match(/from\s+"[^"]*preview\/[^"]*"/g) ?? [];
      for (const r of refs) {
        if (!ALLOWED.test(r)) offenders.push(`${p}: ${r}`);
      }
    }
    expect(offenders, `editor reached the preview chunk: ${offenders.join(", ")}`).toEqual([]);
  });

  it("装饰决策层（decorations/*）不依赖 CodeMirror view 包（纯可测）", () => {
    const deco = Object.entries(editorRaw).filter(([p]) => p.includes("decorations/"));
    expect(deco.length).toBe(9);
    for (const [p, text] of deco) {
      expect(/@codemirror\/view/.test(text), p).toBe(false);
    }
  });
});
