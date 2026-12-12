/**
 * C-13 —— 阅读时长在状态栏的那一格（《04》§3 C-13 / §5.8 / 裁决 58）。
 *
 * 纯函数（÷ 速度、<1、取整、格式）在 `p3-reading-time.test.ts` 里测；这里测的是它作为
 * **界面**的部分：紧挨文件大小格之后、编码格之前（同一把 `cells.words` 二级门控），
 * 只读同一份 `length`（不新增扫描），并跟随二级收缩一起消失。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi, useEditorInfo } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { openFile, useWorkspace } from "../src/fs/docs";

const ZH_DOC = "这是一段中文，用来验证字数统计是否正确。".repeat(90); // 1620 字 / 0 词 → 1620/350 ≈ 4.6 分钟 → 4
const EN_DOC = "alpha beta gamma delta epsilon zeta eta theta iota kappa ".repeat(40); // 400 词 → 400/220 ≈ 1.8 → 1
const MIXED_DOC = "# 标题\n\nSome english words 和中文混排 together `code` 代码\n"; // 9 字 / 5 词

function readingCell(): HTMLElement {
  return within(screen.getByTestId("statusbar")).getByTestId("status-reading");
}

async function openSeedDoc(name: string, text: string): Promise<void> {
  setBridge(createWebBridge({ seed: { [name]: text } }));
  render(<App />);
  await screen.findByTestId("app-shell");
  await openFile("/Root/" + name);
  await screen.findByTestId("editor-input");
}

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useEditorInfo.setState({ line: 1, col: 1, length: { chars: 0, words: 0, cjkDominant: false, bytes: 0 } });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear();
  window.innerWidth = 1280; // 一级宽度，二级格（字数/编码/语言/阅读时长）全部可见
});

afterEach(() => {
  cleanup();
});

describe("C-13 statusbar reading-time cell", () => {
  it("中文文档显示「阅读 4 分钟」（1620 ÷ 350 ≈ 4.6 → 向下取整 4）", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await waitFor(() => expect(readingCell().textContent).toBe("阅读 4 分钟"));
    // hover 给同一次 readingMinutes 的「第二口径」——中文/英文各自读多久（与字数格 hover
    // 同一种说明形态）。纯中文文档没有另一半，不展示分割（同 lengthTitle 的门控）。
    expect(readingCell().getAttribute("title")).toBe("4 分钟");
    expect(readingCell().getAttribute("aria-label")).toBe(readingCell().getAttribute("title"));
  });

  it("英文文档显示「阅读 1 分钟」（400 ÷ 220 ≈ 1.8 → 1）", async () => {
    await openSeedDoc("en.md", EN_DOC);
    await waitFor(() => expect(readingCell().textContent).toBe("阅读 1 分钟"));
    // 纯英文 400 词 ÷ 220 ≈ 1.8 → 1；没有中文部分，不显示分割
    expect(readingCell().getAttribute("title")).toBe("1 分钟");
  });

  it("混排文档 hover 分脚本给出两个分钟数（9 字 ÷ 350 ≈ 0.03 + 5 词 ÷ 220 ≈ 0.02 → <1 分钟）", async () => {
    await openSeedDoc("mix.md", MIXED_DOC);
    await waitFor(() => expect(readingCell().textContent).toBe("<1 分钟"));
    // 总时长 <1：主标签用「<1 分钟」，分割里各自 <1 也归 0（floor），所以 title 是
    // 「<1 分钟 · 中文 0 分钟 · 英文 0 分钟」——分割的意义在于「两种脚本都有内容」时
    // 解释总和，而不是精确到分钟以下的算术。
    expect(readingCell().getAttribute("title")).toContain("中文 0 分钟");
    expect(readingCell().getAttribute("title")).toContain("英文 0 分钟");
  });

  it("紧挨文件大小格之后、编码格之前，与字数共用同一把 `cells.words` 二级门控", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await screen.findByTestId("status-cursor");
    const ids = Array.from(screen.getByTestId("statusbar").querySelectorAll(".statusbar__right > *")).map((el) =>
      el.getAttribute("data-testid") ?? el.getAttribute("aria-label"),
    );
    expect(ids).toEqual([
      "status-cursor",
      "status-words",
      "status-reading",
      "status-encoding",
      "status-lang",
      "modeswitch",
      "status-zoom",
    ]);
  });

  it("没有打开的文档时整格不渲染（同 status-words 的 hasDoc 门控）", async () => {
    // —— 与 m1-statusbar 的 no-tab 用例同构：beforeEach 已清空 tabs，直接渲染空会话
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(within(screen.getByTestId("statusbar")).queryByTestId("status-reading")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("statusbar")).queryByTestId("status-words")).not.toBeInTheDocument();
  });
});
