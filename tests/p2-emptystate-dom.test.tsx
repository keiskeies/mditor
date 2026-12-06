/**
 * F-16 空状态 dom 契约 (《01》 §5.6、§7「空状态视觉统一」).
 *
 * tests/p2-emptystate-contract.test.ts proves the *source* is one component with the §5.6
 * strings. This file proves the parts that only exist once React has rendered: the tree's
 * fallback is reached through a real session (the 「开始」 card owns the plain empty session,
 * so a mount is the only way to see both), the search panel's body answers a run that found
 * nothing, and the shared illustration really is `aria-hidden` in the tree — the copy stays
 * in 标题/说明 for a screen reader (§5.8 图标与文本分离).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode, useSearch } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { openFile, useWorkspace } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { useSettings } from "../src/app/settings";
import { useOutline } from "../src/app/stores";
import { t } from "../src/i18n/index";

beforeEach(() => {
  __resetSessionGate();
  setBridge(
    createWebBridge({
      seed: { "a.md": "alpha line\nkeep cat here\n", "img.png": "x", "sub/c.md": "deep cat\n" },
    }),
  );
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", sidebarRevealed: false, searchFocusTick: 0 });
  useOutline.getState().clear();
  useSearch.getState().clear();
});

describe("侧栏无根 (§5.6 第 2 行)", () => {
  /**
   * A session opened from a file picker has a document but no folder — the one route to the
   * tree's own empty state, because without a tab the 「开始」 card answers instead (F-09).
   */
  async function mountNoRootTree(): Promise<void> {
    render(<App />);
    await openFile("/Root/a.md");
    useUi.getState().setSidebarOpen(true);
    // The tree's own empty state replaces the whole scroller, so `tree` (the populated
    // list) is absent; the sidebar body is the anchor that survives both shapes.
    await waitFor(() => expect(screen.getByTestId("tree-open-folder")).toBeTruthy());
  }

  it("draws the illustration, the card's own sentence, and one 打开文件夹 action", async () => {
    await mountNoRootTree();

    const block = screen.getByTestId("sidebar").querySelector(".emptystate") as HTMLElement;
    expect(block).toBeTruthy();
    expect(block.getAttribute("data-empty-icon")).toBe("folder");
    expect(block.querySelector(".emptystate__title")?.textContent).toBe(t("start.title"));
    expect(block.querySelector(".emptystate__desc")?.textContent).toContain(t("start.desc.a"));
    // The chord is live, not transcribed (§5.6 数字/快捷键按平台格式化).
    expect(block.querySelector(".emptystate__desc .chord__key")?.textContent).toBeTruthy();
    // 主行动最多 1 个
    expect(block.querySelectorAll(".emptystate__action button")).toHaveLength(1);
    expect(screen.getByTestId("tree-open-folder").textContent).toContain(t("welcome.openFolder"));
  });

  it("hides the picture from the accessibility tree", async () => {
    await mountNoRootTree();
    const art = screen.getByTestId("sidebar").querySelector(".emptystate__art") as HTMLElement;
    expect(art.getAttribute("aria-hidden")).toBe("true");
    // No text of its own: everything a reader announces is in 标题 + 说明.
    expect(art.textContent).toBe("");
  });

  it("says the empty state once, and the action opens a folder", async () => {
    await mountNoRootTree();
    // `sidebar-no-root` belongs to the 「开始」 card (pinned to 还没有打开文件夹). The tree
    // fallback must not duplicate that id, or a session with a folder open but no tree root
    // would answer the name twice.
    expect(screen.queryAllByTestId("sidebar-no-root")).toHaveLength(0);
    expect(screen.getAllByText(t("start.title"))).toHaveLength(1);
    fireEvent.click(screen.getByTestId("tree-open-folder"));
    await waitFor(() => expect(screen.getByTestId("tree-root-name").textContent).toBe("Root"));
  });
});

describe("全局搜索无结果 (§5.6 第 4 行)", () => {
  async function mountPanel() {
    render(<App />);
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
  }

  it("answers an empty run with 标题 + 说明 + 清除筛选, and stops repeating itself up top", async () => {
    useWorkspace.getState().setRoot("/Root");
    await mountPanel();
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "zebra" } });
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));

    const title = screen.getByTestId("search-no-results");
    expect(title.textContent).toBe(t("search.noResults"));
    const block = title.closest(".emptystate") as HTMLElement;
    expect(block.querySelector(".emptystate__desc")?.textContent).toBe(t("search.noResults.desc"));
    expect(screen.getByTestId("search-clear-filters").textContent).toBe(t("search.clearFilters"));
    // The panel owns this sentence now; the status line prints it a second time no more.
    expect(screen.queryByTestId("search-summary")).toBeNull();
    expect(screen.getByTestId("search-status").textContent).toBe("");
  });

  it("清除筛选 drops the filters that hid the matches and re-runs", async () => {
    useWorkspace.getState().setRoot("/Root");
    await mountPanel();
    fireEvent.click(screen.getByTestId("search-toggle-filters"));
    await waitFor(() => expect(screen.getByTestId("search-include")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-include"), { target: { value: "*.png" } });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat" } });
    fireEvent.keyDown(screen.getByTestId("search-include"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().results).toHaveLength(0);
    expect(screen.getByTestId("search-no-results")).toBeTruthy();

    fireEvent.click(screen.getByTestId("search-clear-filters"));
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().include).toBe("");
    expect(useSearch.getState().results.length).toBeGreaterThan(0);
    expect(screen.queryByTestId("search-no-results")).toBeNull();
    // The status line comes back for a run that found something — same number as the store.
    expect(screen.getByTestId("search-summary").textContent).toContain(
      String(useSearch.getState().results.length),
    );
  });

  it("asks for a folder when there is no workspace, in the same shape", async () => {
    await mountPanel(); // no root set: the panel cannot scan anything
    const title = screen.getByTestId("search-no-root");
    expect(title.textContent).toBe(t("search.noRoot"));
    expect(title.closest(".emptystate")?.querySelector(".emptystate__pic")).toBeTruthy();
  });
});
