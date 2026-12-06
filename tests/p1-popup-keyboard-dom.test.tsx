/**
 * §5.4 弹层菜单键盘契约（DOM 级）— `panels/popupMenu.ts` 那份共享 hook 的见证。
 *
 * 规格出处是 docs/design/01-体验优化设计文档.md 第 591–602 行的 §5.4 控件表：`menu` 这套
 * 语义分散在 MenuBar 行（←/→/↑/↓/Esc、`aria-haspopup/expanded`）、PreviewToolbar 行
 * （溢出菜单、图标按钮 `aria-label`+tooltip）与 MobileToolbar 行（名称完整）里。
 * `p1-menubar-keyboard-dom.test.tsx` 守的是 menubar 那一支：六个标题共享一个 roving
 * Tab 停靠点、←/→ 换列。本文件守的是另一支 —— **从上下文动作打开的弹层**（树右键、
 * 标签右键、预览「⋯」、移动端「⋯」）。四者共用一个 hook，因此一份按键断言就是四份实现
 * 的见证；APG 把两支分开写得很清楚：「if the `menubar` were not present, e.g., the menus
 * were opened from a menubutton, Right Arrow would not do anything」。
 *
 * 断言为什么是诚实的：
 *  - 按键一律派发到 `role="menu"` 容器或其内的行（React `onKeyDown` 挂在容器上、事件从行
 *    冒泡上来），不是凭空向 window 派发。Escape 反过来**只**测 window 派发：hook 把 Esc 挂
 *    在 window 的捕获阶段，为的是焦点飘走（alt-tab 后 `activeElement` 是 `<body>`）时弹层
 *    仍关得掉 —— 那正是它唯一的位置。
 *  - 焦点断言看 `document.activeElement` 本身。jsdom 里 Tab 不会自己移动焦点，所以 Tab 那例
 *    断言的是 hook 自己做的那两件事（关掉弹层 + 把焦点交回触发者），不是浏览器的默认行为。
 *  - 回绕**不存在**是设计而非疏漏：↑/↓ 在两端夹住，Home/End 补上两端，与 menubar 那一支
 *    同源同判（APG「If arrow key wrapping is not supported, moves focus to the first item」）。
 *  - ←/→ 断言为「无操作」，理由同上引 APG 那句：弹层没有兄弟菜单，一个被吞掉的键比从未
 *    接管过的键更糟。
 *  - 挂载用整个 `<App/>`：这条契约的主体是「弹层与它打开的位置之间」的焦点交接，owner /
 *    trigger 都得来自真实渲染；单独挂 `<TabBar/>` 会让「关掉后焦点回到哪」变成一个由测试
 *    自己提供的答案。
 *
 * 角色与分组（`menuitemcheckbox`、`role="group"` 的名字）不在这里测：那取决于弹层里装了
 * 哪些控件，也就是取决于宽度带，归 `p1-preview-toolbar-dom.test.tsx`（它已有驱动带宽度的
 * 假 ResizeObserver）。本文件只管按键与焦点。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, waitFor, act, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { openFile } from "../src/fs/docs";
import { t } from "../src/i18n";

const DOC = "# Alpha\n\npara one\n";

/** The rows of the open tab-strip popup, in DOM order — the census the hook walks. */
const tabRows = (): HTMLElement[] =>
  Array.from(screen.getByTestId("tab-ctxmenu").querySelectorAll<HTMLElement>("button"));

const active = (): Element | null => document.activeElement;

/** Drop DOM focus the way alt-tab does: the element loses it, nothing else gains it. */
const blurFocus = (): void => {
  act(() => (document.activeElement as HTMLElement | null)?.blur?.());
  expect(document.activeElement).toBe(document.body);
};

async function openTwoTabs(): Promise<string[]> {
  const a = await openFile("/Root/alpha.md");
  const b = await openFile("/Root/beta.md");
  if (!a.ok || !b.ok) throw new Error("the fixtures must open");
  return [a.doc.tabId, b.doc.tabId];
}

/** Right-click a tab and wait until the popup has taken focus on its first row. */
async function openTabMenu(tabId: string): Promise<HTMLElement> {
  fireEvent.contextMenu(screen.getByTestId(`tab-${tabId}`));
  const menu = await screen.findByTestId("tab-ctxmenu");
  await waitFor(() => expect(active()).toBe(tabRows()[0]));
  return menu;
}

