/**
 * 《03》 R-01 — the draft adapter + boot restore, against the real stores and a
 * real mounted `<App/>`, with only the bridge mocked (the project's established
 * seam, cf. m9-autosave-app / m7-single-instance-app).
 *
 * The split from `r2-drafts-model.test.ts`: the model file proves the
 * decisions; this file proves the *choreography* only a booted app can prove —
 * the debounced write actually fires, the boot effect actually restores,
 * save-as actually clears, and the restored tab is the one the user can keep
 * working in (identical bytes, dirty, caret back).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { useSettings } from "../src/app/settings";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { editorSessions } from "../src/editor/sessions";
import { useWorkspace, closeTab, saveTab, __resetFileOpenDelivery } from "../src/fs/docs";
import {
  DRAFT_WRITE_DEBOUNCE_MS,
  __resetDrafts,
  clearDraft,
  flushDrafts,
  loadDrafts,
  scheduleDraftWrite,
} from "../src/fs/drafts";
import { encodeDrafts, DRAFT_MAX_DOCS } from "../src/fs/draftModel";
import { restoreDrafts } from "../src/fs/draftsRestore";
import { t } from "../src/i18n/index";

/** the raw appData row — read straight from localStorage the way the web bridge stores it */
function rawDrafts(): string | null {
  return localStorage.getItem("mditor:drafts.json");
}

function seedDraftsFile(docs: { id: string; name: string; text: string; sel?: [number, number] }[]): void {
  localStorage.setItem("mditor:drafts.json", encodeDrafts(docs, Date.now()));
}

/** an untitled, dirty tab with a live editor session — the shape a draft comes from */
function seedUntitled(id: string, name: string, text: string): void {
  useTabs.getState().open({ id, path: null, name, dirty: true });
  editorSessions.ensure(id, text, {
    mode: "source",
    wordWrap: true,
    fontSize: 14,
    lineHeight: 1.6,
    lineNumbers: true,
  });
  // `ensure` starts with savedDoc = text (a load); a draft was never saved
  editorSessions.markUnsaved(id);
}

const toastMsgs = (): string[] => useUi.getState().toasts.map((x) => x.msg);

async function flushMicrotasks(): Promise<void> {
  // let the serialized write queue (a promise chain over the synchronous
  // localStorage bridge) run to completion. Deliberately microtask-only:
  // `setTimeout(0)` would be a *fake* timer inside the debounce tests and never
  // fire without another advance.
  for (let i = 0; i < 16; i++) await Promise.resolve();
}

