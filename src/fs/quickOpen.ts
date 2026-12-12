/**
 * FR-file-14: Quick Open (Ctrl+P). Scans the workspace once per root/refresh,
 * fuzzy-matches with the fzf-style scorer (fuzzy.ts), opens the picked file.
 */
import { create } from "zustand";
import { bridge } from "../bridge/index.js";
import { fuzzyFilter, type FuzzyMatch } from "./fuzzy.js";
import { openFile, openFailureIsReported } from "./docs.js";
import { useUi } from "../app/stores.js";
import { t } from "../i18n/index.js";
import { joinPath } from "./pathUtil.js";

export interface QuickItem {
  rel: string;
  abs: string;
}

interface QuickStore {
  items: QuickItem[];
  loading: boolean;
  truncated: boolean;
  scanRev: number;
  rescan(): void;
  load(rootPath: string): Promise<void>;
  search(query: string, limit?: number): Array<{ item: QuickItem; match: FuzzyMatch }>;
}

export const useQuick = create<QuickStore>()((set, get) => ({
  items: [],
  loading: false,
  truncated: false,
  scanRev: 0,

  rescan() {
    set((s) => ({ scanRev: s.scanRev + 1 }));
  },

  async load(rootPath) {
    set({ loading: true });
    try {
      // 「纯文本编辑」(2026-12-09): scan *every* file — the quick-open index is
      // where a non-Markdown text file is found, so the configured list is not
      // consulted as a scan filter. Empty extensions mean "all files" on every
      // host (`scan_tree`/`listTree` semantics).
      const r = await bridge().listTree(rootPath, []);
      const sep = rootPath.includes("\\") ? "\\" : "/";
      set({
        items: r.paths.map((rel) => ({ rel, abs: joinPath(rootPath, rel.replace(/\//g, sep)) })),
        truncated: r.truncated,
        loading: false,
      });
    } catch {
      set({ items: [], truncated: false, loading: false });
    }
  },

  search(query, limit = 30) {
    return searchItems(get().items, query, limit);
  },
}));

/** pure scoring over the index (exported so the UI can memoize on `items`) */
export function searchItems(
  items: QuickItem[],
  query: string,
  limit = 30,
): Array<{ item: QuickItem; match: FuzzyMatch }> {
  if (!query) {
    // recent-ish default: show the shallowest paths first
    return items
      .slice()
      .sort((a, b) => a.rel.split("/").length - b.rel.split("/").length || a.rel.localeCompare(b.rel))
      .slice(0, limit)
      .map((item) => ({ item, match: { score: 0, indices: [] } }));
  }
  // score on the file name primarily, with a bonus path match on the relpath
  const byName = fuzzyFilter(query, items, (it) => it.rel.slice(it.rel.lastIndexOf("/") + 1), limit);
  const byPath = fuzzyFilter(query, items, (it) => it.rel, limit);
  const merged = new Map<string, { item: QuickItem; match: FuzzyMatch }>();
  for (const r of byName) merged.set(r.item.abs, { item: r.item, match: { score: r.match.score + 4, indices: r.match.indices } });
  for (const r of byPath) {
    const prev = merged.get(r.item.abs);
    const score = r.match.score;
    if (!prev || score > prev.match.score)
      merged.set(r.item.abs, {
        item: r.item,
        match: { score, indices: shiftIndices(r.match.indices, r.item.rel.lastIndexOf("/") + 1) },
      });
    else merged.set(r.item.abs, { ...prev, match: { ...prev.match, score: Math.max(prev.match.score, score) } });
  }
  return [...merged.values()].sort((a, b) => b.match.score - a.match.score).slice(0, limit);
}

/** map name-relative match indices back to the relpath so highlighting lines up */
function shiftIndices(indices: number[], offset: number): number[] {
  return indices.map((i) => i + offset);
}

/** extension list is owned by settings; wired from main to avoid a cycle. An
 *  empty list means "every file" on every host, which is the default since the
 *  quick-open index is where non-Markdown text files are discovered. */
let extsProvider: () => string[] = () => [];
export function setQuickExtensionsProvider(fn: () => string[]): void {
  extsProvider = fn;
}

/**
 * The same extension list the quick-open index scans with, for other callers
 * that need a bounded workspace scan (FR-file-13 resolves a dropped file *name*
 * against the tree). One source for "which files are ours" — settings owns it.
 */
export function quickOpenExtensions(): string[] {
  return extsProvider();
}

/** open a quick-open hit and surface errors like openFile does elsewhere */
export async function openQuickItem(item: QuickItem): Promise<void> {
  const r = await openFile(item.abs, { forceReloadIfClean: true });
  // FR-file-03: a tab-cap refusal already raised its own toast, so only
  // genuinely unexpected failures are reported here
  if (!r.ok && !openFailureIsReported(r.error))
    useUi.getState().toast({ kind: "error", msg: r.error || t("error.notFound") });
}
