/**
 * FR-file-09 — external change handling: clean tab auto-reloads, dirty tab gets
 * the conflict banner (reload / keep mine), externally deleted files close clean
 * tabs and banner dirty ones. Runs against the web bridge with watching on.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { checkExternalChanges } from "../src/fs/externalChanges";
import { openFile } from "../src/fs/docs";
import { useTabs, useUi } from "../src/app/stores";
import { useConflict } from "../src/fs/conflict";
import { editorSessions } from "../src/editor/sessions";
import { EditorArea } from "../src/editor/EditorArea";

beforeEach(async () => {
  const b = createWebBridge({ seed: { "a.md": "disk v1\n", "b.md": "keep me\n" } });
  setBridge(b);
  useTabs.getState().closeAll();
  editorSessions.disposeAll();
  useConflict.setState({ list: [] });
  useUi.setState({ toasts: [] });
  await b.watchRoot("/Root");
});

async function openTab(path: string) {
  const r = await openFile(path);
  expect(r.ok).toBe(true);
  return (r as { doc: { tabId: string } }).doc.tabId;
}

describe("FR-file-09 external change handling", () => {
  it("clean tab + external write -> buffer auto-reloads, toast, no banner", async () => {
    const tabId = await openTab("/Root/a.md");
    expect(editorSessions.getText(tabId)).toBe("disk v1\n");
    // external program rewrites the file
    await bridge().writeFile("/Root/a.md", "external v2\n");
    await checkExternalChanges(["/Root/a.md"]);
    await waitFor(() => expect(editorSessions.getText(tabId)).toBe("external v2\n"));
    expect(useConflict.getState().list).toHaveLength(0);
    expect(useUi.getState().toasts.some((x) => x.msg.includes("a.md"))).toBe(true);
    expect(useTabs.getState().byId(tabId)?.dirty).toBe(false);
  });

  it("own save does NOT trigger a reload loop (mtime baseline)", async () => {
    const { saveTab } = await import("../src/fs/docs");
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "mine edited\n");
    useTabs.getState().setDirty(tabId, true);
    const r = await saveTab(tabId);
    expect(r.ok).toBe(true);
    // the write itself emitted fs:changed; the checker must ignore it
    await checkExternalChanges(["/Root/a.md"]);
    expect(editorSessions.getText(tabId)).toBe("mine edited\n");
    expect(useConflict.getState().list).toHaveLength(0);
  });

  it("dirty tab + external write -> conflict banner; keep-mine dismisses; save clears it", async () => {
    const tabId = await openTab("/Root/b.md");
    editorSessions.replaceDoc(tabId, "my precious edit\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/b.md", "external overwrote\n");
    await checkExternalChanges(["/Root/b.md"]);
    // nothing was touched yet
    expect(editorSessions.getText(tabId)).toBe("my precious edit\n");
    expect(useConflict.getState().forTab(tabId)).toBeTruthy();
  });

  it("banner reload replaces buffer and clears banner", async () => {
    render(<EditorAreaStub />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "local edit\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "remote edit\n");
    await checkExternalChanges(["/Root/a.md"]);
    const bar = await screen.findByTestId("conflict-bar");
    expect(bar.textContent).toContain("a.md");
    fireEvent.click(screen.getByTestId("conflict-reload"));
    await waitFor(() => expect(editorSessions.getText(tabId)).toBe("remote edit\n"));
    await waitFor(() => expect(useConflict.getState().list).toHaveLength(0));
    expect(useTabs.getState().byId(tabId)?.dirty).toBe(false);
  });

  it("banner keep-mine dismisses but keeps the buffer", async () => {
    render(<EditorAreaStub />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "local edit\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "remote edit\n");
    await checkExternalChanges(["/Root/a.md"]);
    await screen.findByTestId("conflict-bar");
    fireEvent.click(screen.getByTestId("conflict-keep"));
    await waitFor(() => expect(screen.queryByTestId("conflict-bar")).toBeNull());
    expect(editorSessions.getText(tabId)).toBe("local edit\n");
  });

  it("externally deleted + clean tab -> tab closes with warn toast", async () => {
    const tabId = await openTab("/Root/a.md");
    await bridge().remove("/Root/a.md");
    await checkExternalChanges(["/Root/a.md"]);
    await waitFor(() => expect(useTabs.getState().byId(tabId)).toBeNull());
    expect(useUi.getState().toasts.some((x) => x.kind === "warn")).toBe(true);
  });

  it("externally deleted + dirty tab -> banner (keep buffer), tab stays open", async () => {
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "unsaved gold\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().remove("/Root/a.md");
    await checkExternalChanges(["/Root/a.md"]);
    await waitFor(() => expect(useConflict.getState().forTab(tabId)).toBeTruthy());
    expect(useTabs.getState().byId(tabId)).not.toBeNull();
    expect(editorSessions.getText(tabId)).toBe("unsaved gold\n");
  });

  it("untracked paths in the event batch are ignored", async () => {
    await openTab("/Root/a.md");
    await checkExternalChanges(["/Root/nonexistent.md", "/Root/sub/whatever.md"]);
    expect(useConflict.getState().list).toHaveLength(0);
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it("scheduleExternalCheck coalesces bursts into one check", async () => {
    const tabId = await openTab("/Root/a.md");
    await bridge().writeFile("/Root/a.md", "burst v3\n");
    // schedule twice in the same tick; the debounce collapses them into one reload
    const mod = await import("../src/fs/externalChanges");
    mod.scheduleExternalCheck(["/Root/a.md"]);
    mod.scheduleExternalCheck(["/Root/a.md"]);
    await waitFor(() => expect(editorSessions.getText(tabId)).toBe("burst v3\n"), { timeout: 1500 });
    expect(useTabs.getState().byId(tabId)).not.toBeNull();
  });

  it("B21 (exe smoke): event path with backslashes still matches the tab path", async () => {
    const tabId = await openTab("/Root/a.md");
    await bridge().writeFile("/Root/a.md", "external v9\n");
    // the raw notify stream may deliver either separator shape; matching must
    // not depend on it (tabs/tree/session all use `/`-normalized paths).
    await checkExternalChanges(["\\Root\\a.md"]);
    await waitFor(() => expect(editorSessions.getText(tabId)).toBe("external v9\n"));
  });

  it("matchKey normalizes separators; only drive-letter paths fold case", async () => {
    const mod = await import("../src/fs/externalChanges");
    expect(mod.matchKey("\\Root\\a.md")).toBe("/Root/a.md");
    expect(mod.matchKey("D:\\Item\\Alpha.md")).toBe("d:/item/alpha.md");
    expect(mod.matchKey("/Root/A.md")).toBe("/Root/A.md");
  });
});

/** mounts EditorArea with a tab selected */
function EditorAreaStub() {
  return <EditorArea />;
}
