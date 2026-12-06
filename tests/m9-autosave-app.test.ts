/**
 * M9 slice 1 — the autosave *adapter*: triggers, single-writer rule, teardown.
 *
 * These tests run against the real stores and the real `saveTab`, with only the
 * bridge mocked (the project's established seam). What they add over the model
 * suite is the part that only a mounted app can get wrong:
 *  - "off" must leave no interval running (fake timers prove it by advancing);
 *  - the interval must be rebuilt when the mode changes (otherwise switching to
 *    "5s" would need a restart);
 *  - two ticks in a row must not produce two concurrent writes;
 *  - a failed write must not be counted as a save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebBridge } from "../src/bridge/web.js";
import { setBridge } from "../src/bridge/index.js";
import { useSettings } from "../src/app/settings.js";
import { useTabs, nextTabId } from "../src/app/stores.js";
import { useConflict } from "../src/fs/conflict.js";
import { editorSessions } from "../src/editor/sessions.js";
import {
  __resetAutoSave,
  autosaveSavedCount,
  installAutoSave,
  runAutoSave,
} from "../src/fs/autoSave.js";
import { AUTOSAVE_INTERVAL_MS } from "../src/fs/autosaveModel.js";

/**
 * a bridge whose writeFile records every call and can be told to fail.
 *
 * The web bridge is an in-memory FS rooted at `/Root`; a tab path outside it has
 * no parent node, so a write would fail with NotFound and the test would be
 * asserting the bridge's rejection instead of the autosave decision. Every seed
 * path below is therefore `/Root/...` and pre-created on the bridge.
 */
const SEED_DIR = "/Root";

/** every file the suite writes, pre-created on the in-memory bridge */
const SEED_FILES: Record<string, string> = {
  "auto.md": "seed",
  "clean.md": "seed",
  "conflict.md": "seed",
  "ghost.md": "seed",
  "slow.md": "seed",
  "fail.md": "seed",
  "off.md": "seed",
  "tick.md": "seed",
  "switch.md": "seed",
  "stop.md": "seed",
  "blur.md": "seed",
  "dispose.md": "seed",
};

function installRecordingBridge() {
  const writes: { path: string; text: string }[] = [];
  const b = createWebBridge({ seed: SEED_FILES });
  const realWrite = b.writeFile.bind(b);
  b.writeFile = async (path, text, eol, bom) => {
    writes.push({ path, text });
    return realWrite(path, text, eol, bom);
  };
  setBridge(b);
  return { writes, b };
}

function seedTab(path: string, text: string, opts: { dirty?: boolean; conflict?: boolean } = {}) {
  const id = nextTabId();
  useTabs.getState().open({ id, path, name: path.split(/[\\/]/).pop() ?? "doc.md" });
  editorSessions.ensure(id, text, {
    mode: "source",
    wordWrap: true,
    fontSize: 14,
    lineHeight: 1.6,
    lineNumbers: true,
  });
  // markSaved so the buffer starts clean, then let the caller dirty it
  editorSessions.markSaved(id);
  if (opts.dirty) {
    editorSessions.replaceDoc(id, text + "\nmore");
    useTabs.getState().setDirty(id, true);
  }
  if (opts.conflict) useConflict.getState().add(id, path);
  useTabs.getState().setActive(id);
  return id;
}

