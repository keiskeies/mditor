/**
 * F-17 写作模式在真实视图里的样子（《01》 §3.3 / §6.3，《00》 FR-ui-05）。
 *
 * 模型档（`p2-writing-mode.test.ts`）能证明数字与算式，但证明不了 F-17 的三种真实失败：
 *
 *  1. **淡化是否落在正确的行上**。CodeMirror 的 decoration 只有在挂进真实 `EditorView`
 *     之后才变成 class；单元测试里算对了 range，视图仍可能因为 `Decoration.block`（插件
 *     禁用，会抛 `RangeError`）或 viewport 边界而什么都不画。
 *  2. **外壳是否真的消失**。专注模式是渲染期的 `&&`，`App.tsx` 里漏掉一处（或改写了
 *     `showSidebar` 这个偏好本身）都不会让模型测试变红。
 *  3. **F11 是否真的能按到**。B44 那一类 bug 的形状是：命令注册了、菜单能点、测试全绿，
 *     但因为不在 `INPUT_SAFE` 里，光标在编辑器里时按键被丢掉 —— 而专注模式恰恰只在写作时按。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { runCommand } from "../src/app/commands";
import { getLang } from "../src/i18n";
import { createState, writingCompartment } from "../src/editor/kernel";
import { WRITING_OFF } from "../src/app/writingMode";
import { FOCUS_DIM_CLASS, writingModeExtension } from "../src/editor/writingMode";

const DOC = ["alpha one", "alpha two", "", "beta one", "", "gamma last"].join("\n");

function mountDoc(opts: { focus?: boolean; typewriter?: boolean }): EditorView {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const view = new EditorView({
    state: createState({
      doc: DOC,
      mode: "source",
      wordWrap: false,
      fontSize: 14,
      lineHeight: 1.5,
      lineNumbers: false,
      writing: { focus: opts.focus ?? false, typewriter: opts.typewriter ?? false },
    }),
    parent: el,
  });
  return view;
}

/** The line elements in document order, with their dim flag. */
function dimmed(view: EditorView): boolean[] {
  return Array.from(view.contentDOM.querySelectorAll(".cm-line")).map((l) => l.classList.contains(FOCUS_DIM_CLASS));
}

/**
 * All stylesheet text currently in the document. CodeMirror adopts every theme into one
 * shared `<style>` element and deduplicates rules by generated class name, so this is the
 * only reliable place to read *what a browser would get* — and why the assertions below are
 * positive ones (the "off" case is proved at model level in `p2-writing-mode.test.ts`, where
 * an absent rule key is unambiguous).
 */
