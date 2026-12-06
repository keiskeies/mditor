/**
 * FR-file-03 最大标签数（默认 25）+ FR-tab-02 标签右键菜单（关闭其他/关闭右侧/关闭所有）.
 *
 * Both rows are exercised through the *real* UI: the tab strip's context menu,
 * the 文件 menu items, the command bus, and the restore-session path. The tab
 * store's `closeOthers`/`closeAll` reducers are deliberately not the thing under
 * test — they are raw and unprompted, which is exactly why wiring the menu to
 * them naively would have violated FR-file-08 (see the guard tests below).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge, bridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS, sanitizeSettings, MAX_TABS_LIMIT } from "../src/app/settings";
import { runCommand } from "../src/app/commands";
import { openFile, makeRoomForTab, TAB_CAP_ERROR, useWorkspace } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import type { MBridge } from "../src/bridge";

/** the web bridge used by these tests, typed for the readFile assertions */
let b: MBridge;

function paths(): string[] {
  return useTabs.getState().tabs.map((tb) => tb.path ?? "(untitled)");
}

function seeds(n: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 1; i <= n; i++) out[`f${i}.md`] = `content ${i}\n`;
  return out;
}

function cap(): number {
  return useSettings.getState().settings.maxTabs;
}

function warnToasts(): string[] {
  return useUi.getState().toasts.filter((x) => x.kind === "warn").map((x) => x.msg);
}

/** Is a menu row marked unavailable? `aria-disabled`, never `.disabled`: see the
 * 文件-menu test for why unavailable rows stay focusable (APG + 裁决 18) — the same
 * rule now covers the tab strip's and the tree's popups. */
function menuRowOff(testId: string): boolean {
  return screen.getByTestId(testId).getAttribute("aria-disabled") === "true";
}

async function mk(path: string): Promise<string> {
  const r = await openFile(path);
  expect(r.ok, `open ${path} should succeed: ${r.ok ? "" : r.error}`).toBe(true);
  if (!r.ok) throw new Error("unreachable");
  return r.doc.tabId;
}

/** dirty a tab through the real editor pipeline (typing, not store poking) */
function mountAndEdit(tabId: string, text: string): void {
  // when <App/> is mounted, EditorArea already owns the view (and wires
  // onDocChanged); re-parenting it would break the shell, so only attach a view
  // of our own when the tab has no rendered editor (the m6-closewindow shape)
  if (!editorSessions.get(tabId)?.view) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    editorSessions.attach(tabId, el, {
      onDocChanged: (dirty) => useTabs.getState().setDirty(tabId, dirty),
      onCursor: () => undefined,
    });
  }
  const ok = editorSessions.withView(tabId, (v) =>
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }),
  );
  expect(ok, "editor view must be mounted for the edit to travel the real path").toBe(true);
}

async function dirty(tabId: string, text: string): Promise<void> {
  mountAndEdit(tabId, text);
  await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
}

async function clickPrompt(which: "dirty-save" | "dirty-discard" | "dirty-cancel"): Promise<void> {
  const dlg = await screen.findByTestId("dirty-dialog");
  fireEvent.click(within(dlg).getByTestId(which));
  await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument());
}

async function openCtxMenu(tabId: string): Promise<HTMLElement> {
  fireEvent.contextMenu(screen.getByTestId(`tab-${tabId}`));
  return screen.findByTestId("tab-ctxmenu");
}

beforeEach(async () => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  // reset() also clears the module-level patchedSinceLoad buffer, so a cap or a
  // font size patched by the previous test cannot be re-applied over this
  // test's settings when App's async load() resolves mid-test.
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  // localStorage is shared across tests in the same jsdom: an old session.json
  // would silently restore tabs into the next test's assertions
  localStorage.clear();
  b = createWebBridge({ seed: seeds(5) });
  setBridge(b);
  useWorkspace.getState().setRoot("/Root");
});