async function openPreviewMenu(): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId("preview-more"));
  const menu = await screen.findByTestId("preview-more-menu");
  await waitFor(() => expect(active()).toBe(screen.getByTestId("preview-copy-html")));
  return menu;
}

async function mountSplit(): Promise<void> {
  const r = await openFile("/Root/alpha.md");
  if (!r.ok) throw new Error("the fixture must open");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
  fireEvent.click(screen.getByTestId("mode-split"));
  await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
}

beforeEach(async () => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC, "beta.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], dirtyAsk: null });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await openTwoTabs();
});

afterEach(() => {
  cleanup();
});

describe("§5.4 弹层菜单：打开即把焦点交给第一行", () => {
  it("右键打开后焦点已在首个菜单项上，且每行都不进 Tab 序列", async () => {
    const menu = await openTabMenu(useTabs.getState().tabs[0]!.id);
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("aria-label")).toBe(t("ctx.tabMenu"));
    // APG: 「Each item in the menu has `tabindex` set to `-1`」 — one Tab leaves, it does not walk.
    expect(tabRows().every((r) => r.getAttribute("tabindex") === "-1")).toBe(true);
    expect(tabRows().map((r) => r.getAttribute("role"))).toEqual([
      "menuitem",
      "menuitem",
      "menuitem",
      "menuitem",
    ]);
    // 「A `separator` in a menu is not focusable or interactive」
    const sep = menu.querySelector('[role="separator"]');
    expect(sep).toBeTruthy();
    expect(sep!.getAttribute("tabindex")).toBeNull();
  });
});

describe("§5.4 弹层菜单：↑/↓ 夹住、Home/End 到两端、←/→ 不接管", () => {
  it("↓ 走到底就停住，↑ 原路走回头，顶端也停住（不回绕）", async () => {
    await openTabMenu(useTabs.getState().tabs[0]!.id);
    const rows = tabRows();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(active()).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "ArrowDown" });
    expect(active()).toBe(rows[2]);
    for (let i = 0; i < 3; i++) fireEvent.keyDown(rows[rows.length - 1]!, { key: "ArrowDown" });
    expect(active()).toBe(rows[rows.length - 1]);
    fireEvent.keyDown(rows[rows.length - 1]!, { key: "ArrowUp" });
    expect(active()).toBe(rows[rows.length - 2]);
    for (let i = 0; i < rows.length + 2; i++) {
      fireEvent.keyDown(active() as HTMLElement, { key: "ArrowUp" });
    }
    expect(active()).toBe(rows[0]);
  });

  it("Home/End 直达首尾（17 行的菜单不能只能逐格走）", async () => {
    await openTabMenu(useTabs.getState().tabs[0]!.id);
    const rows = tabRows();
    fireEvent.keyDown(rows[0]!, { key: "End" });
    expect(active()).toBe(rows[rows.length - 1]);
    fireEvent.keyDown(rows[rows.length - 1]!, { key: "Home" });
    expect(active()).toBe(rows[0]);
  });

  it("←/→ 是无操作：弹层没有兄弟菜单，被吞掉的键比未接管的键更糟", async () => {
    await openTabMenu(useTabs.getState().tabs[0]!.id);
    const at = active();
    fireEvent.keyDown(at as HTMLElement, { key: "ArrowRight" });
    expect(active()).toBe(at);
    fireEvent.keyDown(at as HTMLElement, { key: "ArrowLeft" });
    expect(active()).toBe(at);
    expect(screen.getByTestId("tab-ctxmenu")).toBeInTheDocument();
  });

  it("焦点飘到 body 之后按键仍能重新开始行走，而不是被 at === -1 吞掉", async () => {
    const menu = await openTabMenu(useTabs.getState().tabs[0]!.id);
    blurFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(active()).toBe(tabRows()[0]);
  });
});

