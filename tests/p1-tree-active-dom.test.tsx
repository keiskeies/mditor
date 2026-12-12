/**
 * F-08 渲染契约 — 树行实际渲染出什么（《01》§3.2 F-08 / §5.3.6 / §5.4）。
 *
 * 样式契约在 tests/p1-tree-active-contract.test.ts（`css:false`，只能读文本）。本文件补的是
 * 只有真实渲染树才能证明的部分：`aria-current` 跟着**活动标签**走（不是跟着点击）、`aria-level`
 * 跟着缩进层级走、目录的 `aria-expanded` 跟着展开态走、脏点只在未保存时出现。
 *
 * 挂在真实 `<App/>` 上：F-08 的症状正是「active 由 useTabs 推导、但没人看得见」，把 active
 * 的来源换成手工传入的 prop 就会让这套断言失去意义。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode, useOutline } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";
import { t } from "../src/i18n";

const DOC = "# Alpha\n";

async function mountWorkspace(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  useWorkspace.getState().setRoot("/Root");
  await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
}

const row = (name: string): HTMLElement => screen.getByTestId(`tree-${name}`);

/** The row's own state classes, so an assertion says `active` rather than a class string. */
const states = (el: HTMLElement): string[] =>
  ["active", "selected", "dir", "file"].filter((k) => el.classList.contains(`tree__row--${k}`));

let fs: ReturnType<typeof createWebBridge>;

beforeEach(async () => {
  __resetSessionGate();
  fs = createWebBridge({
    seed: { "alpha.md": DOC, "beta.md": DOC, "skip.png": "x" },
  });
  setBridge(fs);
  // A directory, for the `aria-level`/`aria-expanded` assertions: only nested rows have a
  // level above 1, and only a directory owns the expansion state.
  await fs.createDir("/Root/docs");
  await fs.createFile("/Root/docs/guide.md");
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useOutline.getState().clear();
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true, statusbarVisible: true });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* the current file (F-08 proper)                                      */
/* ------------------------------------------------------------------ */

