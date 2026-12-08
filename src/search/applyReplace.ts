/**
 * 《03》 §5.5 R-05 / 裁决 50: the IO half of cross-file replace.
 *
 * `replacePlan.ts` decides *who* gets touched; this module reads, verifies,
 * writes and converges. The split exists because the confirmation the user
 * answers must be the number that gets written: the plan's counts come from the
 * panel's hit groups, and the panel's scanner is line-based while the in-doc
 * matcher (the one that will actually run) is not. So every file is re-read and
 * re-counted with `countFile` before a byte is written (裁决 50 rule 5), and a
 * file whose verified count is zero is reported as stale rather than written.
 *
 * Three rules from 裁决 50 shape the loop:
 *  - rule 6: a failed *write* stops the run and everything already written stays
 *    written. Cross-file rollback is not a thing we can promise, so an honest
 *    partial report beats a fake transaction.
 *  - rule 4: a clean open tab is converged to the new bytes, because leaving it
 *    showing text that no longer exists on disk is a lie in the editor.
 *  - rule 2/3 (enforced by the planner): dirty and conflicted files are never
 *    touched, so no run can strand unsaved edits.
 *
 * Two decisions the ruling adds on top of the proposal:
 *  - **Each file keeps its own EOL and BOM** (FR-file-15 applied to a bulk
 *    operation). `readFile` reports what it found, `writeFile` takes it back
 *    verbatim. A replace-all that flipped 40 CRLF documents to LF would produce
 *    whole-file diffs in version control and destroy the very history the user
 *    is searching through.
 *  - **A replaced file does not jump to the top of 最近文件.** `openFile` normally
 *    stamps the recents list; here `touchRecent: false`, for the same reason
 *    session restore does it: a bulk maintenance pass is not "where I was
 *    working". Letting it stamp would evict the files the user actually cares
 *    about from a list capped at `RECENT_FILES_MAX`.
 */
import { bridge } from "../bridge/index.js";
import { openFile, useWorkspace } from "../fs/docs.js";
import { useConflict } from "../fs/conflict.js";
import { describeFsError } from "../fs/fsErrors.js";
import { useSearch, useTabs } from "../app/stores.js";
import { planReplace, countFile, applyReplaceText, REPLACE_CAP, type PlanSkip, type ReplacePlan } from "./replacePlan.js";
import type { FindFlags } from "./matchAll.js";

export interface ReplaceFileResult {
  path: string;
  count: number;
}

export interface ReplaceOutcome {
  /** files actually written, in the order they were written */
  written: ReplaceFileResult[];
  /** guarded files the planner refused (dirty / conflict) */
  skipped: PlanSkip[];
  /** readable but with zero verified matches: the search result was stale */
  stale: string[];
  /** unreadable files (deleted or permission): nothing was written to them */
  unreachable: string[];
  /** the one file whose write failed, when the run stopped early (rule 6) */
  failed: { path: string; error: string } | null;
  /** planned files never reached because the run stopped */
  notReached: string[];
  /** total replacements actually performed */
  total: number;
  /** at least one file hit `REPLACE_CAP` and so is a partial replacement */
  truncated: boolean;
}

/**
 * A fresh empty outcome. A *function*, not a frozen constant: the loop pushes into
 * these arrays, so a shared literal would leak one run's writes into the next
 * report — a bulk write whose report grows is worse than one that is wrong once.
 */
function emptyOutcome(): ReplaceOutcome {
  return {
    written: [],
    skipped: [],
    stale: [],
    unreachable: [],
    failed: null,
    notReached: [],
    total: 0,
    truncated: false,
  };
}

/**
 * What the panel can promise *right now*, from the store, without touching disk.
 * The result is what the confirmation dialog prints; `executeReplaceAll` then
 * re-verifies per file. Returning the plan (not just a count) keeps the number
 * the user confirmed and the set that gets written the same object.
 */
