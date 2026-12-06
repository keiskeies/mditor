/**
 * §5.4「TabItem」键盘与名称契约（DOM 级）。
 *
 * 规格原文（docs/design/01-体验优化设计文档.md 第 592 行，§5.4 控件表 TabItem 行）：
 *   | TabItem | 35px；min90/max200；关闭热区 24 | active/dirty/hover/drag/overflow |
 *     `role=tab` + 键盘方向键；关闭按钮名称“关闭 {文件名}” |
 * 本文件证明的是该行第三格的全部内容：方向键在 roving tablist 上移动*选中的*
 * 标签并保持焦点（Home/End 同理）、关闭按钮的可及名携带文件名（复用既有键
 * `mob.closeTabNamed`，与移动端抽屉同名）、标签本体有承载全名与路径的 title、
 * 以及 overflow 行所要求的“激活即滚入可视区”。尺寸格（35/min90/max200/热区24）
 * 由 `p0-target-size.test.ts` 守着，不在这里重复。
 *
 * 断言为什么是诚实的：
 *  - 键事件一律派发在**标签元素本身**：`onTabKeyDown` 就挂在标签上（不是 tablist），
 *    所以「获得焦点的标签」是被事件天然决定的，而不是靠 handler 去猜。实测事实：
 *    `fireEvent.keyDown(window, …)` 不会到达组件的 React onKeyDown，这里绝不通过
 *    window 派发。
 *  - 走到某个非选中标签用的是**方向键**而不是 `.focus()`：`focus()` 能把 DOM 焦点放到
 *    `tabIndex=-1` 的兄弟标签上却不改变选中，那会造出 roving 组不可能存在的状态，
 *    于是「取消后焦点归还」测的是一个用户到不了的场景。
 *  - Delete 关闭走的是与 ✕ 按钮同一个 `closeTab()`（src/fs/docs.ts 的
 *    FR-file-08 守卫流程），脏标签测试用真实的 `dirty-dialog` 面板证明
 *    提示不可绕过、取消可回退 —— 不是断言一个自己造的旁路。
 *  - 焦点断言看的是 `document.activeElement` 本身，不是 store 的镜像值。
 *
 * jsdom 替身（原因）：
 *  - jsdom 没有 `scrollIntoView`，`tests/setup.ts` 已在原型上放了 no-op 桩。
 *    本文件把它换成 `vi.spyOn` 记账桩，断言“组件确实调用了它”以及调用参数
 *    （`{ block:"nearest", inline:"nearest" }`）和接收者就是被激活的那个标签。
 *    被测代码用 `?.` 守卫，真浏览器里同一行代码路径完全一致。
 *  - 独立挂载 `<TabBar/> + <DirtyDialog/>`（m7-ed11 的挂载形状）而不是整个
 *    `<App/>`：本契约只涉及 tabbar 与其守卫提示；桥、编辑器、工作区都不在
 *    这条调用链上（`closeTab` 对无会话标签只走 store.close + dispose 空操作）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, within, waitFor, act, cleanup } from "@testing-library/react";

import { TabBar } from "../src/panels/tabs";
import { DirtyDialog } from "../src/panels/dirtyDialog";
import { useTabs, useUi } from "../src/app/stores";
import { t } from "../src/i18n";

/** open three tabs through the real store (dedupe path included) and return ids
 *
 * The ids deliberately avoid the `t\d+` shape: `nextTabId()` (stores.ts) is a
 * module-global `t${++seq}`, so a fixture that borrows `t1/t2/t3` collides with the
 * first `openUntitled()` — and `open()` dedupes by **path only**, never by id, so the
 * collision silently produces two tabs sharing one `data-testid`. Not a production
 * hazard (real ids come from one of the two namespaces) but a real trap for fixtures. */
function openThree(): string[] {
  act(() => {
    useTabs.getState().open({ id: "fa", path: "/Root/alpha.md", name: "alpha.md" });
    useTabs.getState().open({ id: "fb", path: "/Root/beta.md", name: "beta.md" });
    useTabs.getState().open({ id: "fc", path: "/Root/gamma.md", name: "gamma.md" });
  });
  return ["fa", "fb", "fc"];
}

