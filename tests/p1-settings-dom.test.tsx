/**
 * F-10 / F-11 渲染契约 —— 设置对话框真正渲染出来的结构与焦点行为。
 *
 * 规格在 tests/p1-settings-contract.test.ts（读文档与样式文本）。本文件只证明**必须挂载
 * 才能看见**的四件事，它们也正是 F-10 的原始症状：
 *
 *  1. 左侧分区导航存在、项来自过滤后的分组、当前项用 `aria-current` 表达；
 *  2. 键位页签不是一条空导航栏（`navGroups` 为空 → 整个 `<nav>` 不渲染）；
 *  3. 焦点真的被关在对话框里（Tab 从最后一项绕回第一项，Shift+Tab 反向，环外焦点被拉回），
 *     关闭后回到打开它的那个控件 —— `aria-modal` 只对读屏生效，Tab 环必须自己收口；
 *  4. 搜索无结果是一个可点击的复原入口，不是一句死文案。
 *
 * jsdom 无排版：分区跳转的 scrollTop 与滚动跟随在这里无法验证（`offsetTop` 恒为 0，
 * 组件因此有 `getBoundingClientRect().height > 0` 守卫）。这里断言的是点击驱动的状态；
 * 滚动跟随只能靠真浏览器（Playwright）验证，所以组件把守卫写成了显式条件而不是假设。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useWorkspace } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings";
import { SETTINGS_CSS_VARS } from "../src/app/settingsLayout";
import { t } from "../src/i18n";

const nav = (id: string): HTMLElement => screen.getByTestId(`settings-nav-${id}`);
const navItems = (): HTMLElement[] => screen.getAllByRole("button").filter((b) => b.classList.contains("settings__nav-item"));

async function openPanel(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await runCommand("view.settings");
  await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
}

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "a.md": "# A\n" } }));
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files" });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* 分区导航（§5.4 「section」）                                          */
/* ------------------------------------------------------------------ */

