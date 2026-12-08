/**
 * 《01》 §5.7 键盘路径验收 —— 「不碰鼠标可完成 打开文件夹 → 打开文件 → 切三模式 →
 * 查找 → 替换 → 保存 → 切主题 → 打开设置 → 修改字号 → 关闭设置」。
 *
 * 这一条验收在 §5.7 里写了一行，此前**没有任何测试覆盖**：其它测试各管一段
 * （m8-keymap 证明键位表本身、p1-settings-dom 证明焦点环、m2-commands 证明命令总线），
 * 但没人按顺序把这十个动作连起来走一遍。拆开都过、连起来断，正是这类验收存在的理由
 * —— 「查找」把焦点留在查找条里，后续按键要能穿过 keymap.ts 的 INPUT_SAFE 白名单；
 * 「打开设置」把焦点关进对话框，之后还能不能 Escape 出来也只有连着走才知道。
 *
 * 两个动作在 jsdom 里无法逐字照做，各有真实替代并注明原因：
 *
 *  - 「打开文件夹」：宿主文件夹选择器 `bridge().openFolder()` 在真实运行时是原生对话框，
 *    不在页面焦点树内，任何 DOM 测试都碰不到它。这里断的是它唯一可键盘触达的入口
 *    （欢迎页按钮 + Enter）真的能改变工作区；原生对话框归真机验收（§6.4）。
 *  - 「修改字号」用设置页的字号输入框（Enter 提交），不用滑块：jsdom 既不实现
 *    `type=range` 也不实现 `type=number` 的**原生**步进（实测 ArrowRight 后 value 仍是
 *    初值）。但 NumberRow 自带 `onKeyDown` 的 Enter 提交（settings.tsx），所以这一步
 *    仍是真键盘路径。Ctrl+= 作为《00》附录 A 的等价路径在下面单独断言。
 *
 * Enter 激活按钮走 `userEvent`：jsdom 里 `fireEvent.keyDown(el, { key: "Enter" })`
 * **不产生** click（实测点击次数为 0），只有 userEvent 补上浏览器的激活行为。用
 * fireEvent 假装按钮可被 Enter 触发，等于把验收建立在一条不真实的语义上。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App, __resetSessionGate } from "../src/App";
import { runCommand } from "../src/app/commands";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";
import { useWorkspace } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { DEFAULT_SETTINGS, DEFAULT_FONT_SIZE, RANGES, useSettings } from "../src/app/settings";
import { editorSessions } from "../src/editor/sessions";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";

/** Fire a chord the way the global keymap listens for it (capture phase on window). */
function chord(key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): void {
  fireEvent.keyDown(window, { key, ctrlKey: mods.ctrl, shiftKey: mods.shift, altKey: mods.alt });
}

/**
 * Fire a key at the element that actually owns it. Not cosmetic: `keymap.ts`
 * listens on window, but the tree's ArrowDown/Enter and the panels' Enter/Esc
 * are React `onKeyDown` on the widget itself — an event dispatched on window
 * never reaches them (实测 tree 的 aria-selected 保持不变). This helper is the
 * honest version of "the focus is here, so the key goes here"; it still bubbles
 * to window, so it exercises the global keymap on the way.
 */
function type(el: HTMLElement, key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): void {
  el.focus();
  fireEvent.keyDown(el, { key, ctrlKey: mods.ctrl, shiftKey: mods.shift, altKey: mods.alt });
}

/**
 * Query the palette and Enter the row it leaves. Enter is dispatched on the input
 * because that is where the focus actually is — the palette handles it in the
 * input's own `onKeyDown`, so a window-level Enter would prove nothing.
 *
 * Two things are asserted about the top row, not just that the command appears
 * somewhere in the list: it must *be* the command the query named (Enter acts on
 * `lines[sel]`, and every new query resets `idx` to 0, so the ranked-first row is
 * the one that runs — `commandPalette.tsx`), and it must be enabled. A greyed top
 * row would land here as 「按了没反应」, which is the FR-nav-06 failure this file
 * exists to catch, so the enabled check is part of the assertion rather than an
 * assumption. Uniqueness of the *hit count* is asserted at the call site below.
 */
