/**
 * FR-file-01/02/11/12: workspace file-tree model.
 * Kept out of React so rename/remove/watch/quick-open logic is unit-testable
 * (design doc §8.1 integration layer). The sidebar renders this store.
 */
import { create } from "zustand";
import { bridge, type FsEntry } from "../bridge/index.js";
import { extname } from "./pathUtil.js";

export interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  expanded: boolean;
  loaded: boolean;
  children: TreeNode[] | null;
}

export function toNode(e: FsEntry): TreeNode {
  return { name: e.name, path: e.path, dir: e.dir, expanded: false, loaded: false, children: null };
}

/** FR-file-02: directories always visible; files filtered by extension list. */
export function keepEntry(e: FsEntry, exts: string[]): boolean {
  if (e.dir) return true;
  return exts.includes(extname(e.name));
}

/** Rust already sorts dir-first + natural; re-sort defensively (also used by tests). */
export function sortNodes(v: TreeNode[]): TreeNode[] {
  return [...v].sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.dir ? -1 : 1));
}

export function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.dir && n.children) {
      const hit = findNode(n.children, path);
      if (hit) return hit;
    }
  }
  return null;
}

/** immutably replace/modify the node at `path` */
export function mapNode(nodes: TreeNode[], path: string, fn: (n: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map((n) => {
    if (n.path === path) return fn(n);
    if (n.dir && n.children) return { ...n, children: mapNode(n.children, path, fn) };
    return n;
  });
}

/** immutably remove a node (by path) from the tree */
export function removeNode(nodes: TreeNode[], path: string): TreeNode[] {
  return nodes
    .filter((n) => n.path !== path)
    .map((n) => (n.dir && n.children ? { ...n, children: removeNode(n.children, path) } : n));
}

/** immutably insert an entry into an already-loaded parent dir, keeping sort order */
export function insertNode(nodes: TreeNode[], parentPath: string, entry: FsEntry): TreeNode[] {
  const walk = (list: TreeNode[]): TreeNode[] =>
    list.map((n) => {
      if (n.path === parentPath) return { ...n, loaded: true, children: sortNodes([...(n.children ?? []), toNode(entry)]) };
      if (n.dir && n.children) return { ...n, children: walk(n.children) };
      return n;
    });
  return walk(nodes);
}

/** depth-first visible rows (for keyboard nav + rendering) */
export function visibleRows(nodes: TreeNode[], depth = 0): Array<{ node: TreeNode; depth: number }> {
  const out: Array<{ node: TreeNode; depth: number }> = [];
  for (const n of nodes) {
    out.push({ node: n, depth });
    if (n.dir && n.expanded && n.children) out.push(...visibleRows(n.children, depth + 1));
  }
  return out;
}

export type Row = { node: TreeNode; depth: number };

/**
 * In the flattened `visibleRows()` list, the index of the row just after `idx`
 * that is its first visible child, or -1 when there is none. A child row follows
 * its dir immediately and exactly one level deeper, so depth alone decides — no
 * node flag to trust, and an expanded-but-empty dir (children filtered away by
 * FR-file-02) correctly has no first child to step into.
 */
export function firstChildIdx(rows: Row[], idx: number): number {
  const next = rows[idx + 1];
  const here = rows[idx];
  return here && next && next.depth === here.depth + 1 ? idx + 1 : -1;
}

/**
 * In the flattened `visibleRows()` list, the index of `idx`'s parent dir, or -1
 * for a root-level row (which has no parent inside the tree). Pre-order flattening
 * puts the nearest earlier row of a shallower depth exactly at the parent.
 */
export function parentIdx(rows: Row[], idx: number): number {
  const here = rows[idx];
  if (!here) return -1;
  for (let i = idx - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.depth < here.depth) return i;
  }
  return -1;
}

export function parentOf(path: string, rootPath: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (i <= 0) return "";
  const par = path.slice(0, i);
  return par === rootPath ? "" : par;
}

/** FR-file-12: inline name editor state for new file / new folder / rename */
export type PromptMode = "newFile" | "newFolder" | "rename";
export type PromptState = null | { mode: PromptMode; path: string; value: string };

interface TreeStore {
  rootPath: string | null;
  nodes: TreeNode[] | null;
  loading: boolean;
  error: string | null;
  truncated: boolean;
  /** FR-file-12: current selection (drives the context menu + fs commands) */
  selected: string | null;
  /** FR-file-12: inline name input for new file / new folder / rename */
  pendingPrompt: PromptState;
  /** monotonically increasing; bumping it re-fetches the root level */
  rev: number;
  setRoot(p: string | null): void;
  select(p: string | null): void;
  setPrompt(p: PromptState): void;
  /** the dir a new file/folder should land in (selected dir, or selected file's parent) */
  targetDir(): string | null;
  refresh(): void;
  loadRoot(): Promise<void>;
  toggle(dirPath: string, open: boolean): Promise<void>;
  /** FR-file-12 mutations keep the tree in sync without a full reload */
  addEntry(parentPath: string, entry: FsEntry): void;
  dropEntry(path: string): void;
  renameEntry(oldPath: string, entry: FsEntry): void;
  /** FR-file-11: coalesced watcher event -> targeted refresh */
  applyFsChanged(paths: string[]): Promise<void>;
}

