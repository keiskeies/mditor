/**
 * 《03》 R-06 恢复关闭的标签.
 *
 * The stack is only worth having if a reopen brings back what the user lost, so
 * every case here closes a tab through the real flow (`tab.close` / the cap
 * eviction / 「不保存」) and then reopens it through the command bus — never by
 * poking `useTabs.closed` directly. The reducer tests are the exception and are
 * labelled as such.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { runCommand, commands } from "../src/app/commands";
import { openFile, useWorkspace, REOPEN_STACK_MAX } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import type { MBridge } from "../src/bridge";

let b: MBridge;

function paths(): string[] {
  return useTabs.getState().tabs.map((tb) => tb.path ?? "(untitled)");
}

function closedNames(): string[] {
  return useTabs.getState().closed.map((c) => c.name);
}

function toasts(kind?: "info" | "success" | "error" | "warn"): string[] {
  return useUi.getState().toasts.filter((x) => !kind || x.kind === kind).map((x) => x.msg);
}

function menuRowOff(testId: string): boolean {
  return screen.getByTestId(testId).getAttribute("aria-disabled") === "true";
}

async function mk(path: string): Promise<string> {
  const r = await openFile(path);
  expect(r.ok, `open ${path}: ${r.ok ? "" : r.error}`).toBe(true);
  return r.ok ? r.doc.tabId : "";
}

/** dirty a tab through the mounted editor, exactly like typing does */
async function dirty(tabId: string, text: string): Promise<void> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  if (!editorSessions.get(tabId)?.view) {
    editorSessions.attach(tabId, el, {
      onDocChanged: (d) => useTabs.getState().setDirty(tabId, d),
      onCursor: () => undefined,
    });
  }
  editorSessions.withView(tabId, (v) =>
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }),
  );
  await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
}

async function clickPrompt(which: "dirty-save" | "dirty-discard" | "dirty-cancel"): Promise<void> {
  const dlg = await screen.findByTestId("dirty-dialog");
  fireEvent.click(within(dlg).getByTestId(which));
  await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).not.toBeInTheDocument());
}

beforeEach(async () => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1, closed: [] });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear();
  editorSessions.disposeAll();
  b = createWebBridge({ seed: { "f1.md": "content 1\n", "f2.md": "content 2\n", "f3.md": "content 3\n" } });
  setBridge(b as unknown as MBridge);
  useWorkspace.getState().setRoot("/Root");
});

