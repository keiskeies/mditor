/**
 * FR-tab-04 单实例 (B61) — the page's half of the delivery protocol.
 *
 * The design doc states FR-tab-04 in one line (「二次启动带文件参数 → 聚焦已有窗口并
 * 打开该文件」). That line has a shell side and a page side; this suite owns the page
 * side, where the interesting failures live:
 *
 *   - the wake-up event carries **no path** (ruling 29): the shell queue is the single
 *     authority, because a Tauri emit to a page that has no listener yet is *dropped*.
 *     A page that read the payload would pass a payload-shaped test while the shipped
 *     build lost the file during window creation;
 *   - draining must be **idempotent** (ruling 30): `takePendingOpens` empties the
 *     queue, so a path can never open twice no matter which channel wins the race —
 *     while a genuinely *later* launch may re-queue the same path;
 *   - two entry points call the drain (App's startup probe + the event wake-up), so it
 *     must not race itself;
 *   - a *third* launch arriving mid-drain is still served (the drain loops until the
 *     queue is empty);
 *   - `file.open` must not turn a delivered path into a **file dialog** — B61's
 *     headline defect was the registration dropping its `ctx`, so the user saw a
 *     picker they never asked for.
 *
 * The shell side (argv filter, queue dedup) is pinned by Rust unit tests
 * (`state::open_filter_tests`, `commands::open_queue_tests`); doc ↔ code agreement is
 * pinned by `m7-single-instance-contract.test.ts`; the focus/queue ordering plus the
 * plugin's own behaviour are smoke tested on the packaged exe (M7.md §2 rows #153+).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { setBridge } from "../src/bridge";
import type { MBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import {
  openFile,
  drainFileOpenQueue,
  lastExternallyOpenedPath,
  registerFileCommands,
  useWorkspace,
  loadRecent,
  recentPaths,
  __resetFileOpenDelivery,
} from "../src/fs/docs";
import { commands, runCommand } from "../src/app/commands";
import { useTabs, useUi } from "../src/app/stores";

/** the web bridge's stand-in for the single-instance plugin handing us a path */
function queueFileOpen(path: string): void {
  const fire = (globalThis as Record<string, unknown>).__mditor_queueFileOpen as
    | ((p: string) => void)
    | undefined;
  if (!fire) throw new Error("web bridge has no __mditor_queueFileOpen hook");
  fire(path);
}

/** Let pending microtasks/macrotasks run until `pred` holds (bounded). */
async function waitForAsync(pred: () => boolean, tries = 40): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(pred(), "condition never became true").toBe(true);
}

function openPaths(): string[] {
  // `TabMeta.path` is nullable (an untitled buffer has none), so the helper narrows:
  // an open *file* tab always has one, and a null here would be a bug worth failing on.
  return useTabs
    .getState()
    .tabs.map((t) => t.path)
    .filter((p): p is string => !!p);
}

function activePath(): string | null {
  const s = useTabs.getState();
  const tab = s.activeId ? s.tabs.find((t) => t.id === s.activeId) : null;
  return tab ? tab.path : null;
}

function toastTexts(): string[] {
  return useUi.getState().toasts.map((t) => t.msg);
}

