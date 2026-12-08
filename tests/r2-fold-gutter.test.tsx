/**
 * 《03》 R-09 (§5.9) — 关闭行号后，折叠功能整体消失。
 *
 * 症状（用户语言）：把「行号」关掉之后，折叠箭头不见了，Ctrl+Shift+[ 按下去也没有
 * 任何反应 —— 折叠曾经整个长在行号槽里，行号一撤，箭头和角标陪葬。修复把
 * codeFolding() 永久提升到 compartment 之外，guttersCompartment 无论行号开关都携带
 * foldGutter()（kernel.ts）。
 *
 * 本文件钉住的是「keymap 摸到的状态 == view 画出来的状态」这条验收（§5.9：
 * 「Ctrl+Shift+[ / ] 行为与视觉一致」；「两种 showLineNumbers 下 .cm-foldGutter 都
 * 存在」）：
 *  - .cm-foldGutter 在行号开 / 关两态都渲染，行号元素只在开的态出现；
 *  - 行号关着时，用附录 A 的真实按键形状按 Ctrl+Shift+[ 折叠，state 侧
 *    foldedRanges 变长的同时，view 侧必须同步画出 .cm-foldPlaceholder 折叠角标，
 *    槽里的箭头 span 从 Fold 翻到 Unfold；Ctrl+Shift+] 反向复原；
 *  - 折叠存续期间切换行号（styleEffects → guttersCompartment 重建），折叠状态与
 *    角标不许被顺手清掉。
 *
 * css: false（vitest.config）——一切断言走 DOM 类名/属性与真实事件，不读计算样式。
 * 键盘事件按 m6-keys.test.ts 的既有先例构造：jsdom 造的 KeyboardEvent 的 keyCode
 * 恒为 0，而 CodeMirror 的按键名回退表读 keyCode，所以按真实浏览器形状覆写它
 * （美区布局 Shift+[ 发出 key="{"，物理 keyCode 219；"]" 同理 221）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { foldKeymap, foldCode, foldedRanges } from "@codemirror/language";
import { applyStyle, createState } from "../src/editor/kernel";

/** 引用块是 lang-markdown 稳定可折叠的块（foldNodeProp 对 Block 的规则），正文行不属于它 */
const QUOTE_DOC = "> 引用一\n> 引用二\n> 引用三\n\n正文\n";

const views: EditorView[] = [];

function mount(doc: string, mode: "live" | "source", lineNumbers: boolean): EditorView {
  const view = new EditorView({
    state: createState({ doc, mode, live: {}, wordWrap: false, fontSize: 14, lineHeight: 1.5, lineNumbers }),
    parent: document.body,
  });
  views.push(view);
  view.requestMeasure();
  return view;
}

/** CodeMirror 的测量层跑在 rAF 上；等几帧让 effect 的绘制落进 DOM（m7 的 frames 先例） */
async function frames(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
  await new Promise((r) => setTimeout(r, 0));
}

/** m6-keys 先例：浏览器形状的 chord —— keyCode 必须按物理键覆写，否则 CodeMirror 的
 *  按键名回退表读到 jsdom 的 0。 */
