/**
 * M5 gate §9: 「每元素类型装饰单测」.
 *
 * These run against the *real* markdown parser configuration the editor kernel
 * installs (`markdown({base: markdownLanguage, codeLanguages: languages})`), so
 * the node names the decoration modules key on are the ones the product uses —
 * this file is also the regression guard against a parser upgrade renaming them.
 */
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { ensureSyntaxTree } from "@codemirror/language";
import { collectLiveDecorations, liveRange, VIEWPORT_BUFFER_LINES } from "../src/editor/decorations/collect";
import type { DecoSpec, LiveContext, MarkerMode } from "../src/editor/decorations/spec";
import { resolveImageSrc } from "../src/editor/decorations/images";
import { parseTaskMarker, taskToggleChange } from "../src/editor/decorations/tasks";

type MarkSpec = Extract<DecoSpec, { op: "mark" }>;
type LineSpec = Extract<DecoSpec, { op: "line" }>;
type ReplaceSpec = Extract<DecoSpec, { op: "widget-replace" }>;
type AfterSpec = Extract<DecoSpec, { op: "widget-after" }>;

const SAMPLE = [
  "# 标题一",
  "",
  "正文 **粗** *斜* ~~删~~ `码` [链接](https://e.com/a) ![图](img.png)",
  "",
  "- [ ] 未完成任务",
  "- [x] 已完成任务",
  "  1. 有序",
  "",
  "> 引用行一",
  "> 引用行二",
  "",
  "```js",
  "let x = 1;",
  "```",
  "",
  "| 列一 | 列二 |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "---",
  "",
  "<div>原始 HTML</div>",
].join("\n");

function makeCtx(doc: string, opts: { markers?: MarkerMode; caretAt?: number; docDir?: string } = {}): LiveContext {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, codeLanguages: languages })],
  });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  expect(tree, "parser must produce a full tree for the sample").not.toBeNull();
  const revealed = new Set<number>(opts.caretAt === undefined ? [] : [state.doc.lineAt(opts.caretAt).number]);
  return {
    state,
    from: 0,
    to: state.doc.length,
    markers: opts.markers ?? "dim",
    revealed,
    docDir: opts.docDir,
    assetUrl: opts.docDir ? (p) => `asset://localhost/${p}` : undefined,
  };
}

function collect(doc: string, opts: Parameters<typeof makeCtx>[1] = {}): { specs: DecoSpec[]; ctx: LiveContext } {
  const ctx = makeCtx(doc, opts);
  return { specs: collectLiveDecorations(ctx, ensureSyntaxTree(ctx.state, ctx.state.doc.length, 5000)!), ctx };
}

const first = <T>(arr: T[]): T => {
  expect(arr.length).toBeGreaterThan(0);
  return arr[0] as T;
};
const clsWith = (specs: DecoSpec[], cls: string): MarkSpec[] => specs.filter((s): s is MarkSpec => s.op === "mark" && s.cls === cls);
const linesWith = (specs: DecoSpec[], cls: string): LineSpec[] =>
  specs.filter((s): s is LineSpec => s.op === "line" && s.cls.split(" ").includes(cls));
const hidden = (specs: DecoSpec[]) => specs.filter((s): s is Extract<DecoSpec, { op: "hide" }> => s.op === "hide");
const hiddenText = (ctx: LiveContext, specs: DecoSpec[]) => hidden(specs).map((s) => ctx.state.doc.sliceString(s.from, s.to));
const taskWidgets = (specs: DecoSpec[]): ReplaceSpec[] =>
  specs.filter((s): s is ReplaceSpec => s.op === "widget-replace" && s.widget.kind === "task");
const imageWidgets = (specs: DecoSpec[]): AfterSpec[] =>
  specs.filter((s): s is AfterSpec => s.op === "widget-after" && s.widget.kind === "image");
const spanText = (ctx: LiveContext, s: MarkSpec | ReplaceSpec) => ctx.state.doc.sliceString(s.from, s.to);

describe("m5 live: 标题（§6.4 row 1）", () => {
  it("字号按级别挂到行上，# 标记淡化", () => {
    const { specs, ctx } = collect(SAMPLE);
    const h1 = linesWith(specs, "md-live-h1");
    expect(h1.length).toBe(1);
    expect(ctx.state.doc.lineAt(first(h1).from).number).toBe(1);
    expect(first(h1).cls).toContain("md-live-h md-live-h1");
    const marks = clsWith(specs, "md-live-mark").filter((m) => spanText(ctx, m) === "#");
    expect(marks.length).toBe(1);
    expect(hidden(specs)).toHaveLength(0); // dim mode hides nothing
  });

  it("hide 模式只把 # 从显示上移除，文本缓冲不变", () => {
    const { specs, ctx } = collect(SAMPLE, { markers: "hide" });
    expect(hiddenText(ctx, specs)).toContain("#");
    expect(ctx.state.doc.line(1).text).toBe("# 标题一");
  });
});

