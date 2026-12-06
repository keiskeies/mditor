/**
 * F-09 「最近」 list, shared by the welcome page and the sidebar 开始 card.
 *
 * The docs in《01》F-09 are explicit about this: 「有最近文件时，欢迎页与侧栏共享同一列表,
 * 不重复渲染」 — one list, not two. Both surfaces therefore read this store instead of
 * calling `loadRecent()` themselves, which is also what keeps them in step when a file is
 * opened from either of them (or from a tree row, a drop, the palette, or a second launch).
 *
 * `src/fs/docs.ts` stays the writer (it already owns the open/save flows and the
 * `recent.json` file); it pushes each new snapshot through `setRecentSink`, and this
 * module installs itself at import time from `App.tsx` so the store cannot lag the file.
 */
import { create } from "zustand";
import {
  loadRecent,
  setRecentSink,
  type RecentItem,
} from "../fs/docs.js";
import { hasRecentTime } from "./welcomeLayout.js";

/** One row of the 「最近」 list, ready to render. */
export interface RecentRow {
  path: string;
  /** Missing on entries written before F-09, and on the `recent.json`-less first run. */
  at: number | null;
}

interface RecentDocsStore {
  files: RecentRow[];
  folders: RecentRow[];
  /** `loadRecent()` finished at least once (drives the empty state, not a spinner). */
  loaded: boolean;
  setFiles(items: readonly RecentItem[]): void;
  setFolders(items: readonly RecentItem[]): void;
  refresh(): Promise<void>;
}

function toRows(items: readonly RecentItem[]): RecentRow[] {
  return items.map((it) =>
    typeof it === "string" ? { path: it, at: null } : { path: it.path, at: hasRecentTime(it.t) ? it.t : null },
  );
}

export const useRecentDocs = create<RecentDocsStore>()((set) => ({
  files: [],
  folders: [],
  loaded: false,
  setFiles(items) {
    set({ files: toRows(items), loaded: true });
  },
  setFolders(items) {
    set({ folders: toRows(items) });
  },
  async refresh() {
    const r = await loadRecent();
    set({ files: toRows(r.recentFiles), folders: toRows(r.recentFolders), loaded: true });
  },
}));

/** Install the push seam. Idempotent, and called once from the shell bootstrap. */
export function wireRecentStore(): void {
  setRecentSink((files, folders) => {
    useRecentDocs.setState({ files: toRows(files), folders: toRows(folders), loaded: true });
  });
  void useRecentDocs.getState().refresh();
}