describe("FR-file-03 tab cap (default 25)", () => {
  it("the default cap is exactly 25 and survives a settings round trip", () => {
    expect(cap()).toBe(25);
    expect(DEFAULT_SETTINGS.maxTabs).toBe(25);
    expect(sanitizeSettings({ maxTabs: 8 }).maxTabs).toBe(8);
    // a hand-edited config must not produce 0/negative/NaN tabs
    expect(sanitizeSettings({ maxTabs: 0 }).maxTabs).toBe(1);
    expect(sanitizeSettings({ maxTabs: -7 }).maxTabs).toBe(1);
    expect(sanitizeSettings({ maxTabs: Number.NaN }).maxTabs).toBe(25);
    expect(sanitizeSettings({ maxTabs: 99999 }).maxTabs).toBe(MAX_TABS_LIMIT);
    expect(sanitizeSettings({ maxTabs: "25" as unknown as number }).maxTabs).toBe(25);
    expect(sanitizeSettings({ maxTabs: 12.4 }).maxTabs).toBe(12);
  });

  it("opening past the cap drops the leftmost clean tab and never exceeds it", async () => {
    useSettings.getState().patch({ maxTabs: 3 });
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    await mk("/Root/f3.md");
    expect(useTabs.getState().tabs).toHaveLength(3);
    await mk("/Root/f4.md");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(3));
    expect(paths()).toEqual(["/Root/f2.md", "/Root/f3.md", "/Root/f4.md"]);
    expect(useTabs.getState().activeId).not.toBe(a);
    // dropping a clean tab costs no work and must not raise a toast
    expect(warnToasts()).toEqual([]);
  });

  it("the cap never discards a dirty tab: refusal + toast when all are dirty", async () => {
    useSettings.getState().patch({ maxTabs: 2 });
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f3.md");
    await dirty(a, "precious A");
    await dirty(c, "precious C");
    useUi.setState({ toasts: [] });
    const r = await openFile("/Root/f4.md");
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toBe(TAB_CAP_ERROR);
    expect(useTabs.getState().tabs).toHaveLength(2);
    expect(paths()).toEqual(["/Root/f1.md", "/Root/f3.md"]);
    expect((await b.readFile("/Root/f1.md")).text).toBe("content 1\n");
    expect(warnToasts().join("\n")).toContain("2");
  });

  it("a cap refusal raises exactly one toast across the open paths", async () => {
    useSettings.getState().patch({ maxTabs: 1 });
    const a = await mk("/Root/f1.md");
    await dirty(a, "keep me");
    useUi.setState({ toasts: [] });
    // quick-open style call site + the low-level helper, both must stay quiet
    expect(makeRoomForTab()).toBe(false);
    const r = await openFile("/Root/f2.md");
    expect(r.ok).toBe(false);
    expect(warnToasts()).toHaveLength(2); // helper + openFile, no double toast per call
  });

  it("the sidebar row reports a refusal once — the reason, not the raw sentinel", async () => {
    // Regression caught by the B55 exe smoke: the tree row toasted
    // "打开失败：tab-cap" *next to* the cap warning, because only quick-open,
    // the search panel and the tree actions had learned about the sentinel.
    useSettings.getState().patch({ maxTabs: 1 });
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await dirty(a, "keep me");
    useUi.setState({ toasts: [] });
    fireEvent.click(await screen.findByTestId("tree-f2.md"));
    await waitFor(() => expect(warnToasts()).toHaveLength(1));
    expect(warnToasts()[0]).toContain("标签页已达上限");
    const errors = useUi.getState().toasts.filter((x) => x.kind === "error").map((x) => x.msg);
    expect(errors).toEqual([]);
    expect(paths()).toEqual(["/Root/f1.md"]);
  });

  it("Ctrl+N obeys the cap by making room, and refuses when nothing is clean", async () => {
    useSettings.getState().patch({ maxTabs: 2 });
    // the command bus only knows file.new once the shell has registered it, so
    // this goes through the mounted app exactly like the shortcut does
    render(<App />);
    await screen.findByTestId("app-shell");
    await mk("/Root/f1.md");
    await runCommand("file.new");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(2));
    expect(paths()).toEqual(["/Root/f1.md", "(untitled)"]);
    // now fill both with unsaved work: Ctrl+N must not evict either
    await dirty(useTabs.getState().tabs[0]!.id, "A");
    await dirty(useTabs.getState().tabs[1]!.id, "B");
    const before = paths();
    useUi.setState({ toasts: [] });
    await runCommand("file.new");
    expect(paths()).toEqual(before);
    expect(useTabs.getState().tabs).toHaveLength(2);
    expect(warnToasts().length).toBe(1);
  });

  it("session restore trims to the cap from the tail so the active tab survives", async () => {
    useSettings.getState().patch({ maxTabs: 3 });
    await bridge().writeAppData(
      "session.json",
      JSON.stringify({
        openFiles: ["/Root/f1.md", "/Root/f2.md", "/Root/f3.md", "/Root/f4.md", "/Root/f5.md"],
        active: "/Root/f5.md",
        root: "/Root",
      }),
    );
    render(<App />);
    await screen.findByTestId("app-shell");
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(3));
    expect(paths()).toEqual(["/Root/f3.md", "/Root/f4.md", "/Root/f5.md"]);
    const active = useTabs.getState().active();
    expect(active && active.path).toBe("/Root/f5.md");
  });

  it("a cap smaller than the restored list still leaves the app usable", async () => {
    useSettings.getState().patch({ maxTabs: 1 });
    await bridge().writeAppData(
      "session.json",
      JSON.stringify({ openFiles: ["/Root/f1.md", "/Root/f2.md"], active: "/Root/f2.md", root: null }),
    );
    render(<App />);
    await screen.findByTestId("app-shell");
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(1));
    expect(paths()).toEqual(["/Root/f2.md"]);
  });
});

