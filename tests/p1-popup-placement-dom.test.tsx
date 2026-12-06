/**
 * §5.4 弹层定位（DOM 级）— 证明内联样式真的写到了三个被定位的弹层上，而不只是纯函数算得对。
 *
 * 分工很明确：`p1-popup-placement-contract.test.ts` 管算术（夹取落在哪一像素、翻转与滚动的先后、
 * 常量与两份样式表的 min-width 是否还互相认账），本文件管**接线**。接线才是会自己坏掉的那一半 ——
 * 上一轮登记的缺陷原文是「树右键是 `style={{ left: ctx.x, top: ctx.y }}` 完全不夹取；标签右键只夹
 * 水平（`Math.min(ctx.x, window.innerWidth - 220)`）」；样式算得再准，忘了把结果挂到 `style` 上
 * 就等于没做，而纯函数测试对这种遗漏完全无感。
 *
 * 为什么必须自己造度量：jsdom 不做布局，`offsetWidth`/`offsetHeight` 恒为 0、
 * `getBoundingClientRect()` 恒为全零。因此
 *  - 在 `HTMLElement.prototype` 上把 `offsetWidth`/`offsetHeight` 换成**按选择器生效**的 getter：
 *    只有 `.ctxmenu` / `.preview-more` / `.mob-menu`（三个真实弹层的类名，也就是本模块唯一会读度量
 *    的三种盒子）拿到假尺寸，其余元素仍走 jsdom 原本那个 getter。CodeMirror 也读 `offsetWidth`，
 *    不加限制地覆盖会让编辑器在小地图上得到 800px 这种数字。原描述符在 beforeAll 抓一次、
 *    afterAll 交还，jsdom 把它定义为 configurable（已核）。
 *  - 触发者的矩形打在**元素自有属性**上（`m7-minimap-dom` 对 `clientWidth` 的同款做法），只给「⋯」
 *    一个矩形，不动全局 `getBoundingClientRect` —— 面包屑、小地图、查找栏都在读它。
 *
 * `BOX` 里的数字是本测试对「布局量出来会是多少」的替身，不是对真实菜单高度的断言（那属于
 * §6.5 真机计算样式）。真实关系由契约测试用样式表守住：`.ctxmenu` 的 `min-width` 就是
 * `POPUP_MIN_W_PX` 与 CSS 之间的等式。
 *
 * 「量不到」这一支也照原样测：把替身退回 0 再右键，断言不翻转 + 按 CSS 最小宽度夹取。这条看着平凡，
 * 实际是全套 DOM 测试的安全网 —— 若 0 高被判成「下面放不下」，别处每个菜单都会莫名翻到指针上方，
 * 而没人会去查为什么。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { POPUP_EDGE_PX, POPUP_MIN_W_PX } from "../src/panels/popupPlacement.js";

const DOC = "# Alpha\n\npara one\n";

/** The window the shell ships with: `src-tauri/tauri.conf.json` width/height. */
const WIN = { w: 1240, h: 780 };
/** The shortest window that exists: the same file's `minHeight`. Nothing may overflow this. */
const MIN_H = 360;

/** Stand-in for what layout reports for an open popup (see header: not a claim about real rows). */
const BOX = { w: 210, h: 168 };

/** The three popups this module places, by the class each one carries. */
const POPUP_SELECTOR = ".ctxmenu, .preview-more, .mob-menu";

const originalDescriptor = {
  offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!,
  offsetHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!,
};

function stubPopupMetrics(): void {
  for (const [prop, pick] of [
    ["offsetWidth", (b: { w: number; h: number }) => b.w],
    ["offsetHeight", (b: { w: number; h: number }) => b.h],
  ] as const) {
    const real = originalDescriptor[prop].get!;
    const fallback = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)!;
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      enumerable: fallback.enumerable,
      get(this: HTMLElement) {
        return this.matches(POPUP_SELECTOR) ? pick(BOX) : real.call(this);
      },
    });
  }
}

function restorePopupMetrics(): void {
  for (const prop of ["offsetWidth", "offsetHeight"] as const) {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    Object.defineProperty(HTMLElement.prototype, prop, originalDescriptor[prop]);
  }
}

const ORIGINAL_INNER = { w: window.innerWidth, h: window.innerHeight };

function viewport(w: number, h: number): void {
  window.innerWidth = w;
  window.innerHeight = h;
}

/** Read the px number off an inline style property, failing loudly if it was never written. */
function stylePx(el: HTMLElement, prop: "left" | "top"): number {
  const raw = el.style.getPropertyValue(prop);
  expect(raw, `${prop} 必须由定位 hook 写成内联样式`).not.toBe("");
  return Number(raw.replace("px", ""));
}

