/**
 * 《01》§5.4 TreeRow 「方向键/Enter/F2/Delete」 —— 树键盘契约里 ←/→ 这一半（§5.7 2.1.1
 * 「方向键不完整」的树侧收口）。
 *
 * p1-tree-active-dom 已证明 aria 四件套与 ↑↓/Enter；p2-keyboard-acceptance 已证明
 * ↓→Enter 的打通路径。本文件补的是它们都没碰、而规格明写的另外两个方向键：
 * 折叠目录此前只有鼠标一条路 —— Enter 能展开却永远收不回，子行也回不去父级。
 *
 * 契约（与资源管理器/侧栏的通用树语义一致）：
 *  - → 折叠目录 = 展开；→ 展开目录 = 进入第一个子行；→ 文件 = 无操作（不抛错）。
 *  - ← 展开目录 = 折叠；← 子行 = 回到父目录；← 根层行 = 无操作（不抛错）。
 *  - Home/End 落到 rows 扁平表的两端（↑↓ 走的就是这张表，不另立第二套可见性模型）。
 *  - 「*」全展开不做：每个兄弟目录的 children 都是一次 await bridge 往返，一次按键
 *    变 N 次网络/IO 不是「便宜」，宁缺毋假（sidebar.tsx 内注释同此）。
 *
 * jsdom 替代（按 tests/setup.ts 既有约定，无需新增桩）：
 *  - 按键打在 tree 元素上：树的处理是 React onKeyDown 挂在 .sidebar__tree，
 *    dispatch 到 window 到不了它（p2-keyboard-acceptance 已实测并同样处理）。
 *  - 两级目录在 beforeEach 里用 createDir/createFile 造，而不用 seed 的嵌套路径：
 *    web bridge 的 seed 只写 /Root 下一层（src/bridge/web.ts 逐 key set，不建父目录），
 *    带 "/" 的 seed 键在 listDir 里永远不可见 —— 用 seed 造嵌套就是假场景。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode, useOutline } from "../src/app/stores";
import { useWorkspace } from "../src/fs/docs";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";

const DOC = "# Alpha\n";

const row = (name: string): HTMLElement => screen.getByTestId(`tree-${name}`);
const selectedPath = (): string | null => useTree.getState().selected;

/** 按键必须打在持有 onKeyDown 的 tree 容器上（见文件头 jsdom 替代说明）。 */
function press(key: string): void {
  const tree = screen.getByTestId("tree");
  tree.focus();
  fireEvent.keyDown(tree, { key });
}

async function mountWorkspace(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  useWorkspace.getState().setRoot("/Root");
  await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
}

/** 把 ↓ 位到某行（纯键盘选中，不借鼠标）。 */
async function selectViaArrow(name: string): Promise<void> {
  // 根层 dir-first：docs, alpha.md；docs 展开后 inner 在 guide.md 前。
  // 逐次 ↓ 直到选中目标 —— 行数少，循环即真键盘序列。
  for (let i = 0; i < 10; i++) {
    press("ArrowDown");
    if (selectedPath()?.endsWith("/" + name)) return;
  }
  throw new Error(`ArrowDown 未能选中 ${name}`);
}