describe("§5.4 弹层菜单：关闭与焦点归还", () => {
  it("Escape 关掉弹层并把焦点交回右键的那个标签", async () => {
    const tabId = useTabs.getState().tabs[1]!.id;
    await openTabMenu(tabId);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
    await waitFor(() => expect(active()).toBe(document.getElementById(`tab-btn-${tabId}`)));
  });

  it("Escape 在焦点飘走之后依然关得掉（这就是挂在 window 捕获阶段的原因）", async () => {
    await openTabMenu(useTabs.getState().tabs[0]!.id);
    blurFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
  });

  it("Tab 关掉弹层并从打开它的位置继续，而不是回到文档顶部", async () => {
    const tabId = useTabs.getState().tabs[0]!.id;
    await openTabMenu(tabId);
    const first = tabRows()[0]!;
    fireEvent.keyDown(first, { key: "Tab" });
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
    expect(active()).toBe(document.getElementById(`tab-btn-${tabId}`));
  });

  it("弹层自身不抢焦点时 Escape 不该把光标从编辑器里拽出来", async () => {
    // 「谁曾经持有焦点」是 hook 里的 `hadFocus`：没被聚焦过的弹层被关掉，焦点必须留在原处。
    await mountSplit();
    const editor = screen.getByTestId("editor-input").querySelector(".cm-content") as HTMLElement;
    act(() => editor.focus());
    fireEvent.contextMenu(screen.getByTestId(`tab-${useTabs.getState().activeId}`));
    await screen.findByTestId("tab-ctxmenu");
    // 模拟指针用户：菜单打开后焦点仍在编辑器（例如 alt-tab 回来后的状态）
    act(() => editor.focus());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
    expect(active()).toBe(editor);
  });

  it("点弹层外一处关闭；点标签自身也关闭（上下文菜单没有常驻触发者）", async () => {
    const tabId = useTabs.getState().tabs[0]!.id;
    await openTabMenu(tabId);
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());

    fireEvent.contextMenu(screen.getByTestId(`tab-${tabId}`));
    expect(screen.getByTestId("tab-ctxmenu")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId(`tab-${tabId}`));
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
  });

  it("不可用行仍可聚焦、可被方向键走到，按下却不关闭菜单（它正在解释自己为何是灰的）", async () => {
    // 最右一个标签的「关闭右侧标签」是本应用最典型的灰行：它的存在就是「右边没有了」这句话。
    const tabs = useTabs.getState().tabs;
    const menu = await openTabMenu(tabs[tabs.length - 1]!.id);
    const off = within(menu).getByTestId("ctx-tab-close-right");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect((off as HTMLButtonElement).disabled).toBe(false);
    const rows = tabRows();
    fireEvent.keyDown(rows[0]!, { key: "End" });
    expect(active()).toBe(rows[rows.length - 1]);
    fireEvent.keyDown(off, { key: "Enter" });
    fireEvent.click(off);
    expect(screen.getByTestId("tab-ctxmenu")).toBeInTheDocument();
    expect(useTabs.getState().tabs).toHaveLength(tabs.length);
  });
});

describe("§5.4 预览「⋯」：常驻触发者的开合与归还", () => {
  it("Escape 关闭后焦点交回「⋯」，下一次 Tab 从工具条继续而不是文档顶部", async () => {
    await mountSplit();
    await openPreviewMenu();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).not.toBeInTheDocument());
    await waitFor(() => expect(active()).toBe(screen.getByTestId("preview-more")));
  });

  it("Tab 关闭后焦点同样回到「⋯」（触发者是 owner 缺席时的归还目标）", async () => {
    await mountSplit();
    const menu = await openPreviewMenu();
    fireEvent.keyDown(within(menu).getByTestId("preview-copy-html"), { key: "Tab" });
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).not.toBeInTheDocument());
    expect(active()).toBe(screen.getByTestId("preview-more"));
  });

  it("触发者内部的一按是开合切换，不会被当成「点击外部」而关了又开", async () => {
    await mountSplit();
    await openPreviewMenu();
    fireEvent.mouseDown(screen.getByTestId("preview-more"));
    expect(screen.getByTestId("preview-more-menu")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("preview-more"));
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).not.toBeInTheDocument());
    expect(screen.getByTestId("preview-toolbar").getAttribute("data-more")).toBe("closed");
  });

  it("点预览正文关闭弹层；执行型命令行按下也关闭", async () => {
    await mountSplit();
    let menu = await openPreviewMenu();
    fireEvent.mouseDown(screen.getByTestId("preview-doc"));
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).not.toBeInTheDocument());

    menu = await openPreviewMenu();
    const rows = Array.from(menu.querySelectorAll<HTMLElement>("button"));
    expect(rows.every((r) => r.getAttribute("tabindex") === "-1")).toBe(true);
    // jsdom 未测量 ⇒ wide 带，弹层里只有三条命令行（开关与字号步进仍在 32px 行里），
    // 因此这里按的是「执行型命令」：按下即离开，菜单没有理由留着。
    fireEvent.click(within(menu).getByTestId("preview-copy-html"));
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).not.toBeInTheDocument());
  });
});