beforeEach(() => {
  __resetSessionGate();
  __resetFileOpenDelivery();
  __resetDrafts();
  setBridge(createWebBridge({ seed: {} }));
  localStorage.clear();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1, closed: [] });
  editorSessions.disposeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ toasts: [], askDirty: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the write side: schedule / flush / clear", () => {
  it("scheduleDraftWrite lands the snapshot after the spec debounce and not before", async () => {
    vi.useFakeTimers();
    try {
      seedUntitled("t1", "untitled", "half-written paragraph");
      scheduleDraftWrite();
      await vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS - 1);
      await flushMicrotasks();
      expect(rawDrafts()).toBeNull(); // still pending — the whole point of a debounce
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      const { docs } = await loadDrafts();
      expect(docs).toEqual([
        { id: "t1", name: "untitled", text: "half-written paragraph", sel: [0, 0] },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a clean empty untitled tab is never persisted (「新建→空→重启：不出现空标签」)", async () => {
    const id = useTabs.getState().openUntitled(); // pristine: clean, ""
    editorSessions.ensure(id, "", {
      mode: "source",
      wordWrap: true,
      fontSize: 14,
      lineHeight: 1.6,
      lineNumbers: true,
    });
    await flushDrafts();
    const { docs } = await loadDrafts();
    expect(docs).toEqual([]);
  });

  it("flushDrafts writes through an already-pending debounce without waiting for it", async () => {
    vi.useFakeTimers();
    try {
      seedUntitled("t1", "untitled", "typed right before the (✕)");
      scheduleDraftWrite(); // the close path may catch this mid-debounce
      await flushDrafts(); // closeWindowFlow awaits exactly this
      const { docs } = await loadDrafts();
      expect(docs[0]?.text).toBe("typed right before the (✕)");
      // and the cancelled debounce must not fire a second, later write
      await vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS * 2);
      await flushMicrotasks();
      const again = await loadDrafts();
      expect(again.docs).toEqual(docs);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clearDraft removes one entry and leaves its siblings; an unknown id rewrites nothing", async () => {
    seedUntitled("t1", "untitled", "keep me");
    seedUntitled("t2", "untitled2", "drop me");
    await flushDrafts();
    expect((await loadDrafts()).docs.map((d) => d.id)).toEqual(["t1", "t2"]);

    const before = rawDrafts();
    await clearDraft("t2");
    expect((await loadDrafts()).docs.map((d) => d.id)).toEqual(["t1"]);

    const after = rawDrafts();
    await clearDraft("t-nonexistent");
    expect(rawDrafts()).toBe(after); // no-op keeps its bytes — clean closes never touch appData
    expect(before).not.toBe(after);
  });

  it("closeTab 「不保存」 on a dirty untitled tab deletes the snapshot; 「不保存」 on a clean one never wrote one", async () => {
    // the panel seam is what FR-file-08's three-state answer travels on
    // (dirtyGuard falls back to the 2-button bridge confirm only when absent)
    useUi.setState({ askDirty: async () => "discard" as const });
    seedUntitled("t1", "untitled", "text the user explicitly threw away");
    await flushDrafts();
    expect((await loadDrafts()).docs).toHaveLength(1);

    expect(await closeTab("t1")).toBe(true);
    expect((await loadDrafts()).docs).toEqual([]);
  });

  it("the 21st dirty draft evicts the oldest and says so (《03》§5.1 验收 4)", async () => {
    // The model file proves *which* entry goes; this proves the user is told.
    // An unannounced eviction is the failure mode the cap was supposed to
    // improve on (silent loss), so the toast is part of the acceptance, not a
    // courtesy — hence an app-level assertion over the real snapshot path.
    for (let i = 1; i <= DRAFT_MAX_DOCS + 1; i++) seedUntitled(`t${i}`, `untitled${i}`, `body ${i}`);
    await flushDrafts();
    const { docs } = await loadDrafts();
    expect(docs).toHaveLength(DRAFT_MAX_DOCS);
    expect(docs[0]?.id).toBe("t2"); // the oldest lost its slot
    expect(docs[docs.length - 1]?.id).toBe(`t${DRAFT_MAX_DOCS + 1}`);
    expect(toastMsgs()).toContain(t("toast.draftsCapped", { max: DRAFT_MAX_DOCS }));
  });
});

