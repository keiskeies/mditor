/**
 * §5.4「MenuBar」键盘与名称契约（DOM 级）。
 *
 * 规格原文（docs/design/01-体验优化设计文档.md 第 591 行，§5.4 控件表 MenuBar 行）：
 *   | MenuBar | 28px；6 菜单；行高 26px | hover/open/disabled |
 *     role=menubar/menuitem；←/→/↑/↓/Esc；aria-haspopup/expanded |
 * 本文件证明第三格的全部内容（键盘五键 + 两个 ARIA 状态 + 角色），外加规格第二格里
 * 此前根本没有实现的那一维：disabled 行。尺寸格（28/26px）由 `p0-target-size.test.ts`
 * 守着，不在此重复。
 *
 * 规范依据是 W3C APG «Menu and Menubar Pattern»（2026-12-06 取，理由详见 menuBar.tsx）。
 * 两处有意偏离，各自都有出处：
 *  - **菜单内 ↑/↓ 不回绕**（APG 写的是 “optionally wrapping”，Windows 与 VS Code 都不回绕）。
 *    因此按 APG 的对应条款补上 Home/End：「If arrow key wrapping is not supported, moves
 *    focus to the first item in the current menu or menubar.」两端仍直达。
 *  - **不可用行仍可聚焦**（原生菜单会跳过灰行）。APG 两处明确：「Disabled menu items are
 *    focusable but cannot be activated」+「When a menu item is disabled, aria-disabled is
 *    set to true」，《00》 裁决 18 对命令面板早已同判（「看不见 vs 看得见但禁用，可发现性
 *    完全不同」）。
 *
 * 断言为什么是诚实的：
 *  - 键事件一律派发在**当前持有 DOM 焦点的那个元素**上——处理器就挂在它身上。实测事实：
 *    `fireEvent.keyDown(window, …)` 到不了组件的 React `onKeyDown`，所以方向键绝不走 window。
 *  - 灰行不写死命令名，而是从 `commands.isEnabled` 现算：本文件断言的是「方向键走完
 *    每一个非分隔线行」与「aria-disabled 与命令总线一致」这两条不变量，而不是我猜的
 *    某一行恰好是灰的。唯一写死的 `tab.closeToRight` 有硬依据：单标签时活动标签就是
 *    最右侧，`enabled` 要求 activeIndex < lastIndex，恒为 false。
 *  - jsdom 不会把 Enter/Space 合成为 `click`，所以不测自造的 Enter 分支；测 `onClick`
 *    ——真浏览器里 Enter/Space 的原生默认动作正是它。同理 Tab 只断言我们显式做的半件事
 *    （关菜单 + 焦点交还标题），因为 jsdom 的 Tab 不移动焦点。
 *  - 焦点断言看 `document.activeElement` 本身，不是 store 镜像。
 *
 * 挂载整个 `<App/>` 而非孤立的 `<MenuBar/>`：命令的 enabled 门是这条契约的一半，孤立
 * 挂载会让每个 `edit.*`/`tab.*` 都落到「未注册 → false」，灰行分布就成了自造场景。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within, act } from "@testing-library/react";

import { App } from "../src/App";
import { MENUS } from "../src/panels/menuBar";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { useWorkspace } from "../src/fs/docs";
import { commands } from "../src/app/commands";
import { t } from "../src/i18n";

const title = (id: string): HTMLElement => screen.getByTestId(`menu-${id}`);
const row = (cmd: string): HTMLElement => screen.getByTestId(`menuitem-${cmd}`);
const off = (el: HTMLElement): boolean => el.getAttribute("aria-disabled") === "true";

/** one key press on the element that owns the handler, then nothing else */
function press(el: HTMLElement, key: string): void {
  fireEvent.keyDown(el, { key });
}

/** the menu currently open, as the accessibility tree sees it */
function openMenu(): HTMLElement {
  return screen.getByRole("menu");
}

function openMenuId(): string {
  const labelId = openMenu().getAttribute("aria-labelledby") ?? "";
  return labelId.replace("menu-title-", "");
}

/** the declared rows of a menu, in declaration order (separators dropped) */
function declaredRows(menuId: string): string[] {
  const m = MENUS.find((x) => x.id === menuId)!;
  return m.items.filter((it) => it.command && !it.sep).map((it) => it.command!);
}

/** every heading's declared Tab stop, whatever the roving index is holding */
function headingStops(): HTMLElement[] {
  return [...screen.getByTestId("menubar").querySelectorAll<HTMLElement>('button.menubar__item[tabindex="0"]')];
}

function resetStores(): void {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear(); // a previous test's session.json would restore tabs into this one
}