async function runViaPalette(query: string, cmd: string): Promise<void> {
  chord("P", { ctrl: true, shift: true });
  const input = await waitFor(() => screen.getByTestId("cmd-input") as HTMLInputElement);
  fireEvent.change(input, { target: { value: query } });
  const top = await waitFor(() => {
    const el = screen.getByTestId("cmd-list");
    if (!el.querySelector(`[data-cmd="${cmd}"]`)) throw new Error(`命令面板没有 "${query}" → ${cmd}`);
    const first = el.querySelector(".quick__row");
    if (!first) throw new Error(`"${query}" 零命中`);
    return first;
  });
  expect(top.getAttribute("data-cmd"), `"${query}" 的第一行就是回车要跑的那条`).toBe(cmd);
  expect(top.getAttribute("data-enabled"), "回车目标不可用就是「按了没反应」").toBe("1");
  type(input, "Enter");
  await waitFor(() => expect(screen.queryByTestId("cmd-input")).toBeNull());
}

/** Close whatever panel is open the way a keyboard user does: Esc on the focused widget. */
async function pressEscape(): Promise<void> {
  const focused = document.activeElement;
  // 面板的 Escape 挂在各自输入框的 onKeyDown（commandPalette.tsx），关面板必须打在输入框上；
  // 设置面板挂在 window 捕获上（settings.tsx），必须打在 window 上。两者都打一遍。
  if (focused && focused !== document.body) fireEvent.keyDown(focused, { key: "Escape" });
  fireEvent.keyDown(window, { key: "Escape" });
}

const saveState = (): string | null => screen.getByTestId("status-save").getAttribute("data-state");

beforeEach(async () => {
  __resetSessionGate();
  const b = createWebBridge({ seed: { "alpha.md": "alpha\nbeta\nalpha\ngamma\n", "beta.md": "# Beta\n" } });
  setBridge(b);
  await b.watchRoot("/Root");
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", sidebarOpen: true });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
});

afterEach(() => cleanup());