describe("FR-tab-02 tab context menu", () => {
  it("right click opens 关闭标签 / 关闭其他标签 / 关闭右侧标签 / 关闭所有标签", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const t1 = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    const menu = await openCtxMenu(t1);
    for (const id of ["ctx-tab-close", "ctx-tab-close-others", "ctx-tab-close-right", "ctx-tab-close-all"])
      expect(within(menu).getByTestId(id)).toBeInTheDocument();
    expect(within(menu).getByTestId("ctx-tab-close").textContent).toBe("关闭标签");
    expect(within(menu).getByTestId("ctx-tab-close-others").textContent).toBe("关闭其他标签");
    expect(within(menu).getByTestId("ctx-tab-close-right").textContent).toBe("关闭右侧标签");
    expect(within(menu).getByTestId("ctx-tab-close-all").textContent).toBe("关闭所有标签");
    expect(menu.getAttribute("role")).toBe("menu");
  });

  it("关闭其他标签 keeps the right-clicked tab even when it is not the active one", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    const d = await mk("/Root/f3.md");
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-others"));
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(1));
    expect(paths()).toEqual(["/Root/f1.md"]);
    expect(useTabs.getState().activeId).toBe(a);
    // the other two tabs lost their editor sessions too, not just their rows
    expect(editorSessions.has(c)).toBe(false);
    expect(editorSessions.has(d)).toBe(false);
  });

  it("关闭其他标签 prompts for every dirty tab and stops at 取消 (FR-file-08)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    const d = await mk("/Root/f3.md");
    await dirty(c, "edit C");
    await dirty(d, "edit D");
    useUi.setState({ toasts: [] });
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-others"));
    // first dirty tab asks; 取消 aborts the whole batch
    await clickPrompt("dirty-cancel");
    expect(paths()).toEqual(["/Root/f1.md", "/Root/f2.md", "/Root/f3.md"]);
    expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument();
    // nothing reached disk, and no second prompt was raised
    expect((await b.readFile("/Root/f2.md")).text).toBe("content 2\n");
    expect((await b.readFile("/Root/f3.md")).text).toBe("content 3\n");
    expect(warnToasts()).toEqual([]);
  });

  it("关闭其他标签 saves the accepted tabs and closes them (保存 path)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    await dirty(c, "saved by menu");
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-others"));
    await clickPrompt("dirty-save");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(1));
    expect((await b.readFile("/Root/f2.md")).text).toBe("saved by menu");
    expect(paths()).toEqual(["/Root/f1.md"]);
  });

  it("关闭右侧标签 acts on the right-clicked tab's position, not the active tab", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    await mk("/Root/f3.md");
    await mk("/Root/f4.md");
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-right"));
    await waitFor(() => expect(paths()).toEqual(["/Root/f1.md"]));
    expect(useTabs.getState().activeId).toBe(a);
  });

  it("关闭右侧标签 of the rightmost tab is an unavailable no-op, and the menu is dismissed by Escape", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    const menu = await openCtxMenu(c);
    expect(within(menu).getByTestId("ctx-tab-close-right").getAttribute("aria-disabled")).toBe("true");
    expect(within(menu).getByTestId("ctx-tab-close-others").getAttribute("aria-disabled")).toBeNull();
    // 裁决 18: the greyed row explains itself, so it stays a focus stop — the HTML attribute
    // would delete it from both the tab order and the accessibility tree.
    expect((within(menu).getByTestId("ctx-tab-close-right") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
    expect(paths()).toEqual(["/Root/f1.md", "/Root/f2.md"]);
    // and a click outside closes it as well (the menu must never trap the user)
    fireEvent.contextMenu(screen.getByTestId(`tab-${c}`));
    expect(screen.getByTestId("tab-ctxmenu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId("tab-ctxmenu")).not.toBeInTheDocument());
    // re-opened: 关闭其他标签 on the rightmost tab keeps it and drops the left one
    fireEvent.contextMenu(screen.getByTestId(`tab-${c}`));
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-others"));
    await waitFor(() => expect(paths()).toEqual(["/Root/f2.md"]));
  });

  it("关闭所有标签 is guarded per tab and leaves the buffers when the answer is 取消", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    await dirty(a, "keep A");
    await dirty(c, "keep C");
    await openCtxMenu(c);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-all"));
    await clickPrompt("dirty-cancel");
    expect(paths()).toEqual(["/Root/f1.md", "/Root/f2.md"]);
    expect((await b.readFile("/Root/f1.md")).text).toBe("content 1\n");
  });

  it("关闭所有标签 with nothing dirty empties the strip and shows the welcome page", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-all"));
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect(useTabs.getState().activeId).toBeNull();
    expect(await screen.findByTestId("welcome")).toBeInTheDocument();
    expect(editorSessions.has(a)).toBe(false);
    // disk untouched, no prompts needed
    expect((await b.readFile("/Root/f1.md")).text).toBe("content 1\n");
    expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument();
  });

  it("关闭标签 in the context menu is the FR-file-08 prompt for a dirty tab", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await dirty(a, "gone");
    await openCtxMenu(a);
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close"));
    await clickPrompt("dirty-discard");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect((await b.readFile("/Root/f1.md")).text).toBe("content 1\n");
  });

  it("the 文件 menu exposes the same three actions and disables them when inapplicable", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await mk("/Root/f1.md");
    fireEvent.click(screen.getByTestId("menu-file"));
    // one tab: others/right are dead ends, so they are unavailable (FR-nav-06). The menubar
    // spells that `aria-disabled` rather than the HTML attribute — APG: 「Disabled menu items
    // are focusable but cannot be activated」+「When a menu item is disabled, aria-disabled is
    // set to true」, and 裁决 18 already decided the same for the palette. `.disabled` would
    // be false for every row here, which is exactly why this reads the attribute.
    expect(menuRowOff("menuitem-tab.closeOthers")).toBe(true);
    expect(menuRowOff("menuitem-tab.closeToRight")).toBe(true);
    expect(menuRowOff("menuitem-tab.closeAll")).toBe(false);
    await mk("/Root/f2.md");
    expect(menuRowOff("menuitem-tab.closeOthers")).toBe(false);
    // closeToRight counts from the *active* tab, which is f2 (rightmost)
    expect(menuRowOff("menuitem-tab.closeToRight")).toBe(true);
    useTabs.getState().setActive(useTabs.getState().tabs[0]!.id);
    await waitFor(() => expect(menuRowOff("menuitem-tab.closeToRight")).toBe(false));
  });

  it("关闭所有标签 through the 文件 menu runs the guarded flow", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    await dirty(a, "unsaved A");
    fireEvent.click(screen.getByTestId("menu-file"));
    fireEvent.click(screen.getByTestId("menuitem-tab.closeAll"));
    await clickPrompt("dirty-discard");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect((await b.readFile("/Root/f1.md")).text).toBe("content 1\n");
  });

  it("the raw store reducers stay unprompted, which is why the menu must not call them", async () => {
    // documents the trap: `useTabs.closeOthers/closeAll` drop buffers silently.
    // If a future change wires the menu straight to them these tests stay green
    // only for the reducer itself; the menu tests above are the real guard.
    await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    useTabs.getState().closeOthers(useTabs.getState().tabs[0]!.id);
    expect(useTabs.getState().tabs).toHaveLength(1);
    useTabs.getState().closeAll();
    expect(useTabs.getState().tabs).toHaveLength(0);
  });
});