/** Right-click the tree at a viewport point and return the placed menu. */
async function treeMenuAt(x: number, y: number): Promise<HTMLElement> {
  fireEvent.contextMenu(screen.getByTestId("tree"), { clientX: x, clientY: y });
  const menu = await screen.findByTestId("ctxmenu");
  // The first opening render is deliberately unpositioned (`popupPlacement.ts`: never invent a
  // position for a box that does not exist yet), so the assertion waits for the measured frame.
  await waitFor(() => expect(menu.style.getPropertyValue("left")).not.toBe(""));
  return menu;
}

beforeAll(stubPopupMetrics);
afterAll(restorePopupMetrics);

beforeEach(async () => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], dirtyAsk: null });
  useWorkspace.getState().setRoot("/Root");
  Object.assign(BOX, { w: 210, h: 168 });
  viewport(WIN.w, WIN.h);
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("tree")).toBeTruthy());
});

afterEach(() => {
  cleanup();
  viewport(ORIGINAL_INNER.w, ORIGINAL_INNER.h);
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
});

/* ------------------------------------------------------------------ */
/* 1. 树右键：两个轴都夹，先翻再滚                                       */
/* ------------------------------------------------------------------ */

describe("树右键菜单跟着指针，但不再掉出窗口", () => {
  it("两轴都放得下时就开在指针上，且不给自己加滚动盒", async () => {
    const menu = await treeMenuAt(300, 200);
    expect(stylePx(menu, "left")).toBe(300);
    expect(stylePx(menu, "top")).toBe(200);
    // 放不下才给滚动条：`.menu__row:focus-visible` 用的是 inset 环，首行的环仍压在盒子边缘上，
    // 一个多余的 `overflow` 会把它切掉。
    expect(menu.style.overflowY).toBe("");
  });

  it("贴着右边缘右键时菜单留在窗口内，而不是压出右侧", async () => {
    const menu = await treeMenuAt(1230, 200);
    const left = stylePx(menu, "left");
    expect(left).toBe(WIN.w - BOX.w - POPUP_EDGE_PX);
    expect(left + BOX.w).toBeLessThanOrEqual(WIN.w - POPUP_EDGE_PX);
  });

  it("贴着下边缘右键时翻到指针上方，底边留在右键处", async () => {
    // 这就是原缺陷：短窗口里右键最后几行，「删除」掉到窗口下沿之外 —— 看不见也走不到，
    // 而「键盘能走到的行」与「屏幕上存在的行」必须是同一批。
    const menu = await treeMenuAt(300, 700);
    expect(stylePx(menu, "top") + BOX.h).toBe(700);
    expect(menu.style.overflowY, "翻转就够用，不该出现滚动条").toBe("");
  });

  it("上下都放不下时夹紧到上边缘并自己变成滚动盒", async () => {
    viewport(WIN.w, MIN_H);
    Object.assign(BOX, { w: 210, h: 500 });
    const menu = await treeMenuAt(60, 340);
    expect(stylePx(menu, "top")).toBe(POPUP_EDGE_PX);
    expect(menu.style.overflowY).toBe("auto");
    expect(Number(menu.style.maxHeight.replace("px", ""))).toBe(MIN_H - POPUP_EDGE_PX * 2);
  });

  it("换一行右键会重定位，不会把位置冻在第一次", async () => {
    const first = await treeMenuAt(300, 200);
    expect(stylePx(first, "left")).toBe(300);
    fireEvent.contextMenu(screen.getByTestId("tree"), { clientX: 800, clientY: 200 });
    await waitFor(() => expect(stylePx(screen.getByTestId("ctxmenu"), "left")).toBe(800));
  });
});

/* ------------------------------------------------------------------ */
/* 2. 标签右键：同一支函数，不是第二份夹取                              */
/* ------------------------------------------------------------------ */

