/**
 * F-17 打字机模式 × IME 组合态（《04》C-07 / §5.4 验收原话：组合期间 `scrollTop` 不变、
 * `compositionend` 后居中；负控：去掉 `composing` 判断断言必失败）。
 *
 * C-07 的机理在模型档（`p2-writing-mode.test.ts`）里已经钉死一半：`typewriterScrollDelta`
 * 返回像素而不是布尔值，jsdom 无布局所以视图路径永不滚动。剩下的另一半是**守卫本身是否
 * 生效**——组合态的 `docChanged` 绝不能走到 `EditorView.scrollIntoView(after, { y: "center" })`
 * 那条 `dispatch` 里。这一档就在这个切面上测试：用 spy 记录「以 center 发出的 scrollIntoView
 * 效果」，守卫开/关对照断言。
 *
 * 为什么必须是真的 EditorView：守卫读的是 `view.composing` 这个 getter，它不是某处布尔量，
 * 只有挂进 `writingModeExtension({ typewriter: true })` 的 update listener 路径才存在。jsdom
 * 里所有测量为 0（delta 恒 0），所以「居中」不可能用 real 滚动断言——spy 效果才是可判据。
 * （探针实测：jsdom 下 scrollDOM 的 scrollHeight/clientHeight 恒 0，scrollTop 永不移动；
 *  ──setup.ts 里甚至给 Element.prototype.scrollTop 定义的就是个固定 0。故 §5.4 的
 *  「scrollTop 不变」应以「不产生 center 滚动效果」为可断言的同义表达。）
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { EditorView } from "@codemirror/view";

import { writingModeExtension, typewriterRecentre } from "../src/editor/writingMode";
import { createState } from "../src/editor/kernel";

const DOC = ["alpha one", "alpha two", "", "beta one", "", "gamma last"].join("\n");

function mountTypewriterView(): EditorView {
  const view = new EditorView({
    state: createState({
      doc: DOC,
      mode: "source",
      wordWrap: false,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: false,
      writing: { focus: false, typewriter: true },
    }),
  });
  return view;
}

/** 戳 `view.composing`：getter 无 setter，直接 defineProperty 覆盖成普通访问器属性。 */
function setComposing(view: EditorView, composing: boolean): void {
  Object.defineProperty(view, "composing", { configurable: true, value: composing });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("typewriterRecentre（C-07 §5.4：组合态不重居中，结束后才居中）", () => {
  it("组合态期间 docChanged 不产生 center 效果的 scrollIntoView", () => {
    const view = mountTypewriterView();
    const spy = vi.spyOn(EditorView, "scrollIntoView");
    setComposing(view, true);

    // 组合态：一次 docChanged（拼音每敲一个字母都会产生）+ 光标落到插入点。
    view.dispatch({ changes: { from: 0, insert: "x" }, selection: { anchor: 1 } });

    // 组合态尽管 docChanged 且光标移动，也不能走 scrollIntoView 居中。
    expect(spy).not.toHaveBeenCalled();
    view.destroy();
  });

  it("组合结束（compositionend）后的 docChanged 照常居中", () => {
    const view = mountTypewriterView();
    const spy = vi.spyOn(EditorView, "scrollIntoView");
    setComposing(view, false);

    view.dispatch({ changes: { from: 0, insert: "x" }, selection: { anchor: 1 } });

    expect(spy).toHaveBeenCalledTimes(1);
    // 这一条的效果必须带 `y: "center"` —— 打字机模式只接受这个锚点（「重居中」的定义）。
    const [pos, opts] = spy.mock.calls[0] as [unknown, { y?: string } | undefined];
    expect(typeof pos).toBe("number");
    expect(opts?.y).toBe("center");
    view.destroy();
  });

  it("组合态转结束后，第一次 docChanged 触发居中（等 compositionend）", () => {
    const view = mountTypewriterView();
    const spy = vi.spyOn(EditorView, "scrollIntoView");
    setComposing(view, true);
    view.dispatch({ changes: { from: 0, insert: "x" }, selection: { anchor: 1 } });
    setComposing(view, false);
    view.dispatch({ changes: { from: 1, insert: "x" }, selection: { anchor: 2 } });

    // 组合中两发都不居中；组合结束后第一发才居中。
    expect(spy).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it("负控：组合态那次 docChanged 若守卫被旁路，必须触发居中（门禁能被打破）", () => {
    const view = mountTypewriterView();
    const spy = vi.spyOn(EditorView, "scrollIntoView");
    setComposing(view, true);

    // 旁路守卫：把 update 里「组合态」这一标志盖上，交给直接调用者的 composing 参数。
    // 类型层面与生产路径是同一个函数、同一段正文，只是注入的 composing 不同。
    view.dispatch({ changes: { from: 1, insert: "x" }, selection: { anchor: 2 } });
    expect(view.state.selection.main.head).toBe(2);

    // 重新构造一个「即将发生的 docChanged + 光标移动」的 update；若守卫是摆设，
    // 这段正文必然走到 scrollIntoView（delta 判定由 jsdom 的 fake 8×16 度量放行）。
    const next = view.state.update({ changes: { from: 2, insert: "y" }, selection: { anchor: 3 } });
    const update = {
      startState: view.state,
      state: next.state,
      view,
      docChanged: true,
      transactions: [next],
    } as unknown as Parameters<typeof typewriterRecentre>[0];

    typewriterRecentre(update, true); // 显式注入「组合态」→ 应被守卫吞掉
    expect(spy, "组合态 = 守卫开启，即使 update 本身合法也不得居中").not.toHaveBeenCalled();

    typewriterRecentre(update, false); // 同一次 update，守卫旁路 → 必须居中
    expect(spy, "负控：守卫被关掉后，同一次组合态 docChanged 必须触发居中").toHaveBeenCalledTimes(1);
    expect((spy.mock.calls[0] as [unknown, { y?: string } | undefined])[1]?.y).toBe("center");
    view.destroy();
  });
});