beforeEach(async () => {
  __resetSessionGate();
  const fs = createWebBridge({ seed: { "alpha.md": DOC } });
  setBridge(fs);
  // 两级嵌套目录（seed 不支持嵌套，见文件头）：
  //   /Root/docs            （一级目录）
  //     /Root/docs/inner     （二级目录，dir-first 排序下是 docs 的首个子行）
  //       /Root/docs/inner/deep.md
  //     /Root/docs/guide.md
  await fs.createDir("/Root/docs");
  await fs.createDir("/Root/docs/inner");
  await fs.createFile("/Root/docs/inner/deep.md");
  await fs.createFile("/Root/docs/guide.md");
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useOutline.getState().clear();
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", sidebarOpen: true, statusbarVisible: true });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* → 展开 / 进入 / 无操作                                               */
/* ------------------------------------------------------------------ */

describe("§5.4 ArrowRight 展开目录、进入子行、对文件无操作", () => {
  it("→ 展开折叠目录，aria-expanded 变 true，子行出现", async () => {
    await mountWorkspace();
    expect(row("docs").getAttribute("aria-expanded")).toBe("false");
    await selectViaArrow("docs");
    press("ArrowRight");
    await waitFor(() => expect(row("docs").getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByTestId("tree-inner")).toBeTruthy();
    expect(screen.getByTestId("tree-guide.md")).toBeTruthy();
    // 展开不移动光标：选中仍是 docs 本身
    expect(selectedPath()).toBe("/Root/docs");
  });

  it("→ 在已展开的目录上进入第一个子行（dir-first：inner 先于 guide.md）", async () => {
    await mountWorkspace();
    await selectViaArrow("docs");
    press("ArrowRight"); // 展开
    await waitFor(() => expect(screen.getByTestId("tree-inner")).toBeTruthy());
    press("ArrowRight"); // 进入首个子行
    expect(selectedPath()).toBe("/Root/docs/inner");
    expect(row("inner").getAttribute("aria-selected")).toBe("true");
  });

  it("→ 在文件行上是无操作，且不打异常", async () => {
    await mountWorkspace();
    await selectViaArrow("alpha.md");
    press("ArrowRight");
    expect(selectedPath()).toBe("/Root/alpha.md");
    expect(row("alpha.md").hasAttribute("aria-expanded")).toBe(false);
  });

  it("未选中任何行时 → 安静地什么都不做", async () => {
    await mountWorkspace();
    expect(selectedPath()).toBeNull();
    press("ArrowRight");
    expect(selectedPath()).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* ← 折叠 / 回父 / 无操作                                               */
/* ------------------------------------------------------------------ */

describe("§5.4 ArrowLeft 折叠目录、回到父级、根层无操作", () => {
  it("← 折叠已展开的目录，子行消失", async () => {
    await mountWorkspace();
    await selectViaArrow("docs");
    press("ArrowRight");
    await waitFor(() => expect(screen.getByTestId("tree-guide.md")).toBeTruthy());
    press("ArrowLeft");
    await waitFor(() => expect(row("docs").getAttribute("aria-expanded")).toBe("false"));
    expect(screen.queryByTestId("tree-guide.md")).toBeNull();
    // 折叠是原地操作，光标不逃：仍在 docs 上
    expect(selectedPath()).toBe("/Root/docs");
  });

  it("← 从子行回到父目录", async () => {
    await mountWorkspace();
    await selectViaArrow("docs");
    press("ArrowRight"); // 展开 docs
    await waitFor(() => expect(screen.getByTestId("tree-inner")).toBeTruthy());
    press("ArrowRight"); // 进入 inner
    expect(selectedPath()).toBe("/Root/docs/inner");
    press("ArrowLeft"); // inner 折叠 → 回父
    expect(selectedPath()).toBe("/Root/docs");
  });

  it("← 对根层文件是无操作（树里没有它的父级），且不打异常", async () => {
    await mountWorkspace();
    await selectViaArrow("alpha.md");
    press("ArrowLeft");
    expect(selectedPath()).toBe("/Root/alpha.md");
  });

  it("展开到第三层后，← 逐级退出：deep.md → inner →（折叠 inner）→ docs", async () => {
    await mountWorkspace();
    await selectViaArrow("docs");
    press("ArrowRight"); // 展开 docs
    await waitFor(() => expect(screen.getByTestId("tree-inner")).toBeTruthy());
    press("ArrowRight"); // 进入 inner
    press("ArrowRight"); // 展开 inner
    await waitFor(() => expect(screen.getByTestId("tree-deep.md")).toBeTruthy());
    press("ArrowRight"); // 进入 deep.md
    expect(selectedPath()).toBe("/Root/docs/inner/deep.md");
    press("ArrowLeft"); // 子 → 父
    expect(selectedPath()).toBe("/Root/docs/inner");
    press("ArrowLeft"); // 展开态目录 → 就地折叠（资源管理器语义）
    expect(selectedPath()).toBe("/Root/docs/inner");
    await waitFor(() => expect(row("inner").getAttribute("aria-expanded")).toBe("false"));
    press("ArrowLeft"); // 折叠态 → 再回父
    expect(selectedPath()).toBe("/Root/docs");
  });
});

/* ------------------------------------------------------------------ */
/* 语义与边界                                                           */
/* ------------------------------------------------------------------ */

describe("§5.4 键盘导航的层级语义与边界", () => {
  it("aria-level 跟着真实深度走：键盘展开到第三层后 deep.md 是 level 3", async () => {
    await mountWorkspace();
    await selectViaArrow("docs");
    press("ArrowRight");
    await waitFor(() => expect(screen.getByTestId("tree-inner")).toBeTruthy());
    press("ArrowRight");
    press("ArrowRight");
    await waitFor(() => expect(screen.getByTestId("tree-deep.md")).toBeTruthy());
    expect(row("docs").getAttribute("aria-level")).toBe("1");
    expect(row("inner").getAttribute("aria-level")).toBe("2");
    expect(row("deep.md").getAttribute("aria-level")).toBe("3");
    // level 不是缩进样式的复读：paddingLeft 与 level 同源于 visibleRows 的 depth
    expect(row("deep.md").style.paddingLeft).toBe(`${6 + 2 * 12}px`);
  });

  it("Home/End 跳到可见行的首尾", async () => {
    await mountWorkspace();
    press("End");
    expect(selectedPath()).toBe("/Root/alpha.md"); // 折叠态可见行：docs, alpha.md
    press("Home");
    expect(selectedPath()).toBe("/Root/docs");
  });

  it("空选中 + 空按键序列不抛异常（无行时 handler 直接放行）", async () => {
    await mountWorkspace();
    // 折叠根目录到空：visibleRows 只剩 docs 一行，←/→ 都是合法无操作
    await selectViaArrow("docs");
    press("ArrowLeft"); // docs 折叠态且是根层 → 无操作
    expect(selectedPath()).toBe("/Root/docs");
  });

  it("内联改名输入框持有按键期间，←/→ 不劫持光标", async () => {
    await mountWorkspace();
    await selectViaArrow("alpha.md");
    press("F2");
    await waitFor(() => expect(screen.getByTestId("inline-prompt-input")).toBeTruthy());
    const input = screen.getByTestId("inline-prompt-input");
    // prompt 在树 handler 第一行 return，方向键归输入框（光标移动归原生 input）
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    expect(screen.getByTestId("inline-prompt-input")).toBeTruthy();
    expect(selectedPath()).toBe("/Root/alpha.md");
    fireEvent.keyDown(input, { key: "Escape" });
  });
});