describe("F-10 左侧分区导航", () => {
  it("打开时按分组的顺序列出，第一项就是当前项", async () => {
    await openPanel();
    // 期望值来自实际渲染出来的分区（高级组今天没有行 → 既没有卡片也没有导航项），
    // 写死五个名字会让这个断言在某个分区被填满/清空时假失败
    const rendered = [...screen.getByTestId("settings").querySelectorAll(".settings__group")].map((n) =>
      n.id.replace("group-", ""),
    );
    expect(rendered.length).toBeGreaterThanOrEqual(4);
    const items = navItems();
    expect(items.map((b) => b.dataset.testid?.replace("settings-nav-", ""))).toEqual(rendered);
    expect(items.map((b) => b.textContent)).toEqual(rendered.map((id) => t("settings.group." + id)));
    expect(nav("appearance")).toHaveAttribute("aria-current", "true");
    expect(nav("editor")).not.toHaveAttribute("aria-current");
    expect(nav("editor").className).toContain("settings__nav-item");
    expect(nav("editor").className).not.toContain("settings__nav-item--on");
  });

  it("点击把当前项换过去（滚动跟随留给真浏览器，见文件头）", async () => {
    await openPanel();
    fireEvent.click(nav("preview"));
    expect(nav("preview")).toHaveAttribute("aria-current", "true");
    expect(nav("appearance")).not.toHaveAttribute("aria-current");
    expect(nav("preview").className).toContain("settings__nav-item--on");
  });

  it("导航只是跳转：不隐藏的分组全都还在，导航也不会过滤掉行", async () => {
    await openPanel();
    fireEvent.click(nav("preview"));
    expect(screen.getByTestId("set-theme")).toBeTruthy();
    expect(screen.getByTestId("group-editor")).toBeTruthy();
    expect(screen.getByTestId("set-wordWrap")).toBeTruthy();
  });

  it("搜索过滤后，空的分区从导航里消失", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "行号" } });
    expect(nav("editor")).toBeTruthy();
    expect(screen.queryByTestId("settings-nav-preview")).toBeNull();
    // 当前项指向一个已消失的分区时，标记落到第一个还有内容的分区
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "公式" } });
    expect(screen.queryByTestId("settings-nav-editor")).toBeNull();
    expect(nav("preview")).toHaveAttribute("aria-current", "true");
  });

  it("键位页签没有分区可言 → 整条导航不渲染（不留空栏）", async () => {
    await openPanel();
    fireEvent.click(screen.getByTestId("settings-tab-keymap"));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByTestId("settings-nav-appearance")).toBeNull();
    // 宽度切换靠 data-tab，与 CSS 的同名属性选择器同源
    expect(screen.getByTestId("settings")).toHaveAttribute("data-tab", "keymap");
    fireEvent.click(screen.getByTestId("settings-tab-settings"));
    expect(screen.getByTestId("settings")).toHaveAttribute("data-tab", "settings");
    expect(nav("appearance")).toBeTruthy();
  });

  it("导航有可及名称，且不混进 tablist 的角色里", async () => {
    await openPanel();
    const region = screen.getByRole("navigation");
    expect(region).toHaveAccessibleName(t("settings.navAria"));
    expect(within(region).queryAllByRole("tab")).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* 焦点陷阱与返回焦点（§5.4 「focus trap + 返回焦点」）                  */
/* ------------------------------------------------------------------ */

describe("F-11 焦点被困在对话框里，关闭后归还", () => {
  it("Tab 从最后一项绕回第一项，Shift+Tab 反向", async () => {
    await openPanel();
    const dlg = screen.getByTestId("settings");
    const stops = [...dlg.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])")];
    expect(stops.length).toBeGreaterThan(5);
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;

    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    // 中间项照常放行：陷阱只处理边界，否则键盘用户走不完表单
    const mid = stops[1]!;
    mid.focus();
    fireEvent.keyDown(mid, { key: "Tab" });
    expect(document.activeElement).toBe(mid);
  });

  it("环外的焦点被拉回环内，而不是跑到壳上", async () => {
    await openPanel();
    const shell = screen.getByTestId("app-shell");
    const outside = shell.querySelector<HTMLElement>("button:not([disabled])");
    expect(outside).toBeTruthy();
    outside!.focus();
    expect(screen.getByTestId("settings").contains(document.activeElement)).toBe(false);
    fireEvent.keyDown(outside!, { key: "Tab" });
    expect(screen.getByTestId("settings").contains(document.activeElement)).toBe(true);
  });

  it("未选中的页签不是 Tab 停靠点（roving tabindex 与陷阱选择器共处）", async () => {
    await openPanel();
    const dlg = screen.getByTestId("settings");
    const unselected = screen.getByTestId("settings-tab-keymap");
    expect(unselected.tabIndex).toBe(-1);
    const stops = [...dlg.querySelectorAll<HTMLElement>("button:not([disabled]):not([tabindex='-1'])")];
    expect(stops).not.toContain(unselected);
  });

  it("关闭后焦点回到打开它的那个控件", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    const opener = screen.getByTestId("sidebar-toggle");
    opener.focus();
    expect(document.activeElement).toBe(opener);
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    // 进入时先落在搜索框（F-10：打开即可搜）
    await waitFor(() => expect(screen.getByTestId("settings-search")).toBe(document.activeElement));
    fireEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("焦点陷阱不破坏 Escape 的既有语义", async () => {
    await openPanel();
    const search = screen.getByTestId("settings-search");
    search.focus();
    fireEvent.keyDown(search, { key: "Tab" });
    expect(screen.getByTestId("settings")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 无结果态（§5.6 「设置搜索无结果」）与恢复默认（F-10 最后一格）         */
/* ------------------------------------------------------------------ */

describe("F-10 无结果态与恢复默认确认", () => {
  it("无结果给出标题 + 说明 + 可点击的复原入口", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "zzzz-no-such-setting" } });
    expect(screen.getByTestId("settings-empty").textContent).toBe(t("settings.empty"));
    expect(screen.getByText(t("settings.emptyHint"))).toBeTruthy();
    const btn = screen.getByTestId("settings-clear-search");
    expect(btn.textContent).toBe(t("settings.clearSearch"));
    // 三格不能糊成一坨：标题里不含说明文字
    expect(screen.getByTestId("settings-empty").textContent).not.toContain(t("settings.emptyHint"));
    // 无结果时也不留一条指向空分区的导航
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("复原入口清空搜索并把焦点交回搜索框", async () => {
    await openPanel();
    const search = screen.getByTestId("settings-search");
    fireEvent.change(search, { target: { value: "zzzz" } });
    fireEvent.click(screen.getByTestId("settings-clear-search"));
    expect(search).toHaveValue("");
    expect(screen.getByTestId("set-theme")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("settings-search")).toBe(document.activeElement));
  });

  it("恢复默认先问再动，且确认条不新增一个主行动按钮", async () => {
    await openPanel();
    fireEvent.click(screen.getByTestId("settings-reset"));
    const confirm = screen.getByTestId("settings-reset-confirm");
    expect(confirm.textContent).toContain(t("settings.resetConfirm"));
    expect(screen.queryByTestId("settings-reset")).toBeNull();
    expect(within(confirm).getByTestId("settings-reset-yes").className).toContain("settings__btn--danger");
    // 只有「完成」是主行动（《02》底部条），确认里的「恢复默认」是危险色不是 accent
    expect(within(confirm).getByTestId("settings-reset-yes").className).not.toContain("settings__btn--go");
    expect(screen.getByTestId("settings-close").className).toContain("settings__btn--go");
  });

  it("头部关闭关掉对话框，且有可及名称", async () => {
    await openPanel();
    const x = screen.getByTestId("settings-x");
    expect(x).toHaveAccessibleName(t("common.close"));
    fireEvent.click(x);
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });

  it("底部按钮是「完成」（《02》：唯一主行动）且关掉对话框", async () => {
    await openPanel();
    const done = screen.getByTestId("settings-close");
    expect(done.textContent).toBe(t("common.done"));
    fireEvent.click(done);
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 裁决 19：常量在运行时确实发布成了自定义属性                            */
/* ------------------------------------------------------------------ */

describe("布局常量在真实节点上可见", () => {
  it("dialog 的 style 把每个 --set-* 写出来（app.css 的 fallback 只是兜底）", async () => {
    await openPanel();
    const style = screen.getByTestId("settings").getAttribute("style") ?? "";
    for (const [name, value] of Object.entries(SETTINGS_CSS_VARS)) {
      expect(style, `${name} not published`).toContain(`${name}: ${value}`);
    }
  });

  it("开关仍是原生 checkbox（角色/键盘），轨道只是隐藏装饰", async () => {
    await openPanel();
    const row = screen.getByTestId("set-wordWrap");
    const box = within(row);
    const input = box.getByRole("checkbox") as HTMLInputElement;
    expect(input.className).toContain("settings__check");
    const before = useSettings.getState().settings.wordWrap;
    fireEvent.click(input);
    expect(useSettings.getState().settings.wordWrap).toBe(!before);
    // 装饰节点不得对读屏可见，否则会读出第二个「复选框」
    const track = row.querySelector(".settings__toggle");
    expect(track).toBeTruthy();
    expect(track!.getAttribute("aria-hidden")).toBe("true");
    expect(box.queryAllByRole("checkbox")).toHaveLength(1);
  });
});