const tabEl = (id: string): HTMLElement => screen.getByTestId(`tab-${id}`);

/** the one keyboard entry point the roving group is allowed to expose */
function tabStops(): HTMLElement[] {
  return [...screen.getByTestId("tabbar").querySelectorAll<HTMLElement>('.tab[tabindex]:not([tabindex="-1"])')];
}

beforeEach(() => {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null, dirtyAsk: null });
  render(
    <>
      <TabBar />
      <DirtyDialog />
    </>,
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("§5.4 TabItem 行：roving tablist 的键盘方向键", () => {
  it("整组标签只有一个 Tab 停靠点，且它是选中的那个（roving tabIndex）", () => {
    openThree();
    const stops = tabStops();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(tabEl("fc")); // open() makes the last tab active
    expect(stops[0]!.getAttribute("aria-selected")).toBe("true");
    // the tablist itself is not a tab stop: Tab lands on a tab, not on the strip
    expect(screen.getByTestId("tabbar").querySelector('.tabbar__strip[tabindex]')).toBeNull();
  });

  it("→ 同时移动选中与焦点；← 原路返回；两端回绕", () => {
    openThree();
    act(() => tabEl("fc").focus());
    fireEvent.keyDown(tabEl("fc"), { key: "ArrowRight" }); // 末端回绕 → fa
    expect(useTabs.getState().activeId).toBe("fa");
    expect(document.activeElement).toBe(tabEl("fa"));
    fireEvent.keyDown(tabEl("fa"), { key: "ArrowRight" });
    expect(useTabs.getState().activeId).toBe("fb");
    expect(document.activeElement).toBe(tabEl("fb"));
    fireEvent.keyDown(tabEl("fb"), { key: "ArrowLeft" });
    expect(useTabs.getState().activeId).toBe("fa");
    expect(document.activeElement).toBe(tabEl("fa"));
    fireEvent.keyDown(tabEl("fa"), { key: "ArrowLeft" }); // 首端回绕 → fc
    expect(useTabs.getState().activeId).toBe("fc");
    expect(document.activeElement).toBe(tabEl("fc"));
    // 停靠点跟着选中走，整组始终只有一个
    expect(tabStops()).toEqual([tabEl("fc")]);
  });

  it("Home/End 跳到首/末标签，焦点跟随", () => {
    openThree();
    // tabindex="-1" 上 focus() 依然有效——这正是 roving 组的意义
    act(() => tabEl("fb").focus());
    fireEvent.keyDown(tabEl("fb"), { key: "Home" });
    expect(useTabs.getState().activeId).toBe("fa");
    expect(document.activeElement).toBe(tabEl("fa"));
    fireEvent.keyDown(tabEl("fa"), { key: "End" });
    expect(useTabs.getState().activeId).toBe("fc");
    expect(document.activeElement).toBe(tabEl("fc"));
  });

  it("Delete 关闭无焦点旁路：干净标签直接关，焦点交给新的活动标签", async () => {
    openThree();
    // 同样用 ← 走到 fb，理由见下一个用例
    act(() => tabEl("fc").focus());
    fireEvent.keyDown(tabEl("fc"), { key: "ArrowLeft" });
    fireEvent.keyDown(tabEl("fb"), { key: "Delete" });
    await waitFor(() => expect(screen.queryByTestId("tab-fb")).not.toBeInTheDocument());
    // store 的回退选到 fb 的后一个
    expect(useTabs.getState().activeId).toBe("fc");
    await waitFor(() => expect(document.activeElement).toBe(tabEl("fc")));
  });

  it("Delete 不可绕过 FR-file-08：脏标签弹三态提示，取消则原样保留、焦点回位", async () => {
    openThree();
    act(() => useTabs.getState().setDirty("fb", true));
    // 走到 fb 用的是键盘自己的路径（← 会同时移动选中与焦点），不是 `.focus()`：
    // 后者在 DOM 上能把焦点放到 tabIndex=-1 的兄弟标签上，但**不会**改变选中，
    // 于是造出一个 roving 组根本不可能出现的状态（焦点在 fb、选中在 fc），
    // 取消后的焦点归还断言也就在测一个不存在的场景。
    act(() => tabEl("fc").focus());
    fireEvent.keyDown(tabEl("fc"), { key: "ArrowLeft" });
    expect(useTabs.getState().activeId).toBe("fb");
    expect(document.activeElement).toBe(tabEl("fb"));
    fireEvent.keyDown(tabEl("fb"), { key: "Delete" });
    const dlg = await screen.findByTestId("dirty-dialog");
    fireEvent.click(within(dlg).getByTestId("dirty-cancel"));
    await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("tab-fb")).toBeInTheDocument();
    expect(useTabs.getState().activeId).toBe("fb");
    await waitFor(() => expect(document.activeElement).toBe(tabEl("fb")));
    // 「不保存」才真正落刀
    fireEvent.keyDown(tabEl("fb"), { key: "Delete" });
    const dlg2 = await screen.findByTestId("dirty-dialog");
    fireEvent.click(within(dlg2).getByTestId("dirty-discard"));
    await waitFor(() => expect(screen.queryByTestId("tab-fb")).not.toBeInTheDocument());
  });
});

