/**
 * appendix A `Ctrl+Shift+W` 关闭窗口 — FR-file-08 guard.
 *
 * The window may only be closed once no dirty buffer would be lost: the flow
 * walks every dirty tab, offers the save/cancel choice, saves what the user
 * accepted, and only then asks the host to close the window. The web bridge
 * counts close requests instead of closing (a page cannot close a browser tab),
 * which is exactly what these tests assert.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { closeWindowFlow, openFile, confirmDiscardDirtyTabs, useWorkspace } from "../src/fs/docs";
import { useTabs } from "../src/app/stores";
import { editorSessions } from "../src/editor/sessions";

function closes(): number {
  return Number((globalThis as Record<string, unknown>).__mditor_windowCloses ?? 0);
}

/** Let pending microtasks/macrotasks run until `pred` holds (bounded). */
async function waitForAsync(pred: () => boolean, tries = 20): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(pred(), "condition never became true").toBe(true);
}

/**
 * Mount the tab's editor exactly like EditorArea does, so edits travel through
 * the real pipeline (view dispatch -> state mirror -> onDocChanged -> tab.dirty).
 */
function mountEditor(tabId: string): void {
  const el = document.createElement("div");
  document.body.appendChild(el);
  editorSessions.attach(tabId, el, {
    onDocChanged: (dirty) => useTabs.getState().setDirty(tabId, dirty),
    onCursor: () => undefined,
  });
}

function edit(tabId: string, text: string): void {
  const ok = editorSessions.withView(tabId, (v) =>
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }),
  );
  expect(ok, "editor view must be mounted for the edit to travel the real path").toBe(true);
}

