import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { commands } from "../src/app/commands";
import { App } from "../src/App";
import { editorSessions } from "../src/editor/sessions";
import { useWorkspace as ws } from "../src/fs/docs";

function resetStores() {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
  ws.setState({ rootPath: null });
}

beforeEach(() => {
  cleanup();
  resetStores();
});

describe("shell structure (FR-ui-03)", () => {
  // FR-ui-03 (《00》, P0) lists 菜单栏/标签栏/侧栏/状态栏 for every layout; 《01》 F-09 (the
  // newer spec) then carves out one exception: 「无工作区时默认隐藏侧栏与标签栏，欢迎页占满
  // 主区」. Both hold once 「无工作区」 means *nothing open and no folder loaded*, so the
  // furniture is asserted in the session that has a document — and the empty session is
  // asserted to be deliberately bare.
  it("renders menubar, tabbar, sidebar and statusbar around a document", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "hello a" } }));
    render(<App />);
    expect(await screen.findByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByTestId("menubar")).toBeInTheDocument();
    for (const m of ["file", "edit", "find", "view", "go", "help"])
      expect(screen.getByTestId(`menu-${m}`)).toBeInTheDocument();
    expect(screen.getByTestId("statusbar")).toBeInTheDocument();
    expect(within(screen.getByTestId("statusbar")).getByText("MDitor")).toBeInTheDocument();
    useTabs.getState().open({ id: "z1", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    expect(screen.getByTestId("tabbar")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
  });

  it("F-09: the empty session hides the tab bar and sidebar and gives the welcome page the main area", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "hello a" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(screen.getByTestId("welcome")).toBeInTheDocument();
    expect(screen.queryByTestId("tabbar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
    // ... and the welcome page is the way back, not a dead end.
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeInTheDocument());
    expect(screen.getByTestId("sidebar-start")).toBeInTheDocument();
  });

  it("menubar opens a menu and runs a command (new file -> tab appears)", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    fireEvent.click(screen.getByTestId("menu-file"));
    const rows = document.querySelectorAll(".menu__row");
    expect(rows.length).toBeGreaterThan(0);
    const newBtn = Array.from(rows).find((r) => r.textContent?.includes("新建文件"));
    expect(newBtn).toBeTruthy();
    fireEvent.click(newBtn!);
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(1));
    expect(screen.getByTestId("tabbar").querySelectorAll('[role="tab"]').length).toBe(1);
  });

  it("mode switch buttons change data-mode on the editor area", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "# hi" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    useTabs.getState().open({ id: "z1", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    fireEvent.click(screen.getByTestId("mode-live"));
    await waitFor(() => expect(screen.getByTestId("editor-area")).toHaveAttribute("data-mode", "live"));
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("editor-area")).toHaveAttribute("data-mode", "split"));
  });

  it("sidebar toggle collapses and Ctrl+B works", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "hello a" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    useTabs.getState().open({ id: "z1", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument());
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeInTheDocument());
  });

  it("command palette opens on Ctrl+Shift+P and runs selected command", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    const input = await screen.findByTestId("cmd-input");
    fireEvent.change(input, { target: { value: "直出" } });
    await waitFor(() => {
      const rows = document.querySelectorAll(".quick__row");
      expect(rows.length).toBeGreaterThanOrEqual(1);
    });
    const target = Array.from(document.querySelectorAll(".quick__row")).find((r) => r.textContent?.includes("直出"))!;
    fireEvent.click(target);
    expect(useMode.getState().mode).toBe("live");
    expect(screen.queryByTestId("cmd-palette")).not.toBeInTheDocument();
  });

  it("tab dirty dot + close -> 保存 in the three-state prompt writes to disk (FR-file-08)", async () => {
    const b = createWebBridge({ seed: { "a.md": "x" } });
    setBridge(b);
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t1", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    // edit through the CM session (equivalent to typing)
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "edited" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    const dot = document.querySelector(".tab__dot--dirty");
    expect(dot).toBeTruthy();
    fireEvent.click(screen.getByTestId("tab-close-" + id));
    // FR-file-08: the prompt must offer 保存 / 不保存 / 取消, and it must be up
    const dlg = await screen.findByTestId("dirty-dialog");
    for (const t of ["dirty-save", "dirty-discard", "dirty-cancel"])
      expect(within(dlg).getByTestId(t)).toBeInTheDocument();
    // FR-file-08 spells the three choices 保存 / 不保存 / 取消; the label text is
    // part of the contract (a 保存/取消 pair is what the row explicitly forbids).
    expect(within(dlg).getByTestId("dirty-save").textContent).toBe("保存");
    expect(within(dlg).getByTestId("dirty-discard").textContent).toBe("不保存");
    expect(within(dlg).getByTestId("dirty-cancel").textContent).toBe("取消");
    expect(within(dlg).getByTestId("dirty-title").textContent).toBe("未保存的修改");
    fireEvent.click(within(dlg).getByTestId("dirty-save"));
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    // 保存 semantics: the edit was written to disk before closing
    const r = await b.readFile("/Root/a.md");
    expect(r.text).toBe("edited");
  });

  it("dirty tab close is cancelled by 取消 (FR-file-08)", async () => {
    const b = createWebBridge({ seed: { "a.md": "x" } });
    setBridge(b);
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t2", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "edited" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    fireEvent.click(screen.getByTestId("tab-close-" + id));
    const dlg = await screen.findByTestId("dirty-dialog");
    fireEvent.click(within(dlg).getByTestId("dirty-cancel"));
    await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument());
    expect(useTabs.getState().tabs).toHaveLength(1);
    expect(useTabs.getState().byId(id)!.dirty).toBe(true);
    // and nothing leaked to disk
    expect((await b.readFile("/Root/a.md")).text).toBe("x");
  });

  it("不保存 closes a dirty tab without writing (FR-file-08 third choice)", async () => {
    const b = createWebBridge({ seed: { "a.md": "x" } });
    setBridge(b);
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t3", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "gone" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    fireEvent.click(screen.getByTestId("tab-close-" + id));
    const dlg = await screen.findByTestId("dirty-dialog");
    fireEvent.click(within(dlg).getByTestId("dirty-discard"));
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect((await b.readFile("/Root/a.md")).text).toBe("x");
    // the buffer must not survive as a resurrectable editor session
    expect(editorSessions.has(id)).toBe(false);
  });

  it("Escape in the dirty prompt means 取消 (the safe answer)", async () => {
    const b = createWebBridge({ seed: { "a.md": "x" } });
    setBridge(b);
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t4", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "edited" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    fireEvent.click(screen.getByTestId("tab-close-" + id));
    await screen.findByTestId("dirty-dialog");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument());
    expect(useTabs.getState().tabs).toHaveLength(1);
    expect((await b.readFile("/Root/a.md")).text).toBe("x");
  });

  it("window title carries the FR-file-08 dirty marker", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "x" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t5", path: "/Root/a.md", name: "a.md" });
    await waitFor(() => expect(document.title).toBe("a.md \u2014 MDitor"));
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "edited" } }));
    await waitFor(() => expect(document.title).toBe("*a.md \u2014 MDitor"));
    // clean again -> the marker goes away (FR-file-05 wants the real path back)
    await (await import("../src/fs/docs")).saveTab(id);
    await waitFor(() => expect(document.title).toBe("a.md \u2014 MDitor"));
    // no tabs -> bare app name
    useTabs.getState().close(id);
    await waitFor(() => expect(document.title).toBe("MDitor"));
  });

  it("a native (✕) close request runs the guard and cancels the host veto (FR-file-08)", async () => {
    const b = createWebBridge({ seed: { "a.md": "x" } });
    setBridge(b);
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "t6", path: "/Root/a.md", name: "a.md" });
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "edited" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    const before = Number((globalThis as Record<string, unknown>).__mditor_windowCloses ?? 0);
    const cancelsBefore = Number((globalThis as Record<string, unknown>).__mditor_closeCancels ?? 0);
    // the host vetoed CloseRequested and handed the decision to the page
    const fire = (globalThis as Record<string, unknown>).__mditor_emitCloseRequest as
      | (() => void)
      | undefined;
    expect(fire, "web bridge must expose the close-request hook for this test").toBeTruthy();
    fire?.();
    await screen.findByTestId("dirty-dialog");
    // the page must not close the window while a prompt is unresolved
    expect(Number((globalThis as Record<string, unknown>).__mditor_windowCloses ?? 0)).toBe(before);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(Number((globalThis as Record<string, unknown>).__mditor_closeCancels ?? 0)).toBe(cancelsBefore + 1),
    );
    expect(Number((globalThis as Record<string, unknown>).__mditor_windowCloses ?? 0)).toBe(before);
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it("edit -> save writes buffer through bridge (Ctrl+S flow, untitled -> saveAs mock)", async () => {
    setBridge(createWebBridge({ seed: {} }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().openUntitled();
    await screen.findByTestId("editor-input");
    await waitFor(() => expect(editorSessions.has(id)).toBe(true));
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, insert: "# saved content" } }));
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    // force save-as path: web bridge saveAs returns /Root/saved.md
    await (await import("../src/fs/docs")).saveTab(id, { forceAs: true });
    const r = await (await import("../src/bridge")).bridge().readFile("/Root/saved.md");
    expect(r.text).toBe("# saved content");
    expect(useTabs.getState().byId(id)!.path).toBe("/Root/saved.md");
    expect(useTabs.getState().byId(id)!.dirty).toBe(false);
  });

  it("statusbar length count updates after async buffer load (regression)", async () => {
    setBridge(createWebBridge({ seed: { "long.md": "alpha beta gamma 词 语" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    useTabs.getState().open({ id: "w1", path: "/Root/long.md", name: "long.md" });
    await screen.findByTestId("editor-input");
    // F-12: the old regex matched `[\w一-鿿]+`, so the two CJK chars each
    // started a token and the doc read 「5 词」. Two counters now: 3 latin
    // words, 2 characters — and latin wins the dominant-script check.
    await waitFor(() =>
      expect(useEditorInfo.getState().length).toEqual({ chars: 2, words: 3, cjkDominant: false, bytes: 24 }),
    );
    const st = screen.getByTestId("statusbar");
    await waitFor(() => expect(within(st).getByTestId("status-words").textContent).toBe("3 词"));
  });

  it("quick open placeholder panel is registered as command target (smoke: sets ui.quickPanel)", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    commands.run("view.quickOpen");
    await waitFor(() => expect(useUi.getState().quickPanel).toBe("file"));
  });
});