describe("m5 live: 强调族与行内码（§6.4 row 2）", () => {
  it("内容类 + 成对标记类齐全", () => {
    const { specs, ctx } = collect(SAMPLE);
    for (const cls of ["md-live-strong", "md-live-em", "md-live-strike", "md-live-code"]) {
      expect(clsWith(specs, cls), cls).toHaveLength(1);
    }
    expect(spanText(ctx, first(clsWith(specs, "md-live-strong")))).toBe("**粗**");
    expect(clsWith(specs, "md-live-strong-mark").map((m) => spanText(ctx, m))).toEqual(["**", "**"]);
    expect(clsWith(specs, "md-live-code-mark").map((m) => spanText(ctx, m))).toEqual(["`", "`"]);
  });

  it("hide 模式隐藏成对标记，不隐藏内容", () => {
    const { specs, ctx } = collect(SAMPLE, { markers: "hide" });
    const hiddenSet = new Set(hiddenText(ctx, specs));
    for (const marker of ["**", "*", "~~", "`"]) expect(hiddenSet.has(marker), marker).toBe(true);
    for (const content of ["粗", "斜", "删", "码"]) expect(hiddenSet.has(content), content).toBe(false);
  });
});

describe("m5 live: 链接与图片（§6.4 rows 8–9）", () => {
  it("标签保留、括号与 URL 淡化、hover 带 title", () => {
    const { specs, ctx } = collect(SAMPLE);
    expect(clsWith(specs, "md-live-link").map((m) => spanText(ctx, m))).toEqual(["链接"]);
    const span = first(clsWith(specs, "md-live-link-span"));
    expect(span.attrs?.title).toBe("https://e.com/a");
    expect(clsWith(specs, "md-live-url").map((m) => spanText(ctx, m))).toEqual(["https://e.com/a"]);
    const marks = clsWith(specs, "md-live-mark").map((m) => spanText(ctx, m));
    expect(marks).toEqual(expect.arrayContaining(["[", "]", "(", ")"]));
  });

  it("图片：源码淡化 + 后置 inline widget，src 经 docDir/assetUrl 解析", () => {
    const { specs, ctx } = collect(SAMPLE, { docDir: "D:/docs" });
    const w = first(imageWidgets(specs)).widget;
    expect(w.kind).toBe("image");
    if (w.kind === "image") {
      expect(w.src).toBe("img.png");
      expect(w.alt).toBe("图");
      expect(w.url).toBe("asset://localhost/D:/docs/img.png");
    }
    expect(clsWith(specs, "md-live-img-src").map((m) => spanText(ctx, m))).toEqual(["![图](img.png)"]);
  });

  it("hide 模式整段 ![alt](src) 从显示移除", () => {
    const { specs, ctx } = collect(SAMPLE, { markers: "hide", docDir: "D:/docs" });
    expect(hiddenText(ctx, specs)).toContain("![图](img.png)");
  });

  it("resolveImageSrc：远程透传、相对解析、无 docDir 返回 undefined", () => {
    expect(resolveImageSrc("https://x/y.png", "D:/d")).toBe("https://x/y.png");
    expect(resolveImageSrc("data:image/png;base64,AAA", "D:/d")).toBe("data:image/png;base64,AAA");
    expect(resolveImageSrc("<a b.png>", "D:/d")).toContain("a b.png");
    expect(resolveImageSrc("sub/i.png", "D:/d")).toContain("sub/i.png");
    expect(resolveImageSrc("i.png")).toBeUndefined();
    expect(resolveImageSrc("   ")).toBeUndefined();
  });
});

describe("m5 live: 任务列表（§6.4 row 7）", () => {
  it("精确替换标记 3 字符为 checkbox widget", () => {
    const { specs, ctx } = collect(SAMPLE);
    const tasks = taskWidgets(specs);
    expect(tasks.length).toBe(2);
    for (const t of tasks) {
      expect(ctx.state.doc.sliceString(t.from, t.from + 3)).toMatch(/^\[[ xX]\]$/);
      expect(t.to).toBe(t.from + 3);
    }
    expect(tasks.map((t) => (t.widget.kind === "task" ? t.widget.checked : null))).toEqual([false, true]);
  });

  it("点击只改 `[ ]`/`[x]` 中间一个字符", () => {
    expect(taskToggleChange("- [ ] a", 2)).toEqual({ from: 3, to: 4, insert: "x" });
    expect(taskToggleChange("- [x] a", 2)).toEqual({ from: 3, to: 4, insert: " " });
    expect(taskToggleChange("- [] a", 2)).toBeUndefined();
    expect(parseTaskMarker("[X]")).toEqual({ checked: true });
    expect(parseTaskMarker("[ ]")).toEqual({ checked: false });
    expect(parseTaskMarker("[z]")).toBeUndefined();
  });
});