describe("R-06 closed-tab stack", () => {
  it("a closed file tab is remembered by path and reopened from disk", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    fireEvent.click(screen.getByTestId(`tab-${a}`));
    await runCommand("tab.close");
    await waitFor(() => expect(paths()).toEqual(["/Root/f2.md"]));
    expect(closedNames()).toEqual(["f1.md"]);

    await runCommand("tab.reopen");
    await waitFor(() => expect(paths()).toEqual(["/Root/f2.md", "/Root/f1.md"]));
    expect(useTabs.getState().byId(a)).toBeNull(); // a fresh id: openFile owns the tab
    expect(useTabs.getState().active()).not.toBeNull();
    expect(useTabs.getState().active()!.path).toBe("/Root/f1.md");
    expect(useTabs.getState().closed).toHaveLength(0);
    // reopened clean, and the newest entry came back first (LIFO)
    expect(useTabs.getState().tabs.map((t) => t.dirty)).toEqual([false, false]);
  });

  it("untitled work comes back with its text, caret and dirty flag", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("file.new");
    const id = useTabs.getState().activeId!;
    await dirty(id, "half-written note");
    // move the caret somewhere specific so the restore is observable
    editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 5 } }));
    await runCommand("tab.close");
    // the prompt asks (FR-file-08); 「不保存」 is exactly the path that must stay recoverable
    await clickPrompt("dirty-discard");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect(closedNames()).toEqual(["untitled"]);

    await runCommand("tab.reopen");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(1));
    const back = useTabs.getState().activeId!;
    expect(back, "the id is reused so per-doc 视图模式 survives").toBe(id);
    expect(editorSessions.getText(back)).toBe("half-written note");
    expect(useTabs.getState().byId(back)!.dirty).toBe(true);
    expect(editorSessions.isDirty(back)).toBe(true);
    editorSessions.withView(back, (v) =>
      expect(v.state.selection.main.head).toBe(5),
    );
    expect(toasts("info").join("\n")).toContain("untitled");
  });

  it("a pristine empty untitled tab is never remembered", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("file.new");
    await runCommand("tab.close");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect(useTabs.getState().closed).toHaveLength(0);
  });

  it("the stack is LIFO and trims to REOPEN_STACK_MAX from the oldest", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    const c = await mk("/Root/f2.md");
    await mk("/Root/f3.md");
    fireEvent.click(screen.getByTestId(`tab-${a}`));
    await runCommand("tab.close");
    fireEvent.click(screen.getByTestId(`tab-${c}`));
    await runCommand("tab.close");
    expect(closedNames()).toEqual(["f1.md", "f2.md"]);
    await runCommand("tab.reopen");
    expect(paths().includes("/Root/f2.md")).toBe(true); // newest first
    expect(closedNames()).toEqual(["f1.md"]);

    // capacity: the reducer owns the trim, the caller owns the number
    const entries = Array.from({ length: REOPEN_STACK_MAX + 3 }, (_, i) => ({
      id: `x${i}`,
      path: `/Root/x${i}.md`,
      name: `x${i}.md`,
      eol: "lf" as const,
      bom: false,
      text: null,
      sel: null,
      dirty: false,
      mode: "source" as const,
    }));
    for (const e of entries) useTabs.getState().pushClosed(e, REOPEN_STACK_MAX);
    expect(useTabs.getState().closed).toHaveLength(REOPEN_STACK_MAX);
    expect(useTabs.getState().closed[0]!.name).toBe("x3.md"); // x0–x2 evicted
    expect(useTabs.getState().closed[REOPEN_STACK_MAX - 1]!.name).toBe(`x${REOPEN_STACK_MAX + 2}.md`);
  });

  it("the tab-cap eviction is reopenable — the one loss the user never chose", async () => {
    useSettings.getState().patch({ maxTabs: 2 });
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    await mk("/Root/f3.md"); // evicts f1 (clean, leftmost)
    await waitFor(() => expect(paths()).toEqual(["/Root/f2.md", "/Root/f3.md"]));
    expect(a).toBeTruthy();
    expect(closedNames()).toEqual(["f1.md"]);
    await runCommand("tab.reopen");
    await waitFor(() => expect(paths()).toContain("/Root/f1.md"));
  });

  it("reopening a file that is already open does not stack a duplicate, and re-opening clears its entry", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    fireEvent.click(screen.getByTestId(`tab-${a}`));
    await runCommand("tab.close");
    expect(closedNames()).toEqual(["f1.md"]);
    await mk("/Root/f1.md"); // opened by hand instead of by the chord
    expect(useTabs.getState().closed).toHaveLength(0);
    expect(paths().filter((p) => p === "/Root/f1.md")).toHaveLength(1);
  });

  it("the command is greyed on an empty stack and live once something is closed", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(commands.isEnabled("tab.reopen")).toBe(false);
    fireEvent.click(screen.getByTestId("menu-file"));
    expect(menuRowOff("menuitem-tab.reopen")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });

    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    fireEvent.click(screen.getByTestId(`tab-${a}`));
    await runCommand("tab.close");
    expect(commands.isEnabled("tab.reopen")).toBe(true);
    fireEvent.click(screen.getByTestId("menu-file"));
    expect(menuRowOff("menuitem-tab.reopen")).toBe(false);
    expect(screen.getByTestId("menuitem-tab.reopen").textContent).toContain("恢复关闭的标签");
  });

  it("the chord is wired and the menu prints it", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const a = await mk("/Root/f1.md");
    await mk("/Root/f2.md");
    fireEvent.click(screen.getByTestId(`tab-${a}`));
    await runCommand("tab.close");
    await waitFor(() => expect(closedNames()).toEqual(["f1.md"]));
    fireEvent.keyDown(window, { key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(useTabs.getState().closed).toHaveLength(0));
    expect(paths()).toContain("/Root/f1.md");
  });

  it("a reopened untitled keeps the 视图模式 it was closed in", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("file.new");
    const id = useTabs.getState().activeId!;
    useMode.setState({ activeKey: id, perDoc: { [id]: "live" }, mode: "live" });
    await dirty(id, "live mode note");
    await runCommand("tab.close");
    await clickPrompt("dirty-discard");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect(useTabs.getState().closed[0]!.mode).toBe("live");
    await runCommand("tab.reopen");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(1));
    expect(useMode.getState().modeFor(id)).toBe("live");
    expect(editorSessions.getText(id)).toBe("live mode note");
  });

  it("a refused reopen (tab cap) puts the entry back instead of losing it", async () => {
    useSettings.getState().patch({ maxTabs: 1 });
    render(<App />);
    await screen.findByTestId("app-shell");
    // two unsaved untitled buffers, closed one after the other
    await runCommand("file.new");
    await dirty(useTabs.getState().activeId!, "first note");
    await runCommand("tab.close");
    await clickPrompt("dirty-discard");
    await runCommand("file.new");
    await dirty(useTabs.getState().activeId!, "second note");
    await runCommand("tab.close");
    await clickPrompt("dirty-discard");
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(0));
    expect(closedNames()).toEqual(["untitled", "untitled2"]);

    // fill the single slot with a tab the cap may not evict
    const f = await mk("/Root/f1.md");
    await dirty(f, "block");
    await runCommand("tab.reopen");
    expect(paths()).toEqual(["/Root/f1.md"]); // nothing was evicted
    expect(closedNames()).toEqual(["untitled", "untitled2"]); // and nothing was lost
    expect(toasts("warn").join("\n")).toContain("标签页已达上限");
  });
});