function pressFoldChord(view: EditorView, glyph: "{" | "}"): KeyboardEvent {
  const keyCode = glyph === "{" ? 219 : 221; // 物理 BracketLeft / BracketRight
  const ev = new KeyboardEvent("keydown", {
    key: glyph,
    code: "",
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(ev, "keyCode", { get: () => keyCode });
  Object.defineProperty(ev, "which", { get: () => keyCode });
  view.contentDOM.dispatchEvent(ev);
  return ev;
}

/**
 * 折叠槽里可见的箭头 span。CodeMirror 的 foldGutter 永远先渲染一个
 * visibility:hidden 的零高占位元素（语言 dist 的 initialSpacer），所以「可见」
 * 必须按 style.visibility 过滤；span 的 title（"Fold line" / "Unfold line"）来自
 * @codemirror/language 的 foldGutter 实现，不是本仓库的字符串。
 */
function visibleFoldMarkers(view: EditorView): HTMLSpanElement[] {
  return Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-foldGutter .cm-gutterElement"))
    .filter((el) => el.style.visibility !== "hidden")
    .map((el) => el.querySelector("span[title]"))
    .filter((s): s is HTMLSpanElement => s !== null);
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  document.body.innerHTML = "";
});

describe("R-09：折叠长在编辑器上，不长在行号上", () => {
  it("行号关闭时 .cm-foldGutter 仍存在，且没有任何行号元素", async () => {
    const view = mount(QUOTE_DOC, "live", false);
    await frames();
    expect(view.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(view.dom.querySelector(".cm-lineNumbers")).toBeNull();
    // 折叠箭头本身可见（§5.9「关闭行号后仍可见折叠箭头」）
    expect(visibleFoldMarkers(view).some((s) => s.getAttribute("title") === "Fold line")).toBe(true);
  });

  it("行号开启时行号与折叠箭头并存；行号元素只在开启态出现", async () => {
    const off = mount(QUOTE_DOC, "live", false);
    const on = mount(QUOTE_DOC, "live", true);
    await frames();
    expect(off.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(on.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(on.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length).toBeGreaterThan(0);
    expect(off.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement")).toHaveLength(0);
  });

  it("折叠键位与《03》§5.9 / 附录 A 冻结的弦一致", () => {
    // kernel 把 foldKeymap 无条件挂进 keymap（kernel.ts）；这里钉住它携带的正是
    // 文档承诺的 Ctrl+Shift+[ / Ctrl-Shift-]（mac 别名 Cmd-Alt-[）。
    expect(foldKeymap[0]!.key).toBe("Ctrl-Shift-[");
    expect(foldKeymap[0]!.mac).toBe("Cmd-Alt-[");
    expect(foldKeymap[1]!.key).toBe("Ctrl-Shift-]");
    expect(foldKeymap[1]!.mac).toBe("Cmd-Alt-]");
  });

  it("行号关着时 Ctrl+Shift+[ 折叠 → 角标与箭头同步出现；Ctrl+Shift+] 复原", async () => {
    const view = mount(QUOTE_DOC, "live", false);
    await frames();
    view.dispatch({ selection: { anchor: 0 } }); // 光标进入引用块第一行

    const before = visibleFoldMarkers(view).map((s) => s.getAttribute("title"));
    expect(before).toContain("Fold line");
    expect(foldedRanges(view.state).size).toBe(0);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(0);

    const fold = pressFoldChord(view, "{");
    await frames();
    // 行为侧：state 真的折了（foldKeymap → foldCode → foldEffect）
    expect(fold.defaultPrevented).toBe(true);
    expect(foldedRanges(view.state).size).toBe(1);
    // 视觉侧：同一帧之后，view 画出折叠角标，箭头翻成 Unfold —— 「行为与视觉一致」
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder").length).toBe(1);
    const during = visibleFoldMarkers(view).map((s) => s.getAttribute("title"));
    expect(during).toContain("Unfold line");
    expect(during).not.toContain("Fold line");

    const unfold = pressFoldChord(view, "}");
    await frames();
    expect(unfold.defaultPrevented).toBe(true);
    expect(foldedRanges(view.state).size).toBe(0);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(0);
    expect(visibleFoldMarkers(view).map((s) => s.getAttribute("title"))).toEqual(before);
  });

  it("折叠存续中切换行号（styleEffects 重建 guttersCompartment），折叠与角标原样保留", async () => {
    const view = mount(QUOTE_DOC, "live", false);
    await frames();
    view.dispatch({ selection: { anchor: 0 } });
    // 直接用 foldCode（Ctrl+Shift+[ 的 run）建立折叠，把「谁建的折叠」与本用例
    // 要钉的「切换行号不丢折叠」解耦。
    expect(foldCode(view)).toBe(true);
    await frames();
    expect(foldedRanges(view.state).size).toBe(1);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);

    applyStyle(view, { wordWrap: false, fontSize: 14, lineHeight: 1.5, lineNumbers: true });
    await frames();
    expect(view.dom.querySelectorAll(".cm-lineNumbers")).toHaveLength(1);
    expect(view.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(foldedRanges(view.state).size).toBe(1);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);

    applyStyle(view, { wordWrap: false, fontSize: 14, lineHeight: 1.5, lineNumbers: false });
    await frames();
    expect(view.dom.querySelector(".cm-lineNumbers")).toBeNull();
    expect(view.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(foldedRanges(view.state).size).toBe(1);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);
    expect(visibleFoldMarkers(view).map((s) => s.getAttribute("title"))).toContain("Unfold line");
  });

  it("source 模式同样免疫：行号关闭时折叠箭头存在（键位不区分模式）", async () => {
    const view = mount(QUOTE_DOC, "source", false);
    await frames();
    expect(view.dom.querySelectorAll(".cm-foldGutter")).toHaveLength(1);
    expect(view.dom.querySelector(".cm-lineNumbers")).toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    pressFoldChord(view, "{");
    await frames();
    expect(foldedRanges(view.state).size).toBe(1);
    expect(view.dom.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);
  });
});
