/**
 * M5 view layer: a real CodeMirror EditorView in jsdom.
 *
 * Covers what the pure-collector tests cannot: that the specs actually reach the
 * DOM (widgets, line classes, display-hidden markers), that the checkbox click
 * writes the document through the undo stack, and that mode round-trips never
 * touch the bytes (§6.4 red line 「replace 不删文本，只删显示」).
 *
 * `createState` installs the same language + extension stack the product runs,
 * so this is the assembly test for the whole live mode.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { createState, applyMode } from "../src/editor/kernel";

const SAMPLE = [
  "# 标题一",
  "",
  "正文 **粗** *斜* ~~删~~ `码` [链接](https://e.com/a) ![图](img.png)",
  "",
  "- [ ] 未完成任务",
  "- [x] 已完成任务",
].join("\n");

const views: EditorView[] = [];

function mountLive(doc: string, opts: { markers?: "dim" | "hide" } = {}): EditorView {
  const view = new EditorView({
    state: createState({
      doc,
      mode: "live",
      live: { markers: opts.markers ?? "dim", docDir: "D:/docs", assetUrl: (p) => `asset://localhost/${p}` },
      wordWrap: false,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: false,
    }),
    parent: document.body,
  });
  views.push(view);
  // jsdom has no layout: force the full-document pass the product gets from a
  // real viewport, so every line is rendered
  view.requestMeasure();
  return view;
}

afterEach(() => {
  while (views.length) views.pop()?.destroy();
  document.body.innerHTML = "";
});

describe("m5 live mount: 装饰落地到 DOM", () => {
  it("line 类、checkbox widget、img widget 都进了 DOM", () => {
    const view = mountLive(SAMPLE);
    const content = view.contentDOM;
    expect(content.querySelectorAll(".cm-line.md-live-h1").length).toBe(1);
    const boxes = content.querySelectorAll("input.md-live-checkbox");
    expect(boxes.length).toBe(2);
    // M4 lesson B28: a disabled checkbox silently swallows every real click
    expect(Array.from(boxes).every((b) => !(b as HTMLInputElement).disabled)).toBe(true);
    const img = content.querySelector("img.md-live-img");
    expect(img?.getAttribute("src")).toBe("asset://localhost/D:/docs/img.png");
    expect(img?.getAttribute("loading")).toBe("lazy");
    // exe smoke regression: CM sized the line from estimatedHeight before the
    // bytes arrived; load/error must trigger a re-measure so viewport math holds
    let measured = 0;
    const orig = view.requestMeasure.bind(view);
    view.requestMeasure = ((...a: Parameters<EditorView["requestMeasure"]>) => {
      measured++;
      return (orig as (...x: unknown[]) => void)(...a);
    }) as EditorView["requestMeasure"];
    img?.dispatchEvent(new Event("load"));
    img?.dispatchEvent(new Event("error"));
    expect(measured).toBe(2);
    expect(content.querySelectorAll(".md-live-strong").length).toBe(1);
    expect(content.querySelectorAll(".md-live-code").length).toBe(1);
    expect(content.querySelectorAll('.md-live-link-span[title="https://e.com/a"]').length).toBe(1);
  });

  it("dim 模式下标记仍在 DOM 里（只淡化，不删除）", () => {
    const view = mountLive(SAMPLE);
    const line1 = view.contentDOM.querySelector(".cm-line.md-live-h1") as HTMLElement;
    expect(line1.textContent).toContain("#");
    expect(line1.querySelector(".md-live-mark")?.textContent).toBe("#");
  });

  it("hide 模式：标记从显示消失，缓冲区原封不动", async () => {
    const view = mountLive(SAMPLE, { markers: "hide" });
    // caret starts on line 1 (revealed by design); move it away and let the fade close
    view.dispatch({ selection: { anchor: view.state.doc.line(6).from } });
    await new Promise((r) => setTimeout(r, 250));
    const line1 = view.contentDOM.querySelector(".cm-line.md-live-h1") as HTMLElement;
    expect(line1.textContent).not.toContain("#");
    expect(line1.textContent).toContain("标题一");
    expect(view.state.doc.line(1).text).toBe("# 标题一");
    const label = view.contentDOM.querySelector(".md-live-link");
    expect(label?.textContent).toBe("链接");
  });

  it("点击 checkbox：只改一个字符，且可撤销", () => {
    const view = mountLive(SAMPLE);
    const box = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    // B36: assistive/UIA toggles fire `click`, not `mousedown` — the handler
    // listens to click so every input path (mouse, touch, AT) flips the box.
    box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe(SAMPLE.replace("- [ ] 未完成任务", "- [x] 未完成任务"));
    undo(view);
    expect(view.state.doc.toString()).toBe(SAMPLE);
    // the re-rendered widget reflects the undone state
    const after = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    expect(after.checked).toBe(false);
  });

  it("B36：辅助技术直接翻 checked（无 click 事件）走 input 兜底", () => {
    const view = mountLive(SAMPLE);
    const box = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    // UIA TogglePattern / screen-reader "check" flips the native state and
    // fires `input`, never `click`.
    box.checked = true;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(view.state.doc.toString()).toContain("- [x] 未完成任务");
    // and the doc stays the source of truth: the widget re-renders checked
    const after = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    expect(after.checked).toBe(true);
  });

  it("键盘也能勾选（Space/Enter），不会漏进文档", () => {    const view = mountLive(SAMPLE);
    const box = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    box.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toContain("- [x] 未完成任务");
    const before = view.state.doc.length;
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }));
    expect(view.state.doc.length).toBe(before); // unrelated keys are not typed
  });

  it("点击 img widget 把光标放到源码上（reveal 触发路径）", () => {
    const view = mountLive(SAMPLE);
    const wrap = view.contentDOM.querySelector("[data-md-img]") as HTMLElement;
    wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(view.state.selection.main.from).toBe(Number(wrap.dataset.mdImg));
  });

  it("reveal：光标进来标记立刻可见，离开 150ms 后淡回 hide", async () => {
    const view = mountLive(SAMPLE, { markers: "hide" });
    const line1 = () => (view.contentDOM.querySelector(".cm-line.md-live-h1") as HTMLElement).textContent ?? "";
    // the initial caret is on line 1 => the markers are revealed; park elsewhere
    view.dispatch({ selection: { anchor: view.state.doc.line(6).from } });
    await new Promise((r) => setTimeout(r, 250)); // let the fade window close
    expect(line1()).not.toContain("#");
    view.dispatch({ selection: { anchor: 2 } });
    expect(line1()).toContain("#");
    view.dispatch({ selection: { anchor: view.state.doc.line(6).from } });
    expect(line1()).toContain("#"); // fade window still open
    await new Promise((r) => setTimeout(r, 250));
    expect(line1()).not.toContain("#");
  });

  it("模式往返不改一个字节，且往返后装饰重建", () => {
    const view = mountLive(SAMPLE);
    const before = view.state.doc.toString();
    applyMode(view, "source");
    expect(view.contentDOM.querySelector(".md-live-strong")).toBeNull();
    applyMode(view, "live", { markers: "hide" });
    applyMode(view, "split");
    applyMode(view, "live", { markers: "dim", docDir: "D:/docs", assetUrl: (p) => `asset:///${p}` });
    expect(view.state.doc.toString()).toBe(before);
    expect(view.state.doc.toString()).toBe(SAMPLE);
    expect(view.contentDOM.querySelectorAll("input.md-live-checkbox").length).toBe(2);
    expect(view.contentDOM.querySelector("img.md-live-img")?.getAttribute("src")).toBe("asset:///D:/docs/img.png");
  });

  it("非 live 模式不装装饰（source / split 零开销）", () => {
    const src = new EditorView({
      state: createState({ doc: SAMPLE, mode: "source", wordWrap: false, fontSize: 14, lineHeight: 1.5, lineNumbers: false }),
      parent: document.body,
    });
    views.push(src);
    src.requestMeasure();
    expect(src.contentDOM.querySelector(".md-live-strong")).toBeNull();
    expect(src.contentDOM.querySelector(".cm-line.md-live-h1")).toBeNull();
  });

  it("live 模式下继续编辑：新行的装饰跟着出现", () => {
    const view = mountLive(SAMPLE);
    const end = view.state.doc.length;
    view.dispatch({ changes: { from: end, insert: "\n\n## 新增标题" } });
    const h2 = view.contentDOM.querySelector(".cm-line.md-live-h2");
    expect(h2?.textContent).toContain("新增标题");
  });

  it("空文档与纯文本文档不报错、不产生标记装饰", () => {
    const view = mountLive("");
    expect(view.contentDOM.textContent).toBe("");
    view.dispatch({ changes: { from: 0, insert: "纯文本" } });
    expect(view.state.doc.toString()).toBe("纯文本");
    expect(view.contentDOM.querySelectorAll(".md-live-mark").length).toBe(0);
  });

  it("全元素文档往返无损（§9 M5 门禁：source→live→source 字节级一致）", () => {
    const FULL = [
      "# H1 标题",
      "## H2 标题",
      "### H3 标题",
      "#### H4 标题",
      "##### H5 标题",
      "###### H6 标题",
      "Setext 一",
      "=========",
      "Setext 二",
      "---------",
      "",
      "**粗** *斜* ***粗斜*** ~~删~~ ==高亮== `行内码` <u>html 标签</u>",
      "",
      "[链接](https://e.com) ![图](a.png) ![远程](https://x/y.png)",
      "",
      "- [ ] 待办",
      "  - [x] 嵌套已办",
      "1. 有序",
      "   2. 嵌套有序",
      "",
      "> 一层引用",
      ">> 二层引用",
      "",
      "```python",
      "print('hi')",
      "```",
      "",
      "```",
      "无语言围栏",
      "```",
      "",
      "行内公式 $a+b$ 与块公式：",
      "",
      "$$",
      "\\int_0^1 x^2 dx",
      "$$",
      "",
      "| A | B | C |",
      "|:-:|:-:|--|",
      "| 1 | 2 | 3 |",
      "",
      "---",
      "",
      "<table><tr><td>raw</td></tr></table>",
      "",
      "尾行",
    ].join("\n");
    const original = FULL;
    const view = mountLive(FULL, { markers: "hide" }); // hide is the destructive-looking mode; losslessness must hold there
    expect(view.state.doc.toString()).toBe(original);
    // walk the whole document so every line is decorated at least once
    for (let ln = 1; ln <= view.state.doc.lines; ln++) {
      view.dispatch({ selection: { anchor: view.state.doc.line(ln).from } });
    }
    applyMode(view, "source");
    expect(view.state.doc.toString()).toBe(original);
    applyMode(view, "live", { markers: "dim", docDir: "D:/docs", assetUrl: (p) => `asset:///${p}` });
    expect(view.state.doc.toString()).toBe(original);
    // edit under live, then undo everything: bytes return
    const box = view.contentDOM.querySelector("input.md-live-checkbox") as HTMLInputElement;
    box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n编辑一行" } });
    undo(view);
    undo(view);
    expect(view.state.doc.toString()).toBe(original);
    applyMode(view, "source");
    expect(view.state.doc.toString()).toBe(original);
  });

  it("未解析的图片路径降级为占位，不产生坏 img", () => {
    const view = mountLive("![缺图](missing.png)\n");
    // no assetUrl / docDir in this mount => placeholder text instead of a broken img
    const bare = new EditorView({
      state: createState({
        doc: "![缺图](missing.png)\n",
        mode: "live",
        live: {},
        wordWrap: false,
        fontSize: 14,
        lineHeight: 1.5,
        lineNumbers: false,
      }),
      parent: document.body,
    });
    views.push(bare);
    bare.requestMeasure();
    // CM6 renders <img class="cm-widgetBuffer"> everywhere; the guard is that no
    // md-live-img appears when the source cannot be resolved
    expect(bare.contentDOM.querySelector("img.md-live-img")).toBeNull();
    expect(bare.contentDOM.querySelector(".md-live-img-missing")?.textContent).toBe("missing.png");
    expect(view.contentDOM.querySelector("img.md-live-img")).not.toBeNull();
  });
});