beforeEach(async () => {
  cleanup();
  resetStores();
  setBridge(createWebBridge({ seed: { "a.md": "# Alpha\n\nbody\n" } }));
  render(<App />);
  await screen.findByTestId("app-shell");
  // one clean tab: the tab.* gates then give a deterministic grey pattern, and 编辑/查找
  // resolve against a real editor instead of an unregistered command.
  act(() => {
    useTabs.getState().open({ id: "kb1", path: "/Root/a.md", name: "a.md" });
  });
  await screen.findByTestId("editor-input");
});

afterEach(() => {
  cleanup();
  resetStores();
});

describe("§5.4 MenuBar 行：角色、名称与 ARIA 状态", () => {
  it("menubar 有可及名；六个标题都是带 haspopup/expanded 的 menuitem", () => {
    // APG: 「If a menubar has a visible label, … aria-labelledby … Otherwise, the menubar
    // element has a label provided by aria-label.」 本条菜单栏没有可见标题，走 aria-label 分支。
    expect(screen.getByRole("menubar", { name: t("menu.bar") })).toBe(screen.getByTestId("menubar"));
    // 一整组只有一个 Tab 停靠点（APG 的 roving 写法：首项 tabindex=0，其余 -1）
    expect(headingStops()).toEqual([title("file")]);
    for (const m of MENUS) {
      const btn = title(m.id);
      expect(within(screen.getByTestId("menubar")).getByRole("menuitem", { name: btn.textContent! })).toBeTruthy();
      // APG: 「A parent menuitem has aria-haspopup set to either menu or true.」
      expect(btn.getAttribute("aria-haspopup"), m.id).toBe("menu");
      expect(btn.getAttribute("aria-expanded"), m.id).toBe("false");
    }
  });

  it("弹出的面板是 role=menu，以所属标题为可及名，分隔线是 role=separator", () => {
    fireEvent.click(title("file"));
    const menu = openMenu();
    expect(menu.getAttribute("aria-labelledby")).toBe(title("file").id);
    // 名字就是标题文本：读屏念得出「文件 菜单」而不是「菜单」
    expect(document.getElementById(menu.getAttribute("aria-labelledby")!)?.textContent).toBe(t("menu.file"));
    const declared = MENUS.find((m) => m.id === "file")!.items.filter((it) => it.sep).length;
    expect(within(menu).getAllByRole("separator")).toHaveLength(declared);
    expect(title("file").getAttribute("aria-expanded")).toBe("true");
    expect(title("edit").getAttribute("aria-expanded")).toBe("false");
    // 面板里的行都属于这个 menu（role=menu 的 child 计算，防止 role=none 的包装层漏进来）
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(declaredRows("file").length);
  });

  it("停靠点跟着打开的菜单走，关掉后停在最后操作的那个标题", () => {
    fireEvent.click(title("view"));
    expect(headingStops()).toEqual([title("view")]);
    fireEvent.click(title("view")); // 再点关闭
    expect(screen.queryByRole("menu")).toBeNull();
    expect(headingStops()).toEqual([title("view")]); // 位置保留，而不是弹回 文件
  });

  it("hover 只跟随「已经打开」的菜单：单独 hover 不弹", () => {
    // 修复前的 onMouseEnter 读的是只有它自己能写的 hoverId，因此这条逻辑从未生效；
    // 而「鼠标扫过就闪菜单」对读屏放大镜用户是新噪声（APG 示例的 Accessibility
    // Features 专门论证了「只在已有子菜单打开时才 hover 跟随」）。
    fireEvent.mouseEnter(title("edit"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(title("file"));
    fireEvent.mouseEnter(title("edit"));
    expect(openMenuId()).toBe("edit");
  });
});

describe("§5.4 MenuBar 行：标题上的键盘", () => {
  it("未打开时 ←/→ 只移动焦点，两端回绕，不顺手打开菜单", () => {
    press(title("file"), "ArrowRight");
    expect(document.activeElement).toBe(title("edit"));
    expect(screen.queryByRole("menu")).toBeNull();
    press(title("file"), "ArrowLeft");
    expect(document.activeElement).toBe(title("help")); // 首端回绕到末
    expect(headingStops()).toEqual([title("help")]);
  });

  it("已打开时 ←/→ 换菜单，焦点按 Windows 习惯留在标题上", () => {
    fireEvent.click(title("file"));
    press(title("file"), "ArrowRight");
    expect(openMenuId()).toBe("edit");
    expect(document.activeElement).toBe(title("edit"));
    expect(title("edit").getAttribute("aria-expanded")).toBe("true");
    expect(title("file").getAttribute("aria-expanded")).toBe("false");
  });

  it("↓ 进入首行，↑ 进入末行", () => {
    press(title("go"), "ArrowDown");
    expect(document.activeElement).toBe(row(declaredRows("go")[0]!));
    press(row(declaredRows("go")[0]!), "Escape"); // APG：Escape 返回打开它的元素
    expect(document.activeElement).toBe(title("go"));
    press(title("go"), "ArrowUp");
    const rows = declaredRows("go");
    expect(document.activeElement).toBe(row(rows[rows.length - 1]!));
  });

  it("Escape 关闭并把焦点交还标题（规格第二格的 Esc）", () => {
    press(title("find"), "ArrowDown");
    expect(document.activeElement).toBe(row("find.inDoc"));
    press(row("find.inDoc"), "Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(useUi.getState().menuOpen).toBeNull();
    expect(document.activeElement).toBe(title("find"));
  });
});

describe("§5.4 MenuBar 行：菜单内的键盘", () => {
  it("方向键走完 文件 菜单的每一个非分隔线行，包括灰行；两端停住不回绕", () => {
    press(title("file"), "ArrowDown");
    const rows = declaredRows("file");
    const visited: HTMLElement[] = [];
    // 首行已由 ↓ 进入；随后逐次 ↓ 直到停住（末行）
    for (let i = 0; i < rows.length + 2; i++) {
      visited.push(document.activeElement as HTMLElement);
      press(document.activeElement as HTMLElement, "ArrowDown");
    }
    const unique = [...new Set(visited)];
    // 走到的行 == 声明的行（一条不多、一条不少，灰行也在其中）
    expect(unique.map((el) => el.getAttribute("data-testid"))).toEqual(rows.map((c) => `menuitem-${c}`));
    // 末行再 ↓ 仍停在末行，且菜单不关
    expect(document.activeElement).toBe(row(rows[rows.length - 1]!));
    expect(useUi.getState().menuOpen).toBe("file");
    press(document.activeElement as HTMLElement, "ArrowUp");
    expect(document.activeElement).toBe(row(rows[rows.length - 2]!));
  });

  it("aria-disabled 与命令总线一致，且每行都不进 Tab 序列", () => {
    press(title("file"), "ArrowDown");
    for (const cmd of declaredRows("file")) {
      const el = row(cmd);
      expect(off(el), `${cmd} aria-disabled`).toBe(!commands.isEnabled(cmd));
      expect(el.getAttribute("tabindex"), `${cmd} is not a Tab stop`).toBe("-1");
      // 灰行绝不能同时是 HTML disabled：那会让它不可聚焦（本文件第 1 条不变量的前提）
      expect((el as HTMLButtonElement).disabled, `${cmd} stays focusable`).toBe(false);
    }
    // 单标签时确有灰行（否则上面那组断言在测一个空集）
    expect(declaredRows("file").filter((c) => off(row(c))).length).toBeGreaterThan(0);
  });

  it("Home/End 直达末/首行——方向键不回绕时唯一的两端直达", () => {
    press(title("go"), "ArrowDown");
    const rows = declaredRows("go");
    press(document.activeElement as HTMLElement, "End");
    expect(document.activeElement).toBe(row(rows[rows.length - 1]!));
    press(document.activeElement as HTMLElement, "Home");
    expect(document.activeElement).toBe(row(rows[0]!));
  });

  it("←/→ 换菜单并落进新菜单首行（不必再按一次 ↓）", () => {
    press(title("go"), "ArrowDown");
    press(row(declaredRows("go")[0]!), "ArrowRight");
    expect(openMenuId()).toBe("help");
    expect(document.activeElement).toBe(row(declaredRows("help")[0]!));
    press(document.activeElement as HTMLElement, "ArrowLeft");
    expect(openMenuId()).toBe("go");
    expect(document.activeElement).toBe(row(declaredRows("go")[0]!));
  });

  it("Tab 关掉菜单并把焦点交还标题（行卸载不能把焦点丢给 body）", () => {
    press(title("go"), "ArrowDown");
    press(row(declaredRows("go")[0]!), "Tab");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(title("go"));
  });
});

describe("§5.4 MenuBar 行：disabled 那一格（可达、可播报、不可激活）", () => {
  // 灰行的硬依据：单标签时活动标签即最右侧，`tab.closeToRight` 的 enabled 要求
  // activeIndex < lastIndex，恒为 false。
  it("灰行可聚焦、带 aria-disabled，但点击不生效也不关菜单", () => {
    press(title("file"), "ArrowDown");
    const target = row("tab.closeToRight");
    expect(off(target)).toBe(true);
    target.focus();
    expect(document.activeElement).toBe(target); // 「看得见但禁用」的前提是走得进去
    const tabsBefore = useTabs.getState().tabs.length;
    fireEvent.click(target);
    expect(useTabs.getState().tabs.length).toBe(tabsBefore);
    expect(useUi.getState().menuOpen).toBe("file"); // 连「假装成功」的关闭都不做
  });

  it("同菜单的可用行照常生效，且激活后焦点交还标题", () => {
    press(title("file"), "ArrowDown");
    const live = row("tab.closeAll");
    expect(off(live)).toBe(false);
    fireEvent.click(live);
    expect(useTabs.getState().tabs.length).toBe(0);
    expect(useUi.getState().menuOpen).toBeNull();
    expect(document.activeElement).toBe(title("file")); // 下一次 Tab 从菜单栏继续
  });
});
