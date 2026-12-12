/**
 * M3 UI integration — the shell wired to the tree model:
 * workspace open -> tree renders, context menu actions, inline rename,
 * Ctrl+P quick open over the scan index (FR-file-01/02/12/14).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { App, __resetSessionGate } from "../src/App";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";
import { useWorkspace } from "../src/fs/docs";
import { useUi, useTabs } from "../src/app/stores";

beforeEach(async () => {
  __resetSessionGate();
  const b = createWebBridge({
    seed: {
      "alpha.md": "# Alpha\n",
      "beta.markdown": "# Beta\n",
      "skip.png": "x",
    },
  });
  setBridge(b);
  await b.createDir("/Root/docs");
  await b.createFile("/Root/docs/guide.md");
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useUi.setState({ quickPanel: null, menuOpen: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openWorkspace() {
  useWorkspace.getState().setRoot("/Root");
  await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
}

describe("M3 sidebar tree in the app shell", () => {
  it("no root -> empty hint; open folder -> tree with filtered files", async () => {
    render(<App />);
    // F-09: with nothing open and no folder the shell hides the sidebar, so the empty
    // hint is reached the way a user reaches it — by asking for the sidebar.
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("sidebar-no-root")).toBeTruthy());
    await openWorkspace();
    expect(screen.getByTestId("tree-root-name").textContent).toBe("Root");
    expect(screen.getByTestId("tree-alpha.md")).toBeTruthy();
    expect(screen.getByTestId("tree-beta.markdown")).toBeTruthy();
    expect(screen.getByTestId("tree-docs")).toBeTruthy();
    // FR-file-02 (「纯文本编辑」): the tree shows every file — no extension filter;
    // a non-markdown file still gets a row (it opens as plain text).
    expect(screen.getByTestId("tree-skip.png")).toBeTruthy();
  });

  it("clicking a dir expands it and filters at the child level too", async () => {
    render(<App />);
    await openWorkspace();
    fireEvent.click(screen.getByTestId("tree-docs"));
    await waitFor(() => expect(screen.getByTestId("tree-guide.md")).toBeTruthy());
    // hidden dirs and filtered files are absent
    expect(within(screen.getByTestId("tree")).queryByText(".git")).toBeNull();
  });

  it("right-click a file -> context menu -> rename via inline prompt updates the row", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await openWorkspace();
    const row = screen.getByTestId("tree-alpha.md");
    fireEvent.contextMenu(row);
    const menu = await screen.findByTestId("ctxmenu");
    expect(within(menu).getByTestId("ctx-rename")).toBeTruthy();
    fireEvent.click(within(menu).getByTestId("ctx-rename"));
    const input = await screen.findByTestId("inline-prompt-input");
    expect((input as HTMLInputElement).value).toBe("alpha.md");
    fireEvent.change(input, { target: { value: "renamed.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("tree-renamed.md")).toBeTruthy());
    expect(within(screen.getByTestId("tree")).queryByTestId("tree-alpha.md")).toBeNull();
    expect((await bridge().exists("/Root/renamed.md")).exists).toBe(true);
  });

  it("context menu delete moves the file away and removes the row", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await openWorkspace();
    fireEvent.contextMenu(screen.getByTestId("tree-beta.markdown"));
    const menu = await screen.findByTestId("ctxmenu");
    fireEvent.click(within(menu).getByTestId("ctx-remove"));
    await waitFor(() => expect(within(screen.getByTestId("tree")).queryByTestId("tree-beta.markdown")).toBeNull());
    expect((await bridge().exists("/Root/beta.markdown")).exists).toBe(false);
  });

  it("context menu on empty area can create a new file at the root", async () => {
    render(<App />);
    await openWorkspace();
    const tree = screen.getByTestId("tree");
    fireEvent.contextMenu(tree);
    const menu = await screen.findByTestId("ctxmenu");
    // 裁决 18: with nothing selected, 「重命名」 explains why it is greyed, so it stays a
    // focus stop — the HTML attribute would delete it from the walk the popup's own hook runs.
    expect(within(menu).getByTestId("ctx-rename").getAttribute("aria-disabled")).toBe("true");
    expect((within(menu).getByTestId("ctx-rename") as HTMLButtonElement).disabled).toBe(false);
    expect(within(menu).getByTestId("ctx-new-file").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(within(menu).getByTestId("ctx-new-file"));
    const input = await screen.findByTestId("inline-prompt-input");
    fireEvent.change(input, { target: { value: "fresh.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("tree-fresh.md")).toBeTruthy());
    // and it opened in a tab (treeActions behaviour)
    await waitFor(() => expect(useTabs.getState().findByPath("/Root/fresh.md")).not.toBeNull());
  });

  it("external fs:changed event refreshes the tree without a manual refresh", async () => {
    render(<App />);
    await openWorkspace();
    await bridge().watchRoot("/Root"); // watch is normally started by App for the root
    await bridge().createFile("/Root/from-outside.md");
    // watcher coalescing window in the panel is 150ms
    await waitFor(() => expect(screen.getByTestId("tree-from-outside.md")).toBeTruthy(), { timeout: 2500 });
  });

  it("Ctrl+P opens quick open; fuzzy query lists matches; Enter opens the file", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openWorkspace();
    // let the quick-open index load
    await useQuick.getState().load("/Root");
    await user.keyboard("{Control>}p{/Control}");
    const input = await screen.findByTestId("quick-open-input");
    await user.type(input, "guid");
    const row = await screen.findByTestId("quick-open-row-docs/guide.md");
    expect(row.textContent).toContain("docs/guide.md");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(useTabs.getState().findByPath("/Root/docs/guide.md")).not.toBeNull());
    expect(screen.queryByTestId("quick-open")).toBeNull();
  });

  it("Ctrl+P with no workspace says so instead of listing nothing", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.keyboard("{Control>}p{/Control}");
    const input = await screen.findByTestId("quick-open-input");
    expect((input as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("quick-open-empty")).toBeTruthy();
  });

  it("tree keyboard nav: arrows move selection, F2 starts rename, Delete removes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await openWorkspace();
    const tree = screen.getByTestId("tree");
    tree.focus();
    fireEvent.keyDown(tree, { key: "ArrowDown" }); // first row (docs dir)
    fireEvent.keyDown(tree, { key: "ArrowDown" }); // alpha.md
    expect(useTree.getState().selected).toBe("/Root/alpha.md");
    fireEvent.keyDown(tree, { key: "F2" });
    expect(useTree.getState().pendingPrompt?.mode).toBe("rename");
    const promptInput = await screen.findByTestId("inline-prompt-input");
    expect((promptInput as HTMLInputElement).value).toBe("alpha.md");
    fireEvent.keyDown(promptInput, { key: "Escape" }); // cancel rename
    await waitFor(() => expect(useTree.getState().pendingPrompt).toBeNull());
    fireEvent.keyDown(tree, { key: "Delete" });
    await waitFor(() => expect(within(tree).queryByTestId("tree-alpha.md")).toBeNull());
  });

  it("session persistence stores the workspace root and restores it", async () => {
    render(<App />);
    await openWorkspace();
    await waitFor(() => useTabs.getState().closeAll()); // no tabs needed; just root persistence
    // wait for the debounced write
    await waitFor(
      async () => {
        const raw = await bridge().readAppData("session.json");
        expect(raw).toContain("/Root");
      },
      { timeout: 3000 },
    );
  });
});