describe("FR-tab-04 single-instance delivery (page side)", () => {
  beforeEach(() => {
    __resetFileOpenDelivery();
    setBridge(createWebBridge({ seed: { "a.md": "alpha\n", "b.md": "beta\n" } }));
    useTabs.getState().closeAll();
    useUi.setState({ toasts: [] });
    useWorkspace.getState().setRoot("/Root");
  });

  it("opens a path handed over by a second launch", async () => {
    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(openPaths()).toEqual(["/Root/a.md"]);
    expect(activePath()).toBe("/Root/a.md");
  });

  it("the wake-up carries no path: the queue is the authority (ruling 29)", async () => {
    const seen: string[] = [];
    const b: MBridge = createWebBridge({ seed: { "a.md": "alpha\n" } });
    setBridge(b);
    b.onEvent((e) => seen.push(e.kind));
    queueFileOpen("/Root/a.md");
    // the listener saw exactly one payload-free wake-up …
    expect(seen).toEqual(["app:file-open"]);
    // … and the path itself travelled through the queue
    expect(await b.takePendingOpens()).toEqual(["/Root/a.md"]);
  });

  it("draining twice does not open the file twice (ruling 30)", async () => {
    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(await drainFileOpenQueue()).toBe(0);
    expect(openPaths()).toEqual(["/Root/a.md"]);
  });

  it("a delivered path already open in a *background* tab is focused (B61-2 exe finding)", async () => {
    // the shipped build opened the tab but left the previously active one on screen:
    // the reload branch of `openFile` keeps focus where it was, which is correct for
    // an on-disk change and wrong for a launch the user is asking about.
    await openFile("/Root/b.md");
    await openFile("/Root/a.md");
    expect(activePath()).toBe("/Root/a.md");
    useTabs.getState().setActive(useTabs.getState().findByPath("/Root/b.md")!.id);
    expect(activePath()).toBe("/Root/b.md");

    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(openPaths()).toEqual(["/Root/b.md", "/Root/a.md"]); // not duplicated
    expect(activePath()).toBe("/Root/a.md"); // and shown
  });

  it("a wake-up arriving after session restore still focuses the delivered file", async () => {
    // restore awaits the drain *before* it picks the remembered active tab, so a
    // delivery that lands earlier wins by ordering. But the shell queue is fed by the
    // plugin callback, which can run after the page mounted: then the startup probe
    // drains an empty queue, restore finishes with the remembered tab, and the
    // delivery has to assert itself. Both orders must end in the same state.
    await openFile("/Root/b.md");
    const first = await drainFileOpenQueue(); // the empty-queue probe drain
    expect(first).toBe(0);
    expect(activePath()).toBe("/Root/b.md");
    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(activePath()).toBe("/Root/a.md");
  });

  it("an already-open tab is re-activated rather than duplicated", async () => {
    await openFile("/Root/a.md");
    queueFileOpen("/Root/a.md");
    await drainFileOpenQueue();
    expect(openPaths()).toEqual(["/Root/a.md"]);
    expect(activePath()).toBe("/Root/a.md");
  });

  it("delivers every queued path in order, keeping the last one active", async () => {
    queueFileOpen("/Root/a.md");
    queueFileOpen("/Root/b.md");
    expect(await drainFileOpenQueue()).toBe(2);
    expect(openPaths()).toEqual(["/Root/a.md", "/Root/b.md"]);
    expect(activePath()).toBe("/Root/b.md");
    expect(lastExternallyOpenedPath()).toBe("/Root/b.md");
  });

  it("a launch that names the same file twice queues it once", async () => {
    queueFileOpen("/Root/a.md");
    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(openPaths()).toEqual(["/Root/a.md"]);
  });

  it("picks up a third launch that arrives while the first batch is opening", async () => {
    // The drain loops until the queue is empty, so a request landing *during* an
    // in-flight open is served by the same pass instead of waiting for a wake-up that
    // may never come. The slow read is what keeps the first pass in flight, and the
    // timing is deliberately loose (30 ms read vs. a 10 ms hand-over) so this is a
    // deterministic interleaving rather than a flaky race.
    const slow = createWebBridge({ seed: { "a.md": "alpha\n", "b.md": "beta\n" } });
    const fastRead = slow.readFile.bind(slow);
    slow.readFile = async (p: string) => {
      await new Promise((r) => setTimeout(r, 30));
      return fastRead(p);
    };
    setBridge(slow);
    queueFileOpen("/Root/a.md");
    const drain = drainFileOpenQueue();
    await new Promise((r) => setTimeout(r, 10));
    queueFileOpen("/Root/b.md");
    expect(await drain).toBe(2);
    expect(openPaths().sort()).toEqual(["/Root/a.md", "/Root/b.md"]);
  });

  it("a path that cannot be opened is reported, never silently dropped", async () => {
    queueFileOpen("/Root/nope.md");
    expect(await drainFileOpenQueue()).toBe(0);
    expect(openPaths()).toEqual([]);
    await waitForAsync(() => toastTexts().length > 0);
    expect(toastTexts().join("|")).toMatch(/nope\.md/);
  });

  it("concurrent drains do not race each other", async () => {
    // App's startup probe and the event wake-up both call the drain; the loser must
    // return without walking the queue a second time.
    queueFileOpen("/Root/a.md");
    queueFileOpen("/Root/b.md");
    const both = await Promise.all([drainFileOpenQueue(), drainFileOpenQueue()]);
    // single-flight is *one walk* shared by both callers (ruling 30), so the count
    // is not the sum of the two calls — the point is that the files opened once.
    expect(Math.max(...both)).toBe(2);
    expect(openPaths().sort()).toEqual(["/Root/a.md", "/Root/b.md"]);
  });

  it("file.open with a path opens that file; without one it asks the user", async () => {
    // B61's headline defect: the registration *ignored* the path it was handed, so a
    // delivered file became a file dialog. Both halves of the contract are pinned.
    registerFileCommands();
    const dialog = vi.fn();
    const b = createWebBridge({ seed: { "a.md": "alpha\n" } });
    b.openMarkdownFile = dialog;
    setBridge(b);

    await runCommand("file.open", { path: "/Root/a.md" });
    await waitForAsync(() => openPaths().includes("/Root/a.md"));
    expect(dialog, "a delivered path must never open a dialog").not.toHaveBeenCalled();

    await runCommand("file.open");
    await waitForAsync(() => dialog.mock.calls.length > 0);
    expect(commands.get("file.open"), "the palette entry still exists").toBeTruthy();
  });

  it("a delivered path lands in the recent list like any other open", async () => {
    queueFileOpen("/Root/a.md");
    await drainFileOpenQueue();
    const recent = await loadRecent();
    expect(recentPaths(recent.recentFiles)).toContain("/Root/a.md");
  });

  it("an empty queue costs nothing and reports nothing", async () => {
    expect(await drainFileOpenQueue()).toBe(0);
    expect(toastTexts()).toEqual([]);
    expect(lastExternallyOpenedPath()).toBe(null);
  });
});
