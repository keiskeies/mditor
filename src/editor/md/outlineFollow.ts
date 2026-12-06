/**
 * FR-nav-01 (B60) — the *pure* half of "the active outline item follows
 * scrolling", plus the numbers both halves of the app share.
 *
 * Two things are decided here, with no DOM / no CodeMirror / no timer:
 *
 *  1. **Which heading is active.** The input is one number: `topLine`, the
 *     **first document line of the topmost display row that is at least partly
 *     visible** — never the caret line, and never "whatever line happens to sit
 *     under the viewport's top edge". Sublime Text's `CodeWindow::GetTopLine`
 *     is the model, and its display-row notion is what makes soft wrap and
 *     block widgets behave: a wrapped heading whose continuation row is the one
 *     crossing the top edge still counts as that heading, so the marker does
 *     not jump to the next heading the instant the heading's own line has
 *     scrolled a single pixel past the edge.
 *     `src/editor/outlineFollow.ts` supplies `topLine` from CodeMirror's real
 *     block geometry; the preview supplies it from its rendered blocks. The
 *     choice is then `headingAtLine(items, topLine)`.
 *
 *  2. **When the answer must not move.** A deliberate jump (Go-to-Heading, the
 *     palette, an outline click, an in-text TOC link) marks its target
 *     immediately. The scroll animation that jump causes then fires scroll
 *     events; if those are allowed to re-pick, the highlight flickers off the
 *     target ~80 ms after the jump (and, near the end of a document, settles on
 *     a different heading entirely, because the target cannot reach the top
 *     edge). So every jump opens a suppression window longer than the debounce.
 *     The window lives in the outline store — every writer of
 *     `activeAnchorId` can open it, both followers must honour it.
 *
 * A third rule belongs here because it is a *model* rule, not a rendering one:
 * when sync-scroll drives the highlight into a collapsed branch, the panel
 * reveals the branch (ancestors + the row itself) instead of highlighting a row
 * that is not mounted. Users collapse the *contents* of a section; they never
 * collapse the ancestor chain of the section they are currently reading.
 */
import { headingAtLine, type Heading, type OutlineNode } from "./outline.js";

/**
 * Trailing debounce for a scroll follower, in ms. Both halves of FR-nav-01 use
 * this single number so the sidebar answers at the same speed whether the
 * scroll happened in the editor or in the preview. It replaces the literal
 * `80` the preview had since M4 — one source of truth (§5.1 contract row).
 */
export const OUTLINE_FOLLOW_DEBOUNCE_MS = 80;

/**
 * How long a jump suppresses scroll-following. Must be strictly greater than
 * the debounce, otherwise the follower's own flush lands inside the window and
 * the guarantee (no post-jump flicker) is vacuous — a test locks that.
 */
export const OUTLINE_FOLLOW_JUMP_SUPPRESS_MS = 350;

export interface FollowState {
  /** the anchor id the follower last reported (`null` = nothing active yet) */
  current: string | null;
  /** epoch ms until which scroll-driven re-picking is suppressed */
  suppressedUntil: number;
}

export interface FollowPick {
  /** the heading that should be active, or `null` (suppressed / no heading yet) */
  heading: Heading | null;
  /** whether the pick was refused because a jump owns the highlight right now */
  suppressed: boolean;
  /**
   * Whether the follower must publish — `anchorId` (possibly `null`) differs
   * from what it last reported. `null` is a *legitimate* value: scrolling back
   * above the document's first heading has no active heading, and leaving a
   * stale marker on a heading the user has scrolled away from is the worse lie.
   */
  changed: boolean;
}

/** fresh per-view state; `current` is seeded from the store by the caller */
export function initialFollowState(suppressedUntil = 0): FollowState {
  return { current: null, suppressedUntil };
}

/** open (or extend) a suppression window; monotone so two jumps can't shorten it */
export function extendSuppression(now: number, until: number, ms: number): number {
  return Math.max(until, now + ms);
}

/** is a jump still holding the highlight at `now`? */
export function followSuppressed(st: FollowState, now: number): boolean {
  return now < st.suppressedUntil;
}

/**
 * Decide what a scroll means. `topLine` is the first document line of the
 * topmost display row that is at least partly visible (1-based) — see the header
 * for why that is the only input the model takes.
 */
export function pickActiveHeading(items: readonly Heading[], topLine: number, st: FollowState, now: number): FollowPick {
  if (followSuppressed(st, now)) return { heading: null, suppressed: true, changed: false };
  const h = headingAtLine(items, topLine);
  const id = h?.anchorId ?? null;
  return { heading: h, suppressed: false, changed: id !== st.current };
}

/** anchorId -> its ancestor anchorIds (outermost first), for reveal + breadcrumbs */
export function outlineAncestors(tree: readonly OutlineNode[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const walk = (node: OutlineNode, chain: string[]): void => {
    out.set(node.anchorId, chain);
    const deeper = [...chain, node.anchorId];
    for (const child of node.children) walk(child, deeper);
  };
  for (const root of tree) walk(root, []);
  return out;
}

/**
 * A collapse-state patch: `anchorId -> false` (expanded). `false` rather than
 * `true` because the patch is only ever about *revealing*; see `revealFor`.
 */
export type RevealPatch = Record<string, false>;

/**
 * Patch that reveals the branch containing `activeId`: its ancestors and the row
 * itself. Never touches descendants, so a user who collapsed the *contents* of
 * the section being read keeps them collapsed.
 */
export function revealFor(activeId: string | null, ancestors: ReadonlyMap<string, string[]>): RevealPatch {
  const patch: RevealPatch = {};
  if (!activeId) return patch;
  for (const id of ancestors.get(activeId) ?? []) patch[id] = false;
  patch[activeId] = false;
  return patch;
}

/** true when `patch` would actually change `collapsed` (cheap change detection) */
export function patchChanges(collapsed: Readonly<Record<string, boolean>>, patch: Readonly<RevealPatch>): boolean {
  for (const id of Object.keys(patch)) if (!!collapsed[id] !== patch[id]) return true;
  return false;
}