describe("标签右键用同一份定位", () => {
  it("替掉了那句只夹水平、宽度还与 CSS 打架的 innerWidth - 220", async () => {
    const tabId = useTabs.getState().tabs[0]!.id;
    fireEvent.contextMenu(screen.getByTestId(`tab-${tabId}`), { clientX: 1230, clientY: 700 });
    const menu = await screen.findByTestId("tab-ctxmenu");
    await waitFor(() => expect(menu.style.getPropertyValue("left")).not.toBe(""));
    // 旧的 `Math.min(ctx.x, window.innerWidth - 220)` 给出 1020，而那个数既不是 `.ctxmenu` 的
    // 210 也没算边距 ⇒ 真实右边缘落在 1230。现在两个轴由同一支函数负责，且垂直方向也会翻转。
    expect(stylePx(menu, "left")).toBe(WIN.w - BOX.w - POPUP_EDGE_PX);
    expect(stylePx(menu, "top") + BOX.h).toBe(700);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 预览「⋯」：锚定式定位 + 滚动即关闭                                */
/* ------------------------------------------------------------------ */

describe("预览「⋯」挂在按钮下方，滚动时关闭", () => {
  /** Put a laid-out rect on the ⋯ button — jsdom's is all zeros — and open the popup. */
  async function openWithRect(rect: { top: number; bottom: number; right: number }): Promise<HTMLElement> {
    const trigger = screen.getByTestId("preview-more");
    Object.defineProperty(trigger, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ ...rect, left: rect.right - 24, width: 24, x: rect.right - 24, y: rect.top, height: rect.bottom - rect.top }),
    });
    fireEvent.click(trigger);
    const menu = await screen.findByTestId("preview-more-menu");
    await waitFor(() => expect(menu.style.getPropertyValue("left")).not.toBe(""));
    return menu;
  }

  beforeEach(async () => {
    await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-more")).toBeTruthy());
  });

  it("贴在「⋯」下方并与它右对齐", async () => {
    const menu = await openWithRect({ top: 66, bottom: 90, right: 1068 });
    // 92 = bottom + 2px 悬挂，正是 `.preview-more` 原先那句 `top: calc(100% + 2px)` 说的数。
    expect(stylePx(menu, "top")).toBe(92);
    expect(stylePx(menu, "left")).toBe(1068 - BOX.w);
    expect(menu.style.overflowY).toBe("");
  });

  it("下方放不下时抬到「⋯」上方，底边留在按钮上沿", async () => {
    viewport(WIN.w, MIN_H);
    // 180 > 360 − (224 + 2) − 4（下面放不下），180 ≤ 198 − 4（上面放得下）⇒ 干净翻转，不夹取。
    Object.assign(BOX, { w: 210, h: 180 });
    const menu = await openWithRect({ top: 200, bottom: 224, right: 1068 });
    expect(stylePx(menu, "top") + 180).toBe(200 - 2);
  });

  it("上方也放不下时留在按钮下方，只把剩下的高度变成滚动盒", async () => {
    // 「⋯」在窗口顶部附近（菜单带里它离顶约 90px）：上面 62px、下面 264px，200px 的菜单两边都
    // 塞不下翻转的余量。翻上去会盖住自己的按钮并把窗口下沿空出来 —— 所以顶边留在按钮上，
    // 滚动的是下面剩下的那段（真实菜单带在字体行高偏大的字体族下就会走到这一支）。
    viewport(WIN.w, MIN_H);
    Object.assign(BOX, { w: 210, h: 300 });
    const menu = await openWithRect({ top: 66, bottom: 90, right: 1068 });
    expect(stylePx(menu, "top")).toBe(92);
    expect(menu.style.overflowY).toBe("auto");
    expect(Number(menu.style.maxHeight.replace("px", ""))).toBe(MIN_H - POPUP_EDGE_PX - 92);
  });

  it("滚动即关闭：固定定位的菜单不会跟着工具条走", async () => {
    await openWithRect({ top: 66, bottom: 90, right: 1068 });
    // 没有 `bubbles`：真实 scroll 事件不冒泡，这正是 hook 在捕获阶段监听的原因。派一个冒泡的
    // 版本两种实现都能过，也就什么也没证明。
    fireEvent.scroll(screen.getByTestId("preview-doc"));
    await waitFor(() => expect(screen.queryByTestId("preview-more-menu")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 4. 量不到的时候：退回 CSS 最小宽度，且绝不翻转                        */
/* ------------------------------------------------------------------ */

describe("未测量时的退路", () => {
  it("水平按 CSS 最小宽度夹取，0 高不会被当成放不下而翻转", async () => {
    // 这正是别处每个 DOM 测试的默认处境：一旦 0 高被判成「下面放不下」，全套测试里每个菜单都会
    // 莫名翻到指针上方，而没人会去查为什么。
    Object.assign(BOX, { w: 0, h: 0 });
    const menu = await treeMenuAt(1230, 760);
    expect(stylePx(menu, "left")).toBe(WIN.w - POPUP_MIN_W_PX - POPUP_EDGE_PX);
    expect(stylePx(menu, "top")).toBe(760);
    expect(menu.style.overflowY, "0 高绝不是「比视口还高」").toBe("");
  });
});