beforeEach(() => {
  __resetAutoSave();
  editorSessions.disposeAll();
  useTabs.setState({ tabs: [], activeId: null });
  useConflict.setState({ list: [] });
  useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "5s" } }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("autosave adapter: the write path", () => {
  it("writes the active dirty tab and counts exactly one save", async () => {
    const { writes } = installRecordingBridge();
    seedTab("/Root/auto.md", "hello", { dirty: true });
    const d = await runAutoSave("manual");
    expect(d).toEqual({ save: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.text).toBe("hello\nmore");
    expect(autosaveSavedCount()).toBe(1);
  });

  it("does not write when nothing is dirty", async () => {
    const { writes } = installRecordingBridge();
    seedTab("/Root/clean.md", "hello");
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "clean" });
    expect(writes).toHaveLength(0);
    expect(autosaveSavedCount()).toBe(0);
  });

  it("does not write an untitled buffer", async () => {
    const { writes } = installRecordingBridge();
    const id = useTabs.getState().openUntitled();
    editorSessions.ensure(id, "draft", {
      mode: "source",
      wordWrap: true,
      fontSize: 14,
      lineHeight: 1.6,
      lineNumbers: true,
    });
    editorSessions.markSaved(id);
    editorSessions.replaceDoc(id, "draft2");
    useTabs.getState().setDirty(id, true);
    useTabs.getState().setActive(id);
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "untitled" });
    expect(writes).toHaveLength(0);
  });

  it("does not write over an FR-file-09 conflict", async () => {
    const { writes } = installRecordingBridge();
    seedTab("/Root/conflict.md", "mine", { dirty: true, conflict: true });
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "conflict" });
    expect(writes).toHaveLength(0);
  });

  it("a clean tab with no buffer is 'clean', not 'no-session' — nothing to write", async () => {
    installRecordingBridge();
    const id = nextTabId();
    useTabs.getState().open({ id, path: "/Root/ghost.md", name: "ghost.md" });
    useTabs.getState().setActive(id);
    // ordering is part of the contract: cleanliness is answered before the
    // session question, so an untouched restored tab never reports a problem
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "clean" });
  });

  it("a *dirty* tab with no buffer cannot be serialised and says so", async () => {
    installRecordingBridge();
    const id = nextTabId();
    useTabs.getState().open({ id, path: "/Root/ghost.md", name: "ghost.md" });
    useTabs.getState().setDirty(id, true); // dirty, but no editor session exists
    useTabs.getState().setActive(id);
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "no-session" });
  });

  it("reports no-session when nothing is active", async () => {
    installRecordingBridge();
    expect(await runAutoSave("timer")).toEqual({ save: false, skip: "no-session" });
  });

  it("a second tick while the first is still writing does not start a second write", async () => {
    const { writes } = installRecordingBridge();
    // make the first write block until released
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const b = createWebBridge();
    const real = b.writeFile.bind(b);
    let calls = 0;
    b.writeFile = async (p, text, eol, bom) => {
      calls++;
      writes.push({ path: p, text });
      await gate;
      return real(p, text, eol, bom);
    };
    setBridge(b);
    seedTab("/Root/slow.md", "v1", { dirty: true });

    const first = runAutoSave("timer");
    // give the first call a chance to enter the write
    await Promise.resolve();
    await Promise.resolve();
    const second = await runAutoSave("timer");
    expect(second).toEqual({ save: false, skip: "in-flight" });
    release();
    await first;
    expect(calls).toBe(1);
    expect(autosaveSavedCount()).toBe(1);
  });

  it("a failed write is not counted as a save and leaves the tab dirty", async () => {
    const b = createWebBridge();
    b.writeFile = async () => {
      throw new Error("disk full");
    };
    setBridge(b);
    const id = seedTab("/Root/fail.md", "v1", { dirty: true });
    await runAutoSave("timer");
    expect(autosaveSavedCount()).toBe(0);
    expect(useTabs.getState().byId(id)?.dirty).toBe(true);
  });
});

describe("autosave adapter: the triggers", () => {
  it("'off' leaves no interval behind", async () => {
    vi.useFakeTimers();
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "off" } }));
    const dispose = installAutoSave();
    seedTab("/Root/off.md", "v1", { dirty: true });
    vi.advanceTimersByTime(AUTOSAVE_INTERVAL_MS * 4);
    expect(autosaveSavedCount()).toBe(0);
    dispose();
  });

  it("'5s' fires on the interval", async () => {
    vi.useFakeTimers();
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "5s" } }));
    const dispose = installAutoSave();
    seedTab("/Root/tick.md", "v1", { dirty: true });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_INTERVAL_MS);
    expect(autosaveSavedCount()).toBe(1);
    dispose();
  });

  it("switching mode to '5s' starts the interval without a restart", async () => {
    vi.useFakeTimers();
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "off" } }));
    const dispose = installAutoSave();
    seedTab("/Root/switch.md", "v1", { dirty: true });
    vi.advanceTimersByTime(AUTOSAVE_INTERVAL_MS * 2);
    expect(autosaveSavedCount()).toBe(0);
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "5s" } }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_INTERVAL_MS);
    expect(autosaveSavedCount()).toBe(1);
    dispose();
  });

  it("switching mode back to 'off' stops the interval", async () => {
    vi.useFakeTimers();
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "5s" } }));
    const dispose = installAutoSave();
    seedTab("/Root/stop.md", "v1", { dirty: true });
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "off" } }));
    vi.advanceTimersByTime(AUTOSAVE_INTERVAL_MS * 3);
    expect(autosaveSavedCount()).toBe(0);
    dispose();
  });

  it("'focusout' saves on window blur but not while the app keeps focus", async () => {
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "focusout" } }));
    const dispose = installAutoSave();
    seedTab("/Root/blur.md", "v1", { dirty: true });

    // still in-app: the blur came from an internal element
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    window.dispatchEvent(new Event("blur"));
    await Promise.resolve();
    expect(autosaveSavedCount()).toBe(0);

    focusSpy.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    await vi.waitFor(() => expect(autosaveSavedCount()).toBe(1));
    focusSpy.mockRestore();
    dispose();
  });

  it("dispose removes the blur listener and the interval", async () => {
    vi.useFakeTimers();
    installRecordingBridge();
    useSettings.setState((s) => ({ ...s, settings: { ...s.settings, autoSave: "5s" } }));
    const dispose = installAutoSave();
    seedTab("/Root/dispose.md", "v1", { dirty: true });
    dispose();
    vi.advanceTimersByTime(AUTOSAVE_INTERVAL_MS * 3);
    expect(autosaveSavedCount()).toBe(0);
  });
});
