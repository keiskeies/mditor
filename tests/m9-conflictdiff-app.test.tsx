/**
 * M9 slice 4 — FR-file-09 compare: the side-by-side diff panel opens when the
 * conflict bar's "对比" button is clicked, showing local vs disk. The close button
 * and Escape dismiss it. The bar itself is unchanged in this test — the slice's
 * own m3-conflict tests cover reload/keep-mine end to end; here we only cover
 * the new compare path.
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
import { ConflictDiffPanel } from "../src/panels/conflictDiff";
import { t, setLang } from "../src/i18n";

beforeEach(async () => {
  setLang("zh");
  const b = createWebBridge({ seed: { "a.md": "disk v1\n", "b.md": "keep me\n" } });
  setBridge(b);
  useTabs.getState().closeAll();
  editorSessions.disposeAll();
  useConflict.setState({ list: [] });
  useUi.setState({ toasts: [], conflictDiff: null });
  await b.watchRoot("/Root");
});

async function openTab(path: string) {
  const r = await openFile(path);
  expect(r.ok).toBe(true);
  return (r as { doc: { tabId: string } }).doc.tabId;
}

describe("FR-file-09 compare panel (M9 slice 4)", () => {
  it("compare button opens the diff panel with local vs disk texts", async () => {
    render(<EditorArea />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "line1\nline2\nline3\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "line1\nEXTERNAL\nline3\n");
    await checkExternalChanges(["/Root/a.md"]);
    const bar = await screen.findByTestId("conflict-bar");
    expect(bar).toBeTruthy();
    // the compare button is the 3rd one in the bar
    fireEvent.click(screen.getByTestId("conflict-compare"));
    const panel = await screen.findByTestId("conflict-diff");
    expect(panel).toBeTruthy();
    // the local pane shows the del block (line2), the disk pane shows the add block (EXTERNAL)
    await waitFor(() => {
      expect(screen.getByTestId("conflict-diff-local").textContent).toContain("line2");
      expect(screen.getByTestId("conflict-diff-disk").textContent).toContain("EXTERNAL");
    });
  });

  it("close button dismisses the panel and clears the store", async () => {
    render(<EditorArea />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "mine\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "theirs\n");
    await checkExternalChanges(["/Root/a.md"]);
    fireEvent.click(screen.getByTestId("conflict-compare"));
    await screen.findByTestId("conflict-diff");
    fireEvent.click(screen.getByTestId("conflict-diff-close"));
    await waitFor(() => expect(useUi.getState().conflictDiff).toBeNull());
    expect(screen.queryByTestId("conflict-diff")).toBeNull();
  });

  it("Escape dismisses the panel", async () => {
    render(<EditorArea />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "mine\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "theirs\n");
    await checkExternalChanges(["/Root/a.md"]);
    fireEvent.click(screen.getByTestId("conflict-compare"));
    await screen.findByTestId("conflict-diff");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(useUi.getState().conflictDiff).toBeNull());
  });

  it("backdrop click dismisses the panel", async () => {
    render(<EditorArea />);
    const tabId = await openTab("/Root/a.md");
    editorSessions.replaceDoc(tabId, "mine\n");
    useTabs.getState().setDirty(tabId, true);
    await bridge().writeFile("/Root/a.md", "theirs\n");
    await checkExternalChanges(["/Root/a.md"]);
    fireEvent.click(screen.getByTestId("conflict-compare"));
    const mask = await screen.findByTestId("conflict-diff");
    // click the mask itself (not a child)
    fireEvent.mouseDown(mask, { target: mask });
    await waitFor(() => expect(useUi.getState().conflictDiff).toBeNull());
  });

  it("identical texts show the empty message, not two identical panes", async () => {
    render(<EditorArea />);
    const tabId = await openTab("/Root/b.md");
    // make local identical to disk
    const diskText = "keep me\n";
    editorSessions.replaceDoc(tabId, diskText);
    useTabs.getState().setDirty(tabId, true);
    // the external write produces the same content → no visible diff
    await bridge().writeFile("/Root/b.md", diskText);
    await checkExternalChanges(["/Root/b.md"]);
    // no conflict is raised because the text is unchanged — instead, manually
    // open the panel with identical texts to verify the empty-state branch
    useUi.getState().openConflictDiff({ tabId, path: "/Root/b.md", local: diskText, disk: diskText });
    const panel = await screen.findByTestId("conflict-diff");
    expect(panel).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("conflict-diff-empty")).toBeTruthy());
    expect(screen.queryByTestId("conflict-diff-local")).toBeNull();
  });

  it("i18n: compare keys render in both locales", async () => {
    // zh
    setLang("zh");
    const zhLocal = t("conflict.compareLocal");
    expect(zhLocal).toContain("本地");
    setLang("en");
    const enLocal = t("conflict.compareLocal");
    expect(enLocal).toMatch(/local/i);
    const enTitle = t("conflict.compareTitle", { name: "x.md" });
    expect(enTitle).toContain("x.md");
    const enEmpty = t("conflict.compareEmpty");
    expect(enEmpty).toMatch(/identical/i);
  });

  it("the untitled-tab diff panel renders with the i18n fallback title", async () => {
    // a new untitled tab (no path) — the conflict bar is not involved; we open
    // the panel directly to prove the untitled title fallback is correct
    render(<ConflictDiffPanel />);
    useUi.getState().openConflictDiff({ tabId: "x", path: null, local: "a", disk: "b" });
    const panel = await screen.findByTestId("conflict-diff");
    expect(panel).toBeTruthy();
    const title = screen.getByTestId("conflict-diff-title").textContent;
    expect(title).toContain(t("conflict.compareUntitled"));
  });
});
