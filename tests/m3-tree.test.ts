/**
 * M3 tests — workspace tree model, fs mutations, quick-open scoring, watcher
 * coalescing, and the command-layer wiring (FR-file-01/02/09/11/12/14).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import {
  useTree,
  keepEntry,
  sortNodes,
  findNode,
  mapNode,
  removeNode,
  insertNode,
  visibleRows,
  parentOf,
  toNode,
  type TreeNode,
} from "../src/fs/tree";
import { setQuickExtensionsProvider } from "../src/fs/quickOpen";
import {
  beginNew,
  beginRename,
  submitPrompt,
  cancelPrompt,
  removeSelected,
  isDirPath,
} from "../src/fs/treeActions";
import { useQuick, searchItems, type QuickItem } from "../src/fs/quickOpen";
import { useTabs } from "../src/app/stores";
import { commands } from "../src/app/commands";
import { registerTreeCommands } from "../src/fs/fsCommands";
import { registerFileCommands } from "../src/fs/docs";

const ROOT = "/Root";

function entry(name: string, path: string, dir: boolean) {
  return { name, path, dir, size: 0, mtimeMs: 0 };
}
function node(name: string, path: string, dir: boolean, extra: Partial<TreeNode> = {}): TreeNode {
  return { name, path, dir, expanded: false, loaded: false, children: null, ...extra };
}

beforeEach(async () => {
  const b = createWebBridge({
    seed: {
      "a.md": "# a",
      "b.md": "# b",
      "notes.txt": "txt",
      "image.png": "binary-ish",
    },
  });
  setBridge(b);
  await b.createDir("/Root/sub");
  await b.createFile("/Root/sub/c.md");
  await b.createFile("/Root/sub/deep.txt");
  await b.createDir("/Root/sub/inner");
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useTabs.getState().closeAll();
  registerFileCommands();
  registerTreeCommands();
});

// ---------------------------------------------------------------------------
// pure tree helpers (FR-file-02)
// ---------------------------------------------------------------------------

describe("tree helpers", () => {
  it("keepEntry: every file is shown — dirs and files alike (「纯文本编辑」)", () => {
    const exts = ["md"]; // retained signature; the list no longer filters
    expect(keepEntry(entry("x.md", "/Root/x.md", false), exts)).toBe(true);
    expect(keepEntry(entry("x.png", "/Root/x.png", false), exts)).toBe(true);
    expect(keepEntry(entry("deep", "/Root/sub/deep", true), exts)).toBe(true);
    expect(keepEntry(entry("c.md", "/Root/sub/c.md", false), exts)).toBe(true);
    expect(keepEntry(entry("c.bin", "/Root/sub/c.bin", false), exts)).toBe(true);
  });

  it("sortNodes puts dirs first, natural order within", () => {
    const s = sortNodes([
      node("zeta.md", "/zeta.md", false),
      node("sub2", "/sub2", true),
      node("sub10", "/sub10", true),
      node("alpha.md", "/alpha.md", false),
    ]);
    expect(s.map((n) => n.name)).toEqual(["sub2", "sub10", "alpha.md", "zeta.md"]);
  });

  it("mapNode / removeNode / insertNode are immutable", () => {
    const tree = [node("sub", "/sub", true, { loaded: true, children: [node("a.md", "/sub/a.md", false)] })];
    const before = JSON.stringify(tree);
    // mapNode rewrites a node in place (label change); path-keyed moves use renameEntry
    const mapped = mapNode(tree, "/sub/a.md", (n) => ({ ...n, name: "b.md" }));
    expect(JSON.stringify(tree)).toBe(before);
    expect(findNode(mapped, "/sub/a.md")?.name).toBe("b.md");
    expect(mapped[0]!.children![0]).not.toBe(tree[0]!.children![0]);

    const removed = removeNode(tree, "/sub/a.md");
    expect(findNode(removed, "/sub/a.md")).toBeNull();
    expect(JSON.stringify(tree)).toBe(before);

    const withNew = insertNode(tree, "/sub", entry("z.md", "/sub/z.md", false));
    expect(findNode(withNew, "/sub/z.md")).not.toBeNull();
    expect(JSON.stringify(tree)).toBe(before);
  });

  it("visibleRows flattens only expanded dirs", () => {
    const tree = [
      node("open", "/open", true, { expanded: true, loaded: true, children: [node("x.md", "/open/x.md", false)] }),
      node("closed", "/closed", true, { expanded: false, loaded: true, children: [node("y.md", "/closed/y.md", false)] }),
    ];
    const rows = visibleRows(tree);
    expect(rows.map((r) => r.node.path)).toEqual(["/open", "/open/x.md", "/closed"]);
    expect(rows[1]?.depth).toBe(1);
  });

  it("parentOf maps file -> parent, root child -> ''", () => {
    expect(parentOf("/Root/sub/c.md", "/Root")).toBe("/Root/sub");
    expect(parentOf("/Root/a.md", "/Root")).toBe("");
  });

  it("toNode defaults: collapsed + unloaded", () => {
    const n = toNode(entry("d", "/Root/d", true));
    expect(n).toMatchObject({ dir: true, expanded: false, loaded: false, children: null });
  });
});

// ---------------------------------------------------------------------------
// tree store against the web bridge (FR-file-01/02)
// ---------------------------------------------------------------------------

describe("tree store", () => {
  it("loadRoot shows every file (「纯文本编辑」: no extension filter)", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    const names = useTree.getState().nodes!.map((n) => n.name);
    expect(names).toEqual(["sub", "a.md", "b.md", "image.png", "notes.txt"]); // dirs first, natural
  });

  it("toggle loads a dir lazily and shows its files too (every level)", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    await useTree.getState().toggle("/Root/sub", true);
    const sub = findNode(useTree.getState().nodes!, "/Root/sub")!;
    expect(sub.expanded).toBe(true);
    expect(sub.loaded).toBe(true);
    expect(sub.children!.map((n) => n.name)).toEqual(["inner", "c.md", "deep.txt"]);
    await useTree.getState().toggle("/Root/sub", false);
    expect(findNode(useTree.getState().nodes!, "/Root/sub")!.expanded).toBe(false);
  });

  it("applyFsChanged refreshes only the loaded parent of changed paths (FR-file-11)", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    await useTree.getState().toggle("/Root/sub", true);
    // external tool creates a new md inside sub/
    await bridge().createFile("/Root/sub/external.md");
    await useTree.getState().applyFsChanged(["/Root/sub/external.md"]);
    const sub = findNode(useTree.getState().nodes!, "/Root/sub")!;
    expect(sub.children!.map((n) => n.name)).toContain("external.md");
    // root level unchanged (no reload wiped sub's expansion)
    expect(findNode(useTree.getState().nodes!, "/Root/sub")!.expanded).toBe(true);
  });

  it("applyFsChanged on a root-level path reloads the root", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    await bridge().createFile("/Root/rootlevel.md");
    await useTree.getState().applyFsChanged(["/Root/rootlevel.md"]);
    expect(useTree.getState().nodes!.map((n) => n.name)).toContain("rootlevel.md");
  });

  it("addEntry/dropEntry/renameEntry keep sort + show every kind of file", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    useTree.getState().addEntry(ROOT, entry("z.md", "/Root/z.md", false));
    expect(useTree.getState().nodes!.map((n) => n.name)).toEqual(["sub", "a.md", "b.md", "image.png", "notes.txt", "z.md"]);
    // a non-text extension is still listed — visibility is no longer filtered
    // (opening it is what refuses binary, at the read gate)
    useTree.getState().addEntry(ROOT, entry("logo.png", "/Root/logo.png", false));
    expect(useTree.getState().nodes!.some((n) => n.name === "logo.png")).toBe(true);

    useTree.getState().addEntry("/Root/sub", entry("n.md", "/Root/sub/n.md", false));
    await useTree.getState().toggle("/Root/sub", true);
    expect(findNode(useTree.getState().nodes!, "/Root/sub/n.md")).not.toBeNull();

    useTree.getState().renameEntry("/Root/z.md", entry("y.md", "/Root/y.md", false));
    expect(findNode(useTree.getState().nodes!, "/Root/z.md")).toBeNull();
    expect(findNode(useTree.getState().nodes!, "/Root/y.md")).not.toBeNull();

    useTree.getState().dropEntry("/Root/y.md");
    expect(findNode(useTree.getState().nodes!, "/Root/y.md")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// FR-file-12 mutations (headless through stores)
// ---------------------------------------------------------------------------

describe("file mutations", () => {
  beforeEach(async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
  });

  it("beginNew('newFile') + submitPrompt creates the file and opens it", async () => {
    useTree.getState().select(null); // default target = root
    expect(beginNew("newFile")).toBe(true);
    const p = useTree.getState().pendingPrompt!;
    expect(p.mode).toBe("newFile");
    useTree.setState({ pendingPrompt: { ...p, value: "fresh.md" } });
    await submitPrompt();
    expect(useTree.getState().pendingPrompt).toBeNull();
    const r = await bridge().exists("/Root/fresh.md");
    expect(r.exists).toBe(true);
    // the new file landed in the tree AND opened in a tab
    expect(findNode(useTree.getState().nodes!, "/Root/fresh.md")).not.toBeNull();
    expect(useTabs.getState().findByPath("/Root/fresh.md")).not.toBeNull();
  });

  it("beginNew inside a selected directory targets that dir", async () => {
    useTree.getState().select("/Root/sub");
    beginNew("newFile");
    expect(useTree.getState().pendingPrompt!.path).toBe("/Root/sub");
  });

  it("beginNew on a selected file targets its parent dir", () => {
    useTree.getState().select("/Root/sub/c.md");
    beginNew("newFolder");
    expect(useTree.getState().pendingPrompt!.path).toBe("/Root/sub");
  });

  it("empty prompt value cancels without creating", async () => {
    beginNew("newFile");
    useTree.setState({ pendingPrompt: { mode: "newFile", path: "/Root", value: "   " } });
    await submitPrompt();
    expect((await bridge().exists("/Root/")).exists).toBe(true);
    const names = (await bridge().listDir(ROOT)).map((e) => e.name);
    expect(names).not.toContain("");
  });

  it("cancelPrompt closes the input", () => {
    beginNew("newFolder");
    cancelPrompt();
    expect(useTree.getState().pendingPrompt).toBeNull();
  });

  it("beginRename prefills the name; submit renames on disk + in tree + retargets open tab", async () => {
    // open the tab first
    const tabs = useTabs.getState();
    tabs.open({ id: "t-rename", path: "/Root/a.md", name: "a.md" });
    useTree.getState().select("/Root/a.md");
    expect(beginRename()).toBe(true);
    expect(useTree.getState().pendingPrompt!.value).toBe("a.md");
    useTree.setState({ pendingPrompt: { mode: "rename", path: "/Root/a.md", value: "renamed.md" } });
    await submitPrompt();
    expect((await bridge().exists("/Root/a.md")).exists).toBe(false);
    expect((await bridge().exists("/Root/renamed.md")).exists).toBe(true);
    expect(findNode(useTree.getState().nodes!, "/Root/renamed.md")).not.toBeNull();
    const tab = useTabs.getState().byId("t-rename");
    expect(tab?.path).toBe("/Root/renamed.md");
    expect(tab?.name).toBe("renamed.md");
  });

  it("rename to the same name is a no-op", async () => {
    useTree.getState().select("/Root/a.md");
    beginRename();
    await submitPrompt();
    expect((await bridge().exists("/Root/a.md")).exists).toBe(true);
  });

  it("removeSelected deletes a file to 'trash' and removes it from tree", async () => {
    // web bridge confirm() defaults true in tests (no window.confirm -> jsdom has it; stub to be safe)
    vi.spyOn(window, "confirm").mockReturnValue(true);
    useTree.getState().select("/Root/b.md");
    const ok = await removeSelected();
    expect(ok).toBe(true);
    expect((await bridge().exists("/Root/b.md")).exists).toBe(false);
    expect(findNode(useTree.getState().nodes!, "/Root/b.md")).toBeNull();
  });

  it("removing a folder closes tabs inside it and isDirPath knows dirs", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await useTree.getState().toggle("/Root/sub", true);
    const tabs = useTabs.getState();
    tabs.open({ id: "t-c", path: "/Root/sub/c.md", name: "c.md" });
    expect(isDirPath("/Root/sub")).toBe(true);
    expect(isDirPath("/Root/a.md")).toBe(false);
    useTree.getState().select("/Root/sub");
    const ok = await removeSelected();
    expect(ok).toBe(true);
    expect((await bridge().exists("/Root/sub")).exists).toBe(false);
    expect(useTabs.getState().byId("t-c")).toBeNull();
  });

  it("confirm-cancelled delete changes nothing", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    useTree.getState().select("/Root/a.md");
    const ok = await removeSelected();
    expect(ok).toBe(false);
    expect((await bridge().exists("/Root/a.md")).exists).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FR-file-14 quick open
// ---------------------------------------------------------------------------

describe("quick open", () => {
  it("listTree (web bridge) scans recursively and ignores dot/vcs dirs", async () => {
    await bridge().createDir("/Root/.git");
    await bridge().createFile("/Root/.git/HEAD");
    const r = await bridge().listTree(ROOT, ["md", "markdown", "txt"]);
    expect(r.paths).toEqual(["a.md", "b.md", "notes.txt", "sub/c.md", "sub/deep.txt"]);
    expect(r.truncated).toBe(false);
  });

  it("load() populates the index and rescan() bumps the revision", async () => {
    await useQuick.getState().load(ROOT);
    // every file, whatever its extension — quick-open is where non-Markdown
    // text files are found (「纯文本编辑」)
    expect(useQuick.getState().items.length).toBe(6);
    expect(useQuick.getState().items[0]?.rel).toBe("a.md");
    const rev = useQuick.getState().scanRev;
    useQuick.getState().rescan();
    expect(useQuick.getState().scanRev).toBe(rev + 1);
  });

  it("fuzzy search matches name substrings and path segments", async () => {
    const items: QuickItem[] = [
      { rel: "docs/readme.md", abs: "/Root/docs/readme.md" },
      { rel: "readme-old.md", abs: "/Root/readme-old.md" },
      { rel: "src/app/main.md", abs: "/Root/src/app/main.md" },
    ];
    const r = searchItems(items, "readme");
    expect(r.length).toBeGreaterThanOrEqual(1);
    expect(r.map((x) => x.item.rel)).toContain("readme-old.md");
    // path query finds the deep file
    const deep = searchItems(items, "srcmain");
    expect(deep.length).toBe(1);
    expect(deep[0]?.item.rel).toBe("src/app/main.md");
  });

  it("empty query lists shallowest files first", () => {
    const items: QuickItem[] = [
      { rel: "a/b/c/deep.md", abs: "/Root/a/b/c/deep.md" },
      { rel: "top.md", abs: "/Root/top.md" },
    ];
    expect(searchItems(items, "", 5)[0]?.item.rel).toBe("top.md");
  });

  it("search never crashes on unicode / punctuation queries", () => {
    const items: QuickItem[] = [{ rel: "中文笔记.md", abs: "/Root/中文笔记.md" }];
    const r = searchItems(items, "文笔");
    expect(r[0]?.item.rel).toBe("中文笔记.md");
    expect(() => searchItems(items, "***", 5)).not.toThrow();
  });

  it("the index is not filtered by the configured extension list (「纯文本编辑」)", async () => {
    setQuickExtensionsProvider(() => ["md"]);
    await useQuick.getState().load(ROOT);
    expect(useQuick.getState().items.length).toBe(6); // all files, not just .md
    setQuickExtensionsProvider(() => []);
  });
});

// ---------------------------------------------------------------------------
// FR-file-11 watcher bridge plumbing (web reference impl)
// ---------------------------------------------------------------------------

describe("watch events (web bridge)", () => {
  it("onEvent receives fs:changed after bridge mutations once watching", async () => {
    const seen: string[][] = [];
    const off = bridge().onEvent((e) => {
      if (e.kind === "fs:changed") seen.push(e.paths);
    });
    await bridge().watchRoot(ROOT);
    await bridge().createFile("/Root/watched.md");
    await bridge().rename("/Root/watched.md", "/Root/watched2.md");
    await bridge().remove("/Root/watched2.md");
    off();
    expect(seen.length).toBe(3);
    expect(seen[0]).toEqual(["/Root/watched.md"]);
    expect(seen[1]).toContain("/Root/watched2.md");
  });

  it("events are silent until watchRoot (no spurious storms)", async () => {
    const seen: string[][] = [];
    const off = bridge().onEvent((e) => {
      if (e.kind === "fs:changed") seen.push(e.paths);
    });
    await bridge().createFile("/Root/quiet.md");
    off();
    expect(seen.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// command bus (FR-file-12 via menu/palette layer)
// ---------------------------------------------------------------------------

describe("tree commands on the bus", () => {
  it("enabled() gates without a workspace, unlocks with selection", () => {
    useTree.setState({ rootPath: null, selected: null });
    expect(commands.isEnabled("file.refreshTree")).toBe(false);
    expect(commands.isEnabled("file.rename")).toBe(false);
    useTree.setState({ rootPath: ROOT, selected: null });
    expect(commands.isEnabled("file.refreshTree")).toBe(true);
    expect(commands.isEnabled("file.newFolder")).toBe(true);
    expect(commands.isEnabled("file.rename")).toBe(false);
    useTree.getState().select("/Root/a.md");
    expect(commands.isEnabled("file.rename")).toBe(true);
    expect(commands.isEnabled("file.remove")).toBe(true);
    expect(commands.isEnabled("file.copyPath")).toBe(true);
  });

  it("file.refreshTree reloads the tree", async () => {
    useTree.getState().setRoot(ROOT);
    await vi.waitFor(() => expect(useTree.getState().nodes).not.toBeNull());
    await bridge().createFile("/Root/late.md");
    expect(findNode(useTree.getState().nodes!, "/Root/late.md")).toBeNull();
    await commands.run("file.refreshTree");
    await vi.waitFor(() => expect(findNode(useTree.getState().nodes!, "/Root/late.md")).not.toBeNull());
  });

  it("file.rename opens the inline prompt (same path as the context menu)", () => {
    useTree.getState().setRoot(ROOT);
    useTree.getState().select("/Root/a.md");
    void commands.run("file.rename");
    expect(useTree.getState().pendingPrompt?.mode).toBe("rename");
    expect(useTree.getState().pendingPrompt?.value).toBe("a.md");
  });

  it("file.copyPath writes through the bridge copyText", async () => {
    useTree.getState().setRoot(ROOT);
    useTree.getState().select("/Root/a.md");
    await commands.run("file.copyPath");
    expect((globalThis as Record<string, unknown>).__mditor_lastCopy).toBe("/Root/a.md");
  });

  it("file.revealInFolder calls bridge reveal with the selection", async () => {
    useTree.getState().setRoot(ROOT);
    useTree.getState().select("/Root/sub");
    await commands.run("file.revealInFolder");
    expect((globalThis as Record<string, unknown>).__mditor_lastReveal).toBe("/Root/sub");
  });
});