describe("the boot side: a real <App/> restores drafts after the session", () => {
  it("seeded drafts come back as tabs: same bytes, dirty, caret restored, toast shown", async () => {
    seedDraftsFile([
      { id: "t7", name: "untitled", text: "line one\r\nline two", sel: [2, 9] },
      { id: "t8", name: "untitled2", text: "两篇都回来" },
    ]);
    render(<App />);

    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(2));
    const t7 = useTabs.getState().byId("t7");
    const t8 = useTabs.getState().byId("t8");
    expect(t7).toMatchObject({ path: null, name: "untitled", dirty: true });
    expect(t8).toMatchObject({ path: null, name: "untitled2", dirty: true });

    // Every line comes back; the CRLF seed arrives LF-normalized because that is
    // what the *editor buffer* is (CodeMirror normalizes hard breaks on any
    // load, and the live snapshot pipeline only ever stores `getText`, which is
    // already LF — the envelope itself round-trips raw bytes verbatim, proven in
    // the model suite). Restoring the same normalization as a file load is the
    // consistent behavior; the tab's bytes on disk will be LF like any untitled
    // one saved from here.
    await waitFor(() => expect(editorSessions.getText("t7")).toBe("line one\nline two"));
    expect(editorSessions.getText("t8")).toBe("两篇都回来");
    // the invariant: the restore path must not have rebased `savedDoc` onto the
    // text it installed — *any* content reads as unsaved
    expect(editorSessions.isDirty("t7")).toBe(true);
    // caret restored through the detached-state path (`setSelection` before mount)
    await waitFor(() => expect(editorSessions.selection("t7")).toEqual([2, 9]));
    expect(toastMsgs()).toContain(t("toast.draftsRestored", { n: 2 }));
  });

  it("restoring does not dirty a draft beyond its content: retyping is not required for the flag", async () => {
    // the empty-text draft is the one honest exception (see draftsRestore):
    // "" against the "" baseline is a pristine tab, and the store flag says so
    seedDraftsFile([{ id: "t9", name: "untitled", text: "" }]);
    render(<App />);
    await waitFor(() => expect(useTabs.getState().byId("t9")).toBeTruthy());
    expect(useTabs.getState().byId("t9")?.dirty).toBe(false);
    expect(editorSessions.isDirty("t9")).toBe(false);
  });

  it("save-as success deletes the draft entry (《03》§5.1 清理)", async () => {
    seedDraftsFile([{ id: "t7", name: "untitled", text: "work that is now on disk" }]);
    render(<App />);
    await waitFor(() => expect(useTabs.getState().byId("t7")).toBeTruthy());
    // boot consumed the file into live state; the rewrite keeps the entry alive
    // (「按脏态重算」), so the entry must still be here right before the save
    await flushMicrotasks();
    expect((await loadDrafts()).docs.map((d) => d.id)).toEqual(["t7"]);

    const r = await saveTab("t7");
    expect(r.ok).toBe(true);
    expect(useTabs.getState().byId("t7")).toMatchObject({ path: "/Root/saved.md", dirty: false });
    expect((await loadDrafts()).docs).toEqual([]);
  });

  it("a full window restores nothing and destroys nothing (cap stop, not eviction)", async () => {
    useSettings.getState().patch({ maxTabs: 1 });
    localStorage.setItem(
      "mditor:session.json",
      JSON.stringify({ v: 1, openFiles: ["/Root/keep.md"], active: null, root: null }),
    );
    // seed the file the session will restore
    await bridge().writeFile("/Root/keep.md", "on disk", "lf", false);
    seedDraftsFile([{ id: "t1", name: "untitled", text: "would not fit" }]);
    render(<App />);

    await waitFor(() => expect(useTabs.getState().findByPath("/Root/keep.md")).toBeTruthy());
    await flushMicrotasks();
    // the session tab survived…
    expect(useTabs.getState().tabs).toHaveLength(1);
    // …and the draft the cap refused is still on disk for the next boot
    expect((await loadDrafts()).docs.map((d) => d.id)).toEqual(["t1"]);
    expect(toastMsgs()).not.toContain(t("toast.draftsRestored", { n: 1 }));
  });

  it("an entry over the size cap is announced as lost, not silently skipped", async () => {
    seedDraftsFile([{ id: "t1", name: "untitled", text: "a".repeat(1024 * 1024 + 1) }]);
    render(<App />);
    await waitFor(() => expect(toastMsgs()).toContain(t("toast.draftsDropped", { n: 1 })));
    expect(useTabs.getState().tabs).toHaveLength(0);
  });

  it("drafts restore even when 恢复会话 is off — losing text beats an unwanted tab", async () => {
    // judgement call pinned by a test: FR-tab-04's toggle governs *session tabs*;
    // an untitled draft exists nowhere else (see restoreDrafts' header comment)
    useSettings.getState().patch({ restoreSession: false });
    seedDraftsFile([{ id: "t4", name: "untitled", text: "only copy in memory" }]);
    render(<App />);
    await waitFor(() => expect(useTabs.getState().byId("t4")).toBeTruthy());
    expect(editorSessions.getText("t4")).toBe("only copy in memory");
  });

  it("a later Ctrl+N cannot reuse a restored draft's id (bumpTabIdSeq)", async () => {
    seedDraftsFile([{ id: "t9", name: "untitled", text: "draft" }]);
    render(<App />);
    await waitFor(() => expect(useTabs.getState().byId("t9")).toBeTruthy());
    // whatever ids the boot consumed, the *next* fresh tab must not be `t9`
    const fresh = useTabs.getState().openUntitled();
    expect(fresh).not.toBe("t9");
    expect(useTabs.getState().tabs.filter((x) => x.id === "t9")).toHaveLength(1);
  });
});

describe("restoreDrafts as an importable step (the App effect's contract)", () => {
  it("is idempotent: a second run over already-restored untitled tabs adds nothing", async () => {
    seedDraftsFile([{ id: "t3", name: "untitled", text: "once only" }]);
    await restoreDrafts();
    expect(useTabs.getState().tabs.map((x) => x.id)).toEqual(["t3"]);
    await restoreDrafts(); // mergeOnRestore drops ids already open as untitled
    expect(useTabs.getState().tabs.map((x) => x.id)).toEqual(["t3"]);
  });
});