describe("§5.7 键盘路径验收：不碰鼠标走完全流程", () => {
  it("十个动作连着走通，每一步都有可断言的状态变化", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId("app-shell");

    /* 1. 打开文件夹 —— 欢迎页入口用 Enter 触发。 */
    const openFolder = await screen.findByTestId("welcome-open-folder");
    openFolder.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(useWorkspace.getState().rootPath).toBe("/Root"));
    await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());

    /* 2. 打开文件 —— ↓ 选中、Enter 打开（§5.4 文件树键盘契约）。 */
    const tree = screen.getByTestId("tree");
    type(tree, "ArrowDown");
    await waitFor(() => expect(screen.getByTestId("tree-alpha.md").getAttribute("aria-selected")).toBe("true"));
    type(tree, "Enter");
    await waitFor(() => expect(useTabs.getState().activeId).toBeTruthy());
    const activeId = useTabs.getState().activeId!;
    await waitFor(() => expect(editorSessions.get(activeId)?.view).toBeTruthy());

    /* 3. 切三模式 —— Ctrl+Alt+1/2/3，逐个确认 aria-pressed 跟着走。 */
    for (const [key, mode] of [
      ["1", "source"],
      ["2", "split"],
      ["3", "live"],
    ] as const) {
      chord(key, { ctrl: true, alt: true });
      await waitFor(() => expect(useMode.getState().mode).toBe(mode));
      expect(screen.getByTestId(`mode-${mode}`)).toHaveAttribute("aria-pressed", "true");
    }

    /* 4. 查找 —— Ctrl+H 打开带替换的查找条，输入 pattern，计数播报。 */
    chord("h", { ctrl: true });
    const replaceInput = (await waitFor(() => screen.getByTestId("findbar-replace"))) as HTMLInputElement;
    const pattern = screen.getByTestId("findbar-pattern") as HTMLInputElement;
    fireEvent.change(pattern, { target: { value: "alpha" } });
    await waitFor(() => expect(screen.getByTestId("findbar-count").textContent).toContain("2"));
    // §5.7 4.1.3：计数在焦点不变时变化，只能靠 live region 播报
    expect(screen.getByTestId("findbar-count")).toHaveAttribute("aria-live", "polite");

    /* 5. 替换 —— 走命令面板，证明键盘能触达**没有键位**的命令。 */
    fireEvent.change(replaceInput, { target: { value: "ALPHA" } });
    await runViaPalette("全部替换", "find.replaceAll");
    await waitFor(() => expect(editorSessions.getText(activeId)).toContain("ALPHA"));
    expect(editorSessions.getText(activeId)).not.toMatch(/^alpha$/m);
    // 一次替换事务必须立刻反映为未保存
    await waitFor(() => expect(saveState()).toBe("dirty"));

    /* 6. 保存 —— Ctrl+S，并确认真的落盘。 */
    chord("s", { ctrl: true });
    await waitFor(() => expect(saveState()).toBe("saved"));
    const onDisk = await bridge().readFile("/Root/alpha.md");
    expect(onDisk.text).toContain("ALPHA");

    /* 7. 切主题 —— 附录 A 未给它分配键位，所以走面板；验收的是「不碰鼠标」。 */
    const themeBefore = screen.getByTestId("app-shell").getAttribute("data-theme-id");
    await runViaPalette("浅色", "view.themeToggle");
    await waitFor(() =>
      expect(screen.getByTestId("app-shell").getAttribute("data-theme-id")).not.toBe(themeBefore),
    );

    /* 8. 打开设置。 */
    await runViaPalette("设置", "view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());

    /* 9. 修改字号 —— 在字号输入框里键入新值并用 Enter 提交。 */
    const num = within(screen.getByTestId("set-fontSize")).getByRole("spinbutton") as HTMLInputElement;
    const next = DEFAULT_FONT_SIZE + 2;
    num.focus();
    fireEvent.change(num, { target: { value: String(next) } });
    fireEvent.keyDown(num, { key: "Enter" });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(next));

    /* 10. 关闭设置 —— 实时表面没有「确定/取消」，Escape 即关闭且改动保留。 */
    await pressEscape();
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    expect(useSettings.getState().settings.fontSize).toBe(next);
  });

  it("路径上的每条替代通道也都键盘可达", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId("app-shell");

    // 欢迎页两个入口是真按钮：可 Tab 到、Enter 可激活，不依赖 pointer 事件。
    // Tab 到 + Enter 激活，正好是「不碰鼠标」的两个原语。
    await user.tab();
    const tabbable = ["welcome-open-folder", "welcome-open-file"].filter((id) =>
      screen.queryByTestId(id),
    );
    expect(tabbable.length, "欢迎页至少给出一个可键盘触达的打开入口").toBeGreaterThan(0);
    for (const id of tabbable) {
      const el = screen.getByTestId(id);
      expect(el.tagName).toBe("BUTTON");
      expect(el).toBeEnabled();
      expect(el.tabIndex).toBeGreaterThanOrEqual(0);
    }

    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());

    // 字号是原生 number：步进箭头/滚轮之外，Enter 由组件自己收口（SC 2.1.1）
    const num = within(screen.getByTestId("set-fontSize")).getByRole("spinbutton") as HTMLInputElement;
    expect(num.type).toBe("number");
    expect(num.min).toBe(String(RANGES.fontSize.min));
    expect(num.max).toBe(String(RANGES.fontSize.max));
    // 读屏要念得出「字号」而不是「数字字段」：标签必须用 for 绑到控件
    expect(num.id).toBeTruthy();
    expect(screen.getByTestId("set-fontSize").querySelector(`label[for="${num.id}"]`)).toBeTruthy();

    // Ctrl+= 与字号框落在同一个 fontSize 上：两条路都能改，键盘用户不必先找控件
    const before = useSettings.getState().settings.fontSize;
    chord("=", { ctrl: true });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(before + 1));

    // 面板开着时焦点在输入框里，Esc 必须能收口 —— 否则「打开面板」成了陷阱
    chord("P", { ctrl: true, shift: true });
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    await pressEscape();
    await waitFor(() => expect(screen.queryByTestId("cmd-input")).toBeNull());
  });

  it("面板查询各自唯一命中，Enter 的目标不含糊", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    // 命中数与「第一行是哪条」一起断言：前者是「这条查询只说一件事」，后者是「回车落在
    // 我说的那条」。「全部替换」必须只有一条——R-05 的命令刻意叫 全局替换（裁决 50 的
    // 原名），因为任何「全部替换」的子序列都会连命中两条命令，那时回车就成了掷骰子。
    for (const [query, cmd, hits] of [
      ["全部替换", "find.replaceAll", 1],
      ["浅色", "view.themeToggle", 1],
      ["设置", "view.settings", 1],
    ] as const) {
      chord("P", { ctrl: true, shift: true });
      const input = await waitFor(() => screen.getByTestId("cmd-input") as HTMLInputElement);
      fireEvent.change(input, { target: { value: query } });
      const list = await waitFor(() => {
        const el = screen.getByTestId("cmd-list");
        if (!el.querySelector(`[data-cmd="${cmd}"]`)) throw new Error(`未命中 ${cmd}`);
        return el;
      });
      expect(list.querySelectorAll(".quick__row"), `"${query}" 命中数`).toHaveLength(hits);
      const top = list.querySelector(".quick__row")!;
      expect(top.getAttribute("data-cmd"), `"${query}" 的第一行`).toBe(cmd);
      fireEvent.keyDown(input, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("cmd-input")).toBeNull());
    }
  });
});