describe("F-08 the tree marks the file being edited", () => {
  it("marks nothing while no file is open", async () => {
    await mountWorkspace();
    expect(within(screen.getByTestId("tree")).queryAllByRole("treeitem", { current: "page" })).toHaveLength(0);
    expect(screen.getByTestId("tree-alpha.md").className).not.toContain("tree__row--active");
  });

  it("marks the row of the active tab, and only that one", async () => {
    await mountWorkspace();
    await openFile("/Root/beta.md");
    const current = within(screen.getByTestId("tree")).getAllByRole("treeitem", { current: "page" });
    expect(current.map((r) => r.getAttribute("data-path"))).toEqual(["/Root/beta.md"]);
    expect(states(row("beta.md"))).toContain("active");
    expect(states(row("alpha.md"))).not.toContain("active");
  });

  it("moves the marker when the active tab changes", async () => {
    await mountWorkspace();
    await openFile("/Root/alpha.md");
    await openFile("/Root/beta.md");
    expect(row("beta.md").getAttribute("aria-current")).toBe("page");
    // Back to alpha without closing beta: the marker follows the *active* tab, it is not
    // a record of what was last clicked.
    const alphaTab = useTabs.getState().tabs.find((x) => x.path === "/Root/alpha.md")!;
    useTabs.getState().setActive(alphaTab.id);
    await waitFor(() => expect(row("alpha.md").getAttribute("aria-current")).toBe("page"));
    expect(row("beta.md").hasAttribute("aria-current")).toBe(false);
  });

  it("drops the marker when the file's tab closes", async () => {
    await mountWorkspace();
    await openFile("/Root/alpha.md");
    const tab = useTabs.getState().tabs.find((x) => x.path === "/Root/alpha.md")!;
    await useTabs.getState().close(tab.id);
    await waitFor(() => expect(row("alpha.md").hasAttribute("aria-current")).toBe(false));
  });

  it("untitled buffers mark no row", async () => {
    // A new buffer has no path, so there is nothing in the tree to mark; the class must
    // not leak onto an arbitrary row (`node.path === null` would be false for real rows,
    // but an empty-string path would match a root-shaped node).
    await mountWorkspace();
    useTabs.getState().openUntitled();
    expect(within(screen.getByTestId("tree")).queryAllByRole("treeitem", { current: "page" })).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* §5.4 tree semantics                                                 */
/* ------------------------------------------------------------------ */

describe("F-08 the tree is a tree to an assistive technology", () => {
  it("exposes tree → treeitem with a level per indent", async () => {
    await mountWorkspace();
    const tree = within(screen.getByRole("tree"));
    fireEvent.click(screen.getByTestId("tree-docs"));
    await waitFor(() => expect(screen.getByTestId("tree-guide.md")).toBeTruthy());

    // `aria-level` is not one of the ARIA properties dom-testing-library indexes for
    // treeitem, so the level is read from the attribute the component writes.
    const levelOf = (path: string): string | null =>
      tree.getAllByRole("treeitem").find((r) => r.getAttribute("data-path") === path)?.getAttribute("aria-level") ?? null;
    expect([levelOf("/Root/docs"), levelOf("/Root/alpha.md"), levelOf("/Root/beta.md")]).toEqual(["1", "1", "1"]);
    // The nested file only appears once `docs` is expanded, and one indent deeper it sits
    // one level lower. Root-level rows sit at level 1 — the workspace itself is the tree's
    // label (aria-label on the wrapper), not a row.
    expect(levelOf("/Root/docs/guide.md")).toBe("2");
  });

  it("publishes the directory's expansion state", async () => {
    await mountWorkspace();
    const dir = row("docs");
    expect(dir.getAttribute("role")).toBe("treeitem");
    expect(dir.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(dir);
    await waitFor(() => expect(row("docs").getAttribute("aria-expanded")).toBe("true"));
    fireEvent.click(row("docs"));
    await waitFor(() => expect(row("docs").getAttribute("aria-expanded")).toBe("false"));
    // A file is not expandable: publishing `aria-expanded="false"` on it would make an
    // AT announce a collapsible that can never open.
    expect(row("alpha.md").hasAttribute("aria-expanded")).toBe(false);
  });

  it("publishes which row the tree's own cursor is on", async () => {
    await mountWorkspace();
    expect(row("alpha.md").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(row("alpha.md"));
    expect(row("alpha.md").getAttribute("aria-selected")).toBe("true");
    // Arrow keys move the same attribute (rows are dir-first, so beta follows alpha).
    const tree = screen.getByTestId("tree");
    tree.focus();
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByTestId("tree-beta.md").getAttribute("aria-selected")).toBe("true"));
    expect(row("alpha.md").getAttribute("aria-selected")).toBe("false");
  });

  it("keeps `current` and `selected` as separate claims", async () => {
    // `aria-current="page"` = "this is the document you are editing"; `aria-selected` =
    // "this is the tree's cursor". Merging them would lose one of the two facts F-08 is
    // about, so each must move without dragging the other along.
    await mountWorkspace();
    // (1) cursor moves, marker stays put.
    const tree = screen.getByTestId("tree");
    tree.focus();
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    await waitFor(() => expect(row("docs").getAttribute("aria-selected")).toBe("true"));
    expect(row("docs").hasAttribute("aria-current")).toBe(false);
    // (2) marker moves, cursor stays put.
    await openFile("/Root/beta.md");
    await waitFor(() => expect(row("beta.md").getAttribute("aria-current")).toBe("page"));
    expect(row("beta.md").getAttribute("aria-selected")).toBe("false");
    expect(row("docs").getAttribute("aria-selected")).toBe("true");
  });
});

/* ------------------------------------------------------------------ */
/* the dirty dot (《02》 artboard 1)                                    */
/* ------------------------------------------------------------------ */

describe("F-08 the dirty dot means unsaved and nothing else", () => {
  const dot = (name: string): HTMLElement | null => screen.queryByTestId(`tree-dirty-${name}`);

  it("appears only for an unsaved file", async () => {
    await mountWorkspace();
    await openFile("/Root/alpha.md");
    expect(dot("alpha.md")).toBeNull();
    const tab = useTabs.getState().tabs.find((x) => x.path === "/Root/alpha.md")!;
    useTabs.getState().setDirty(tab.id, true);
    await waitFor(() => expect(dot("alpha.md")).toBeTruthy());
    expect(dot("alpha.md")!.getAttribute("aria-label")).toBe(t("tree.dirty"));
    // A dirty file is not thereby the current file, and vice versa: two facts, two marks.
    expect(states(row("alpha.md"))).toContain("active");
    expect(dot("beta.md")).toBeNull();
  });

  it("disappears when the buffer is saved", async () => {
    await mountWorkspace();
    await openFile("/Root/alpha.md");
    const tab = useTabs.getState().tabs.find((x) => x.path === "/Root/alpha.md")!;
    useTabs.getState().setDirty(tab.id, true);
    await waitFor(() => expect(dot("alpha.md")).toBeTruthy());
    useTabs.getState().setDirty(tab.id, false);
    await waitFor(() => expect(dot("alpha.md")).toBeNull());
    // The active marker survives: saving ends the dirty state, not the session.
    expect(row("alpha.md").getAttribute("aria-current")).toBe("page");
  });

  it("marks a file that is dirty but not open in front", async () => {
    await mountWorkspace();
    await openFile("/Root/alpha.md");
    await openFile("/Root/beta.md");
    const alpha = useTabs.getState().tabs.find((x) => x.path === "/Root/alpha.md")!;
    useTabs.getState().setDirty(alpha.id, true);
    await waitFor(() => expect(dot("alpha.md")).toBeTruthy());
    expect(states(row("alpha.md"))).not.toContain("active");
    expect(states(row("beta.md"))).toContain("active");
  });
});

/* ------------------------------------------------------------------ */
/* the icons (Phase 1 「文件夹/文件图标」)                                */
/* ------------------------------------------------------------------ */

describe("F-08 folder and file icons", () => {
  it("draws one glyph per row, chosen by kind", async () => {
    await mountWorkspace();
    const glyph = (name: string): Element | null => row(name).querySelector(".tree__icon");
    expect(glyph("alpha.md")!.getAttribute("data-icon")).toBe("file");
    expect(glyph("docs")!.getAttribute("data-icon")).toBe("folder");
    fireEvent.click(row("docs"));
    await waitFor(() => expect(glyph("docs")!.getAttribute("data-icon")).toBe("folder-open"));
  });

  it("keeps the glyph out of the accessible name", async () => {
    await mountWorkspace();
    expect(row("docs").querySelector(".tree__icon")!.getAttribute("aria-hidden")).toBe("true");
    // The row's name stays the bare filename — no "folder"/"file" prefix.
    expect(row("docs").textContent).toBe("▸docs");
    expect(row("alpha.md").textContent).toBe("alpha.md");
  });

  it("shows every file regardless of extension (「纯文本编辑」)", async () => {
    // The icon change must not disturb FR-file-02's successor rule: the tree never
    // filters — a non-markdown file still gets a row (it opens as plain text).
    await mountWorkspace();
    expect(within(screen.getByTestId("tree")).getByTestId("tree-skip.png")).toBeTruthy();
  });
});
