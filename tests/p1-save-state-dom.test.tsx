/**
 * F-16 —— 状态栏的保存状态格（《01》§5.4 StatusBar「保存状态 aria-live=polite」/ §6.4
 * 「状态栏显示保存状态」+ §7 P1「查找计数、保存状态通过 aria-live 播报」/ 《02》 画板 2
 * 左端「已保存 14:32 + 面包屑」、画板 5「收缩为保存状态 + 路径 + 行列 + 模式」）。
 *
 * 三态判定在 `p1-save-state.test.ts` 里穷举过；这里只测它作为**界面**的部分：文本跟着真实
 * 编辑/保存动作走、时间只在已保存时出现、窄屏不消失、以及屏幕阅读器能听见它换态。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { runCommand } from "../src/app/commands";
import { openFile, useWorkspace } from "../src/fs/docs";
import { useConflict } from "../src/fs/conflict";
import { editorSessions } from "../src/editor/sessions";
import { statusCells } from "../src/app/breakpoints";
import { t } from "../src/i18n";

function saveCell(): HTMLElement {
  return within(screen.getByTestId("statusbar")).getByTestId("status-save");
}

async function mountDoc(name = "a.md", text = "# hi\n"): Promise<string> {
  setBridge(createWebBridge({ seed: { [name]: text } }));
  render(<App />);
  await screen.findByTestId("app-shell");
  await openFile("/Root/" + name);
  await screen.findByTestId("editor-input");
  const id = useTabs.getState().activeId!;
  await waitFor(() => expect(useTabs.getState().byId(id)!.savedMtimeMs).toBeGreaterThan(0));
  return id;
}

/** 只有壳、没有文档：untitled 缓冲区要由真实命令产生，所以壳必须先挂起来。 */
async function mountShell(): Promise<void> {
  setBridge(createWebBridge({ seed: { "a.md": "# a\n", "b.md": "# b\n" } }));
  render(<App />);
  await screen.findByTestId("app-shell");
}

/** 打一次真实的编辑事务 —— 与用户敲一个字符走的是同一条路（dirty 由 CM 派生）。 */
function type(tabId: string, str = "x"): void {
  editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: str } }));
}

/** 视图挂载后事务才会经过 `onDocChanged`，dirty 才是真出来的。 */
async function typeAfterMount(tabId: string, str = "x"): Promise<void> {
  await screen.findByTestId("editor-input");
  type(tabId, str);
}

async function expectState(state: string, text?: string): Promise<void> {
  await waitFor(() => expect(saveCell().getAttribute("data-state")).toBe(state));
  if (text !== undefined) expect(saveCell().textContent).toBe(text);
}

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useConflict.setState({ list: [] });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("F-16 the save cell follows what the user actually did", () => {
  it("打开磁盘上的文件就是已保存，并且带落盘时刻（《02》 画板 2「已保存 14:32」）", async () => {
    await mountDoc();
    await expectState("saved");
    const label = t("status.saved");
    expect(saveCell().textContent).toMatch(new RegExp(`^${label} \\d{2}:\\d{2}$`));
    // hover 与可见文本同一句话：这一格没有藏起来的第二答案
    expect(saveCell().getAttribute("title")).toBe(saveCell().textContent);
  });

  it("敲一个字立刻变未保存，而且不再报时间", async () => {
    const id = await mountDoc();
    type(id);
    // 「14:32」属于上一次落盘；内容已经不等了，继续显示时间就是假信息
    await expectState("dirty", t("status.dirty"));
    expect(saveCell().textContent).not.toMatch(/\d/);
  });

  it("Ctrl+S 之后回到已保存，时间也回来", async () => {
    const id = await mountDoc();
    type(id);
    await expectState("dirty");
    await runCommand("file.save");
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(false));
    await expectState("saved");
    expect(saveCell().textContent).toMatch(new RegExp(`^${t("status.saved")} \\d{2}:\\d{2}$`));
  });

  it("另存为之后从未保存翻成已保存（untitled → 有路径）", async () => {
    await mountShell();
    await runCommand("file.new");
    const unt = useTabs.getState().activeId!;
    // 全新的 untitled：dirty=false，但它不在磁盘上 —— 说「已保存」是假话
    expect(useTabs.getState().byId(unt)!.dirty).toBe(false);
    await expectState("dirty", t("status.dirty"));
    await typeAfterMount(unt, "fresh\n");
    await runCommand("file.saveAs"); // web bridge 的 picker 固定回答 /Root/saved.md
    await waitFor(() => expect(useTabs.getState().byId(unt)!.path).toBe("/Root/saved.md"));
    await expectState("saved");
  });

  it("磁盘被外部改动时显示冲突，压过未保存", async () => {
    const id = await mountDoc();
    type(id);
    await expectState("dirty");
    useConflict.getState().add(id, "/Root/a.md");
    await expectState("conflict", t("status.conflict"));
  });

  it("解决冲突（保留我的并写盘）后回到已保存", async () => {
    const id = await mountDoc();
    type(id);
    useConflict.getState().add(id, "/Root/a.md");
    await expectState("conflict");
    await runCommand("file.save");
    await expectState("saved");
  });

  it("切换标签时这一格说的是当前文档，不是上一个", async () => {
    await mountShell();
    await openFile("/Root/a.md");
    await screen.findByTestId("editor-input");
    const a = useTabs.getState().activeId!;
    await waitFor(() => expect(useTabs.getState().byId(a)!.savedMtimeMs).toBeGreaterThan(0));
    await typeAfterMount(a);
    await expectState("dirty");
    await openFile("/Root/b.md");
    await screen.findByTestId("editor-input");
    await expectState("saved");
    // 回到 a 仍然是那个没保存的 a —— 状态跟着标签走，不是跟着「最后一次动作」走
    useTabs.getState().setActive(a);
    await expectState("dirty");
  });
});

describe("F-16 the cell is 一级 and talks to screen readers", () => {
  it("没有文档时整格消失（无状态可报），而不是显示「已保存」", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "# a\n" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(within(screen.getByTestId("statusbar")).queryByTestId("status-save")).not.toBeInTheDocument();
  });

  it("任何宽度都不收缩（§5.5.1 一级 / 画板 5 收缩清单里保留它）", () => {
    for (const w of [320, 480, 560, 599, 760, 900, 1024, 2560]) {
      expect(statusCells(w).save, "保存状态 must survive " + w).toBe(true);
    }
  });

  it("换态通过 aria-live=polite 播报（§6.4「保存状态通过 aria-live 播报」）", async () => {
    const id = await mountDoc();
    const cell = saveCell();
    expect(cell.getAttribute("role")).toBe("status");
    expect(cell.getAttribute("aria-live")).toBe("polite");
    // atomic：只补读一个「14:32」听不出状态换了，整句重读才知道
    expect(cell.getAttribute("aria-atomic")).toBe("true");
    const before = cell.textContent!;
    type(id);
    await expectState("dirty");
    expect(saveCell().textContent).not.toBe(before);
    // 同一个 DOM 节点：live region 换节点等于没有播报
    expect(saveCell()).toBe(cell);
  });

  it("状态在 DOM 上（data-state），样式才有得可分（§5.3.6 状态不只靠颜色）", async () => {
    const id = await mountDoc();
    expect(saveCell().className).toContain("statusbar__save");
    expect(saveCell().getAttribute("data-state")).toBe("saved");
    type(id);
    await waitFor(() => expect(saveCell().getAttribute("data-state")).toBe("dirty"));
    expect(saveCell().textContent).toBe(t("status.dirty")); // 文字本身就说出状态
  });
});