export function planFromCurrentSearch(): ReplacePlan | null {
  const s = useSearch.getState();
  if (!useWorkspace.getState().rootPath) return null;
  if (s.state !== "done" || !s.results.length || !s.query) return null;
  const dirty = new Set(
    useTabs.getState().tabs.filter((t) => t.dirty && t.path).map((t) => t.path as string),
  );
  const conflicted = new Set(useConflict.getState().list.map((c) => c.path));
  return planReplace({
    results: s.results,
    pattern: s.query,
    replacement: s.replace,
    flags: s.flags as FindFlags,
    openDirtyPaths: dirty,
    conflictedPaths: conflicted,
  });
}

/**
 * Write the plan. Every file is re-read first, so this is the only place the
 * "confirmed N == written N" guarantee can be kept or broken.
 */
export async function executeReplaceAll(
  plan: ReplacePlan,
): Promise<ReplaceOutcome> {
  const { query, replace, flags } = useSearch.getState();
  if (plan.error || !plan.apply.length) return { ...emptyOutcome(), skipped: plan.skipped };

  const out: ReplaceOutcome = { ...emptyOutcome(), skipped: [...plan.skipped] };
  for (let i = 0; i < plan.apply.length; i++) {
    const file = plan.apply[i]!;
    let text: string;
    let eol: "lf" | "crlf";
    let bom: boolean;
    try {
      const r = await bridge().readFile(file.path);
      text = r.text;
      eol = r.eol;
      bom = r.hadBom;
    } catch {
      // Nothing was written, so this is a skip, not the rule-6 stop: aborting a
      // 40-file run because one file was deleted since the search would punish
      // the other 39 for a file that no longer exists.
      out.unreachable.push(file.path);
      continue;
    }

    const verified = countFile(text, query, replace, flags as FindFlags);
    if (verified.error) {
      // Same pattern the plan accepted for every other file; a pattern that only
      // fails now is a bug, not a user error, so report and stop rather than
      // write a partial set under a number we cannot explain.
      out.failed = { path: file.path, error: verified.error };
      out.notReached = plan.apply.slice(i + 1).map((f) => f.path);
      return out;
    }
    if (verified.count === 0) {
      out.stale.push(file.path);
      continue;
    }

    const applied = applyReplaceText(text, query, replace, flags as FindFlags);
    // The verify/write pair must agree, or the number the user confirmed means
    // nothing. The one legitimate gap is the cap: `computeReplaceAll` counts the
    // match it refuses to queue, so a truncated file reports REPLACE_CAP+1 matches
    // and writes REPLACE_CAP of them. Anything else is a drift, and drift is
    // reported rather than written.
    const expected = verified.truncated ? REPLACE_CAP : verified.count;
    if (applied.error || applied.count !== expected) {
      out.failed = {
        path: file.path,
        error: applied.error ?? `count drifted (${expected} → ${applied.count})`,
      };
      out.notReached = plan.apply.slice(i + 1).map((f) => f.path);
      return out;
    }

    try {
      // The file's own EOL/BOM go back in unchanged (FR-file-15).
      await bridge().writeFile(file.path, applied.text, eol, bom);
    } catch (e) {
      out.failed = { path: file.path, error: describeFsError(e) };
      out.notReached = plan.apply.slice(i + 1).map((f) => f.path);
      return out; // rule 6: stop, keep what is already written
    }

    out.written.push({ path: file.path, count: applied.count });
    out.total += applied.count;
    if (applied.truncated) out.truncated = true;

    // rule 4: a clean tab that still shows the old bytes must converge.
    const tab = useTabs.getState().tabs.find((t) => t.path === file.path);
    if (tab && !tab.dirty) {
      await openFile(file.path, { forceReload: true, touchRecent: false });
      // The conflict banner (if any) was about the bytes we just wrote.
      useConflict.getState().clear(tab.id);
    }
  }
  return out;
}

/** The gate for the command, the menu row and the button (FR-nav-06). */
export function canReplaceAll(): boolean {
  const s = useSearch.getState();
  return !!useWorkspace.getState().rootPath && s.state === "done" && s.results.length > 0 && !!s.query;
}