describe("Ctrl+Shift+W close window (FR-file-08 guard)", () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).__mditor_windowCloses = 0;
    setBridge(createWebBridge({ seed: { "a.md": "alpha\n", "b.md": "beta\n" } }));
    useTabs.getState().closeAll();
    useWorkspace.getState().setRoot("/Root");
  });

  it("closes immediately when nothing is dirty", async () => {
    await openFile("/Root/a.md");
    expect(useTabs.getState().tabs).toHaveLength(1);
    await closeWindowFlow();
    expect(closes()).toBe(1);
  });

  it("with no tabs open at all it still closes the window", async () => {
    await closeWindowFlow();
    expect(closes()).toBe(1);
  });

  it("asks first, then saves the buffer to disk, then closes", async () => {
    const b = createWebBridge({ seed: { "a.md": "alpha\n" } });
    let asked = 0;
    b.confirm = async () => {
      asked++;
      return true; // user chose the save flow
    };
    setBridge(b);
    await openFile("/Root/a.md");
    const tab = useTabs.getState().activeId!;
    mountEditor(tab);
    edit(tab, "edited on screen");
    expect(useTabs.getState().byId(tab)!.dirty).toBe(true);
    await closeWindowFlow();
    expect(asked, "one prompt for the one dirty tab").toBe(1);
    const disk = await b.readFile("/Root/a.md");
    expect(disk.text).toBe("edited on screen");
    expect(closes()).toBe(1);
  });

  it("cancel keeps everything: no disk write, no close, tab still dirty", async () => {
    const b = createWebBridge({ seed: { "a.md": "alpha\n" } });
    b.confirm = async () => false;
    setBridge(b);
    await openFile("/Root/a.md");
    const tab = useTabs.getState().activeId!;
    mountEditor(tab);
    edit(tab, "precious work");
    await closeWindowFlow();
    const disk = await b.readFile("/Root/a.md");
    expect(disk.text).toBe("alpha\n");
    expect(closes()).toBe(0);
    expect(useTabs.getState().byId(tab)!.dirty).toBe(true);
  });

  it("asks once per dirty tab and stops at the first cancel", async () => {
    const b = createWebBridge({ seed: { "a.md": "alpha\n", "b.md": "beta\n" } });
    const titles: string[] = [];
    let n = 0;
    b.confirm = async (title: string) => {
      titles.push(title);
      n++;
      return n === 1; // accept the first, cancel the second
    };
    setBridge(b);
    await openFile("/Root/a.md");
    const tabA = useTabs.getState().activeId!;
    await openFile("/Root/b.md");
    const tabB = useTabs.getState().activeId!;
    mountEditor(tabA);
    mountEditor(tabB);
    edit(tabA, "A edited");
    edit(tabB, "B edited");
    const r = await confirmDiscardDirtyTabs();
    expect(r.ok).toBe(false);
    expect(titles).toHaveLength(2);
    // the accepted one was saved, the cancelled one untouched
    expect((await b.readFile("/Root/a.md")).text).toBe("A edited");
    expect((await b.readFile("/Root/b.md")).text).toBe("beta\n");
  });

  it("heartbeats the shell while the prompt is open so the stall hatch cannot eat the guard", async () => {
    // The shell lets a *repeated* close through once its claim goes stale
    // (src-tauri/src/state.rs CLOSE_STALL_MS = 5 s) so a wedged renderer can never
    // trap the user. A live page must therefore refresh the claim while its user
    // is deciding, or a 6-second think would silently discard the buffer.
    const b = createWebBridge({ seed: { "a.md": "alpha\n" } });
    const box: { release: ((v: boolean) => void) | null } = { release: null };
    b.confirm = () => new Promise<boolean>((res) => (box.release = res));
    setBridge(b);
    await openFile("/Root/a.md");
    const tab = useTabs.getState().activeId!;
    mountEditor(tab);
    edit(tab, "precious work");
    (globalThis as Record<string, unknown>).__mditor_closeTouches = 0;
    (globalThis as Record<string, unknown>).__mditor_closeCancels = 0;

    vi.useFakeTimers();
    try {
      const flow = closeWindowFlow();
      await vi.advanceTimersByTimeAsync(4_500); // 2+ heartbeat intervals, still under the 5 s hatch
      expect(Number((globalThis as Record<string, unknown>).__mditor_closeTouches ?? 0)).toBeGreaterThanOrEqual(2);
      expect(closes(), "no close while the user has not answered").toBe(0);
      box.release?.(false); // the user chooses 取消
      await flow;
    } finally {
      vi.useRealTimers();
    }
    expect(Number((globalThis as Record<string, unknown>).__mditor_closeCancels ?? 0)).toBe(1);
    expect(closes()).toBe(0);
    expect((await b.readFile("/Root/a.md")).text).toBe("alpha\n");
    expect(useTabs.getState().byId(tab)!.dirty).toBe(true);
  });

  it("a second close request while the guard runs does not prompt twice", async () => {
    const b = createWebBridge({ seed: { "a.md": "alpha\n" } });
    let asked = 0;
    const box: { release: ((v: boolean) => void) | null } = { release: null };
    b.confirm = () => {
      asked++;
      return new Promise<boolean>((res) => (box.release = res));
    };
    setBridge(b);
    await openFile("/Root/a.md");
    const tab = useTabs.getState().activeId!;
    mountEditor(tab);
    edit(tab, "x");
    const first = closeWindowFlow();
    await waitForAsync(() => asked === 1);
    await closeWindowFlow(); // Alt+F4 while the (✕) prompt is already up
    expect(asked, "the re-entrant request must be swallowed").toBe(1);
    box.release?.(false);
    await first;
    expect(closes()).toBe(0);
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it("the command is registered and the chord is bound", async () => {
    const { commands } = await import("../src/app/commands");
    const { SUBLIME_BINDINGS } = await import("../src/app/keymap");
    const { registerFileCommands } = await import("../src/fs/docs");
    registerFileCommands(); // idempotent: re-registering replaces the definition
    const cmd = commands.list().find((c) => c.id === "window.close");
    expect(cmd, "window.close must exist on the command bus").toBeTruthy();
    expect(cmd!.titleKey).toBe("cmd.closeWindow");
    expect(SUBLIME_BINDINGS.some((b) => b.accelerator === "Mod+Shift+W" && b.command === "window.close")).toBe(true);
  });
});
