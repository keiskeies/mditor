/**
 * Filter for the 「最近文件夹」 picker (《03》 R-08).
 *
 * Pure, so the ranking is testable without a DOM and reusable by the welcome page if it
 * ever wants an inline filter. Not `fuzzy.ts`'s `searchItems`: that one is built around a
 * relpath/abs pair under a workspace root and fakes `score: 0` for an empty query, neither
 * of which describes a folder the app merely remembers the path to.
 */
import { fuzzyMatch } from "./fuzzy.js";
import { basename } from "./pathUtil.js";

export interface RecentFolderHit {
  path: string;
  /**
   * Highlight offsets into `basename(path)` — the row's primary label. Empty for a
   * folder matched only by its directory: those characters live in the secondary
   * column, which the shared picker does not paint, and highlighting `web` because
   * `/work` matched would point at the wrong glyphs.
   */
  indices: number[];
  score: number;
}

/**
 * Rank remembered folders against `query`.
 *
 * Empty query keeps the store's order, which is newest-first: recency *is* the ranking the
 * user expects when they have typed nothing, and re-sorting it by path would bury the
 * folder they just closed.
 *
 * A typed query matches the folder *name* first and the whole path second — as two groups,
 * not one score. Scoring both fields and keeping the better number looked equivalent and is
 * not: `fuzzyMatch`'s word-boundary bonus fires on every `/`, so a diffuse path hit
 * (`/work/web` for 「work」) out-arithmetic a tight name hit for the same letters, every
 * time. Ranking by that number put the directory above the thing the row actually says, and
 * returned indices into the string the row does not show. So: name hits first, ordered by
 * their own score; path-only hits after them, ordered by theirs.
 *
 * No row cap: the store is already bounded by `RECENT_FOLDERS_MAX` in `fs/docs.ts`.
 */
export function recentFolderHits(query: string, folders: readonly string[]): RecentFolderHit[] {
  if (!query.trim()) {
    return folders.map((path) => ({ path, indices: [], score: 0 }));
  }
  const named: RecentFolderHit[] = [];
  const byDir: RecentFolderHit[] = [];
  for (const path of folders) {
    const name = fuzzyMatch(query, basename(path));
    if (name) {
      named.push({ path, indices: name.indices, score: name.score });
      continue;
    }
    // The label misses, so the only field left to answer is the directory. Keep its score
    // for the ordering within this group; drop its indices (see RecentFolderHit.indices).
    const full = fuzzyMatch(query, path);
    if (full) byDir.push({ path, indices: [], score: full.score });
  }
  // Array#sort is stable, so equal scores keep the newest-first order they came in with.
  return [...named.sort((a, b) => b.score - a.score), ...byDir.sort((a, b) => b.score - a.score)];
}