export const useTree = create<TreeStore>()((set, get) => ({
  rootPath: null,
  nodes: null,
  loading: false,
  error: null,
  truncated: false,
  selected: null,
  pendingPrompt: null,
  rev: 0,

  setRoot(p) {
    set({ rootPath: p, nodes: null, error: null, truncated: false, selected: null, pendingPrompt: null });
    if (p) void get().loadRoot();
  },

  select(p) {
    set({ selected: p });
  },

  setPrompt(p) {
    set({ pendingPrompt: p });
  },

  targetDir() {
    const s = get();
    if (!s.rootPath) return null;
    if (!s.selected) return s.rootPath;
    if (s.nodes && findNode(s.nodes, s.selected)?.dir) return s.selected;
    if (s.selected === s.rootPath) return s.rootPath;
    return parentOf(s.selected, s.rootPath) || s.rootPath;
  },

  refresh() {
    set((s) => ({ rev: s.rev + 1 }));
    void get().loadRoot();
  },

  async loadRoot() {
    const root = get().rootPath;
    if (!root) return;
    set({ loading: true, error: null });
    try {
      const exts = fileExts();
      const entries = await bridge().listDir(root);
      set({ nodes: sortNodes(entries.filter((e) => keepEntry(e, exts)).map(toNode)), loading: false, truncated: false });
    } catch (e) {
      set({ nodes: [], loading: false, error: String((e as Error).message ?? e) });
    }
  },

  async toggle(dirPath, open) {
    const root = get().rootPath;
    if (!root) return;
    if (!open) {
      set((s) => ({ nodes: s.nodes ? mapNode(s.nodes, dirPath, (n) => ({ ...n, expanded: false })) : s.nodes }));
      return;
    }
    const node = get().nodes ? findNode(get().nodes!, dirPath) : null;
    if (node?.loaded) {
      set((s) => ({ nodes: s.nodes ? mapNode(s.nodes, dirPath, (n) => ({ ...n, expanded: true })) : s.nodes }));
      return;
    }
    try {
      const entries = await bridge().listDir(dirPath);
      const exts = fileExts();
      const kids = sortNodes(entries.filter((e) => keepEntry(e, exts)).map(toNode));
      set((s) => ({
        nodes: s.nodes ? mapNode(s.nodes, dirPath, (n) => ({ ...n, expanded: true, loaded: true, children: kids })) : s.nodes,
      }));
    } catch {
      set((s) => ({
        nodes: s.nodes ? mapNode(s.nodes, dirPath, (n) => ({ ...n, expanded: true, loaded: true, children: [] })) : s.nodes,
      }));
    }
  },

  addEntry(parentPath, entry) {
    const exts = fileExts();
    if (!keepEntry(entry, exts)) return;
    set((s) => {
      if (!s.nodes) return s;
      if (!parentPath || parentPath === s.rootPath) {
        return { nodes: sortNodes([...s.nodes, toNode(entry)]) };
      }
      return { nodes: insertNode(s.nodes, parentPath, entry) };
    });
  },

  dropEntry(path) {
    set((s) => (s.nodes ? { nodes: removeNode(s.nodes, path) } : s));
  },

  renameEntry(oldPath, entry) {
    set((s) => {
      if (!s.nodes) return s;
      const parent = parentOf(oldPath, s.rootPath ?? "");
      const without = removeNode(s.nodes, oldPath);
      if (!parent || parent === s.rootPath) return { nodes: sortNodes([...without, toNode(entry)]) };
      return { nodes: insertNode(without, parent, entry) };
    });
  },

  async applyFsChanged(paths) {
    const s = get();
    if (!s.rootPath) return;
    // Unknown external change: re-load the deepest loaded ancestor for each path.
    const targets = new Set<string>();
    let touchedRoot = false;
    for (const p of paths) {
      const par = parentOf(p, s.rootPath);
      if (!par) {
        touchedRoot = true;
        continue;
      }
      const node = s.nodes ? findNode(s.nodes, par) : null;
      if (node?.loaded) targets.add(par);
    }
    if (touchedRoot || targets.size === 0) {
      await get().loadRoot();
      return;
    }
    const exts = fileExts();
    for (const dir of targets) {
      try {
        const entries = await bridge().listDir(dir);
        const kids = sortNodes(entries.filter((e) => keepEntry(e, exts)).map(toNode));
        set((st) => ({ nodes: st.nodes ? mapNode(st.nodes, dir, (n) => ({ ...n, loaded: true, expanded: true, children: kids })) : st.nodes }));
      } catch {
        /* dir vanished: leave as-is; a later refresh will fix it */
      }
    }
  },
}));

/** extension filter comes from settings; injected to keep this module store-only */
let extsProvider: () => string[] = () => ["md", "markdown", "mdown", "mdx", "txt"];
export function setTreeExtensionsProvider(fn: () => string[]): void {
  extsProvider = fn;
}
function fileExts(): string[] {
  return extsProvider();
}