describe("§5.4 TabItem 行：名称与 tooltip", () => {
  it("关闭按钮的可及名是「关闭 {文件名}」（复用 mob.closeTabNamed）", () => {
    openThree();
    for (const name of ["alpha.md", "beta.md", "gamma.md"]) {
      const btn = screen.getByRole("button", { name: t("mob.closeTabNamed", { name }) });
      expect(btn.className).toContain("tab__close");
      // F-21：图标按钮的 tooltip 与可及名同一个名字
      expect(btn.getAttribute("title")).toBe(t("mob.closeTabNamed", { name }));
    }
    // 不再存在不带文件名的标签关闭按钮
    expect(screen.queryByRole("button", { name: t("cmd.closeTab") })).toBeNull();
  });

  it("标签本体的 title 承载全名，已落盘的还带路径", () => {
    openThree();
    expect(tabEl("fa").getAttribute("title")).toBe("alpha.md — /Root/alpha.md");
    act(() => useTabs.getState().openUntitled());
    // 未命名（path 为 null）：只有名字，不编造路径
    const untitled = screen.getByTestId(`tab-${useTabs.getState().activeId}`);
    expect(untitled.getAttribute("title")).toBe("untitled");
  });
});

describe("§5.4 TabItem 行：overflow 时活动标签滚入可视区", () => {
  it("活动标签每次变化都调用 scrollIntoView（nearest），接收者就是那个标签", () => {
    const seen: { receiver: Element; arg: unknown }[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, arg) {
      seen.push({ receiver: this, arg });
      return undefined;
    });
    const onTab = () => seen.filter((s) => (s.receiver as HTMLElement).classList.contains("tab"));
    const last = () => onTab()[onTab().length - 1]!;
    // 计数按「活动标签变化了几次」而不是「open 调用了几次」：三次 open 在同一个
    // act() 内被 React 批成一次 render，effect 因此只跑一次。这是 React 的行为而不是
    // 漏调用——同一次 render 里前两个活动标签从未 paint 过，滚它们没有意义。
    openThree();
    expect(onTab()).toHaveLength(1);
    expect(last().receiver).toBe(tabEl("fc"));
    // 点击切换滚入
    fireEvent.click(tabEl("fa"));
    expect(last().receiver).toBe(tabEl("fa"));
    // 方向键切换同样滚入（键盘才是这条契约的主要用户）
    fireEvent.keyDown(tabEl("fa"), { key: "ArrowRight" });
    expect(last().receiver).toBe(tabEl("fb"));
    for (const s of onTab()) expect(s.arg).toEqual({ block: "nearest", inline: "nearest" });
  });
});