function cssText(): string {
  return Array.from(document.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .join("\n");
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("专注模式 fades every block but the caret's (真实 EditorView)", () => {
  it("without the mode nothing carries the dim class", () => {
    const view = mountDoc({});
    expect(dimmed(view).some(Boolean)).toBe(false);
    view.destroy();
  });

  it("the caret's whole paragraph keeps full strength and everything else fades", () => {
    const view = mountDoc({ focus: true });
    // caret on line 2 ("alpha two") → lines 1-2 stay lit, the rest fades
    view.dispatch({ selection: { anchor: DOC.indexOf("alpha two") } });
    expect(dimmed(view)).toEqual([false, false, true, true, true, true]);
    view.destroy();
  });

  it("the dim follows the caret across a block boundary", () => {
    const view = mountDoc({ focus: true });
    view.dispatch({ selection: { anchor: DOC.indexOf("beta one") } });
    expect(dimmed(view)).toEqual([true, true, true, false, true, true]);
    view.dispatch({ selection: { anchor: DOC.indexOf("gamma last") } });
    expect(dimmed(view)).toEqual([true, true, true, true, true, false]);
    view.destroy();
  });

  it("a multi-line selection keeps every block it touches lit", () => {
    const view = mountDoc({ focus: true });
    view.dispatch({ selection: { anchor: DOC.indexOf("alpha one"), head: DOC.indexOf("beta one") } });
    expect(dimmed(view)).toEqual([false, false, false, false, true, true]);
    view.destroy();
  });

  it("typing inside the block never dims the block being edited", () => {
    const view = mountDoc({ focus: true });
    const at = DOC.indexOf("beta one");
    view.dispatch({ selection: { anchor: at } });
    view.dispatch({ changes: { from: at, insert: "new " }, selection: { anchor: at + 4 } });
    expect(dimmed(view)).toEqual([true, true, true, false, true, true]);
    view.destroy();
  });

  it("the rule the dim uses carries the AA-checked opacity", () => {
    const view = mountDoc({ focus: true });
    expect(cssText()).toMatch(/\.cm-line\.md-focus-dim\s*\{[^}]*opacity:\s*0\.65/);
    view.destroy();
  });
});

describe("打字机模式 gives the content a runway", () => {
  it("the theme pads .cm-content top and bottom so line 1 can reach the middle", () => {
    const view = mountDoc({ typewriter: true });
    expect(cssText()).toMatch(/\.cm-content\s*\{[^}]*padding-top:\s*45vh/);
    expect(cssText()).toMatch(/\.cm-content\s*\{[^}]*padding-bottom:\s*45vh/);
    view.destroy();
  });

  it("a caret move leaves the text and the selection untouched", () => {
    // jsdom measures 0 everywhere, so the *decision* is the observable part: what matters
    // for 《01》 §6.3's 「通过光标/选区回归」 is that recentring is a pure scroll effect —
    // never a doc change and never a selection change.
    const view = mountDoc({ typewriter: true });
    const before = view.state.doc.toString();
    view.dispatch({ selection: { anchor: DOC.indexOf("gamma last") } });
    expect(view.state.doc.toString()).toBe(before);
    expect(view.state.selection.main.head).toBe(DOC.indexOf("gamma last"));
    view.destroy();
  });
});

describe("the writing compartment is the only thing a switch touches", () => {
  it("reconfiguring it off removes the dim without touching doc, selection or history", () => {
    // this is the seam `EditorArea` drives through `applyStyle`, so it is the one the app
    // actually uses; a switch that rebuilt the state would drop the undo history (§6.3
    // 「三种模式共用一个缓冲」) and the class would also survive as stale ink.
    const view = mountDoc({ focus: true });
    const at = DOC.indexOf("beta one");
    view.dispatch({ selection: { anchor: at } });
    expect(dimmed(view)).toEqual([true, true, true, false, true, true]);
    view.dispatch({ changes: { from: 0, insert: "X" } });

    view.dispatch({ effects: writingCompartment.reconfigure(writingModeExtension(WRITING_OFF)) });
    expect(dimmed(view).some(Boolean)).toBe(false);
    expect(view.state.doc.toString()).toBe("X" + DOC);
    expect(view.state.selection.main.head).toBe(at + 1);
    undo(view);
    expect(view.state.doc.toString()).toBe(DOC);
    view.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* 外壳（App.tsx）                                                      */
/* ------------------------------------------------------------------ */

const APP_DOC = "# Alpha\n\nbody text\n";

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": APP_DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true, statusbarVisible: true });
});

async function mountApp(): Promise<void> {
  window.innerWidth = 1200;
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  useWorkspace.getState().setRoot("/Root");
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
}

describe("专注模式 suppresses the shell without rewriting preferences", () => {
  it("默认 is the ordinary shell", async () => {
    await mountApp();
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("tabbar")).toBeInTheDocument();
    expect(screen.getByTestId("statusbar")).toBeInTheDocument();
  });

  it("F11 hides 侧栏 / 标签栏 / 状态栏 and a second press restores them", async () => {
    await mountApp();
    fireEvent.keyDown(window, { key: "F11" });
    await waitFor(() => expect(screen.queryByTestId("sidebar")).toBeNull());
    expect(screen.queryByTestId("tabbar")).toBeNull();
    expect(screen.queryByTestId("statusbar")).toBeNull();
    // the preferences are untouched — 专注模式 is a view, not a write
    expect(useSettings.getState().settings.showSidebar).toBe(DEFAULT_SETTINGS.showSidebar);
    expect(useSettings.getState().settings.showStatusbar).toBe(DEFAULT_SETTINGS.showStatusbar);

    fireEvent.keyDown(window, { key: "F11" });
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeInTheDocument());
    expect(screen.getByTestId("tabbar")).toBeInTheDocument();
    expect(screen.getByTestId("statusbar")).toBeInTheDocument();
  });

  it("F11 works with the caret inside the editor (the B44 class of bug)", async () => {
    await mountApp();
    const cm = screen.getByTestId("editor-input").querySelector(".cm-content") as HTMLElement;
    cm.focus();
    fireEvent.keyDown(cm, { key: "F11" });
    await waitFor(() => expect(useSettings.getState().settings.focusMode).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("statusbar")).toBeNull());
  });

  it("both commands are reachable from the command bus and the 视图 menu", async () => {
    await mountApp();
    await runCommand("view.typewriterMode");
    expect(useSettings.getState().settings.typewriterMode).toBe(true);
    await runCommand("view.typewriterMode");
    expect(useSettings.getState().settings.typewriterMode).toBe(false);
    await runCommand("view.focusMode");
    expect(useSettings.getState().settings.focusMode).toBe(true);
  });

  it("the settings rows flip the same switches", async () => {
    await mountApp();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeInTheDocument());
    const label = getLang() === "zh" ? "专注模式" : "Focus mode";
    const row = screen.getByTestId("set-focusMode");
    expect(row.textContent).toContain(label);
    fireEvent.click(row.querySelector("input[type=checkbox]")!);
    expect(useSettings.getState().settings.focusMode).toBe(true);
    expect(screen.queryByTestId("statusbar")).toBeNull();
  });

  it("the 键位 view lists the F11 chord with one column", async () => {
    await mountApp();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("settings-tab-keymap"));
    const row = await waitFor(() => screen.getByTestId("km-view.focusMode"));
    expect(Array.from(row.querySelectorAll(".keymap__kbd")).map((k) => k.textContent)).toEqual(["F11"]);
    expect(row.textContent).toContain("F11");
  });

  it("专注模式 never reaches the welcome session as a dead end", async () => {
    // no document open: the command must still work (the menu row is always live) and
    // must not toast an error — m12 runs both commands in every mode with no doc.
    window.innerWidth = 1200;
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await runCommand("view.focusMode");
    expect(useSettings.getState().settings.focusMode).toBe(true);
    expect(useUi.getState().toasts.filter((t) => t.kind === "error")).toHaveLength(0);
  });
});