describe("m5 live: 引用 / 列表 / 围栏 / 表格 / 分隔线 / HTML（§6.4 rows 4–6, 10–12）", () => {
  it("引用：每行一条 line 装饰，`>` 淡化", () => {
    const { specs, ctx } = collect(SAMPLE);
    const q = linesWith(specs, "md-live-quote");
    expect(q.length).toBe(2);
    expect(ctx.state.doc.lineAt(first(q).from).number).toBe(9);
    expect(clsWith(specs, "md-live-mark").filter((m) => spanText(ctx, m) === ">").length).toBe(2);
  });

  it("列表标记保留在流内以保列对齐（- 与 1.）", () => {
    const { specs, ctx } = collect(SAMPLE);
    const marks = clsWith(specs, "md-live-listmark").map((m) => spanText(ctx, m));
    expect(marks).toEqual(expect.arrayContaining(["-", "-", "1."]));
  });

  it("围栏：整块每行挂背景，首行带 data-lang 角标，围栏符号永不隐藏", () => {
    const { specs, ctx } = collect(SAMPLE);
    const fence = linesWith(specs, "md-live-fence");
    expect(fence.length).toBe(3);
    expect(first(fence).attrs?.["data-lang"]).toBe("js");
    expect(fence.slice(1).every((f) => f.attrs?.["data-lang"] === undefined)).toBe(true);
    expect(clsWith(specs, "md-live-fence-mark").map((m) => spanText(ctx, m))).toEqual(["```", "js", "```"]);
    const hideRun = collect(SAMPLE, { markers: "hide" });
    expect(hiddenText(hideRun.ctx, hideRun.specs)).not.toContain("```");
  });

  it("表格：数据行与分隔行分别挂类，每个 `|` 淡化", () => {
    const { specs, ctx } = collect(SAMPLE);
    expect(linesWith(specs, "md-live-table").length).toBe(3);
    const delim = first(linesWith(specs, "md-live-table-delim"));
    expect(ctx.state.doc.lineAt(delim.from).number).toBe(17);
    const pipes = clsWith(specs, "md-live-pipe");
    expect(pipes.length).toBe(6); // header row 3 + data row 3; the | --- | row is one node, skipped
    expect(pipes.every((p) => spanText(ctx, p) === "|")).toBe(true);
  });

  it("分隔线：行装饰 + 文本淡到不可见", () => {
    const { specs, ctx } = collect(SAMPLE);
    const hrLine = first(linesWith(specs, "md-live-hr-line"));
    expect(ctx.state.doc.lineAt(hrLine.from).number).toBe(20);
    expect(clsWith(specs, "md-live-hr").map((m) => spanText(ctx, m))).toEqual(["---"]);
  });

  it("原始 HTML：只淡化源码，不内嵌渲染", () => {
    const { specs } = collect(SAMPLE);
    expect(linesWith(specs, "md-live-html-line").length).toBe(1);
    expect(clsWith(specs, "md-live-html").length).toBe(1);
  });
});

describe("m5 live: 光标行的编辑可及性 + 视口边界（§6.4）", () => {
  it("hide 模式下光标所在行的标记回到可见", () => {
    const pos = makeCtx(SAMPLE).state.doc.line(1).from + 2; // "# 标题一"
    const { specs, ctx } = collect(SAMPLE, { markers: "hide", caretAt: pos });
    expect(hiddenText(ctx, specs)).not.toContain("#");
    expect(clsWith(specs, "md-live-mark").some((m) => spanText(ctx, m) === "#")).toBe(true);
  });

  it("别的行上的光标不会把本行标记放回来", () => {
    const ctx = makeCtx(SAMPLE, { markers: "hide", caretAt: 30 }); // 表格区
    const specs = collectLiveDecorations(ctx, ensureSyntaxTree(ctx.state, ctx.state.doc.length, 5000)!);
    expect(hiddenText(ctx, specs)).toContain("#");
  });

  it("liveRange 每次向外扩 50 行并在文档两端钳制", () => {
    const lines = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 行`).join("\n");
    const ctx = makeCtx(lines);
    const state = ctx.state;
    const mid = state.doc.line(200).from;
    const r = liveRange(state, mid, mid);
    expect(state.doc.lineAt(r.from).number).toBe(200 - VIEWPORT_BUFFER_LINES);
    expect(state.doc.lineAt(r.to).number).toBe(200 + VIEWPORT_BUFFER_LINES);
    const top = liveRange(state, state.doc.line(1).from, state.doc.line(2).to);
    expect(state.doc.lineAt(top.from).number).toBe(1);
    const bottom = liveRange(state, state.doc.line(400).from, state.doc.line(400).to);
    expect(state.doc.lineAt(bottom.to).number).toBe(400);
  });

  it("只装饰被走到的范围（装饰成本随视口而非文档大小）", () => {
    const big = SAMPLE + "\n\n" + Array.from({ length: 300 }, (_, i) => `# 尾部标题 ${i}`).join("\n");
    const state = EditorState.create({ doc: big, extensions: [markdown({ base: markdownLanguage, codeLanguages: languages })] });
    const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
    const from = state.doc.line(200).from;
    const to = state.doc.line(202).to;
    const ctx: LiveContext = { state, from, to, markers: "dim", revealed: new Set<number>() };
    const specs = collectLiveDecorations(ctx, tree);
    expect(specs.length).toBeGreaterThan(0);
    const pos = (s: DecoSpec) => ("pos" in s ? s.pos : s.from);
    expect(specs.every((s) => pos(s) >= state.doc.line(150).from && pos(s) <= state.doc.line(252).to)).toBe(true);
  });
});
