/**
 * FR-nav-02 面包屑 — the pure half of the bottom breadcrumb
 * (design doc §4.2 状态栏, §7.4.2「大纲 / 面包屑 / 同步滚动三方共用，单一真相」).
 *
 * The breadcrumb answers one question: **which section of this document am I
 * in?** Its answer must therefore be the *same* answer the Outline panel paints.
 * Both consume the same flat heading list, the same `buildOutlineTree` nesting
 * and the same `outlineAncestors` chain that FR-nav-01 (B60) revealed into — so
 * the two surfaces cannot disagree, and a disagreement between them would be a
 * defect rather than a difference of opinion (§7.4.2 single truth).
 *
 * Zero DOM, zero store, zero timers: the caller supplies the outline list and
 * the active anchor id. The only live part is the click, which goes through
 * `gotoHeadingItem` — the one entry point that also opens the jump-suppression
 * window, so a breadcrumb click is never torn off by the scroll it causes
 * (B60 裁决 25 / FR-nav-02 ruling 35).
 */
import { buildOutlineTree, type Heading } from "../editor/md/outline.js";
import { outlineAncestors } from "../editor/md/outlineFollow.js";

export interface HeadingCrumb {
  /** preview anchor id, shared with the renderer and the outline panel */
  anchorId: string;
  /** plain, marker-free label — exactly what the Outline panel shows */
  label: string;
  /** ATX level, emitted on the crumb as `data-level` for styling / diagnostics */
  level: number;
  /** 1-based source line, i.e. what a click jumps to */
  line: number;
}

/**
 * The chain from the outermost section down to the active heading, in order.
 *
 * `activeAnchorId` is deliberately the Outline store's value, not a line
 * derived from the caret: one document may have exactly one answer to "current
 * heading", and a caret-based second answer would be a second follower for the
 * same document — the pattern 裁决 28 already rejected for Split-mode scrolling.
 *
 * Returns `[]` when there is nothing to say: no headings, no active heading, or
 * an id the list no longer has. The last case is *normal*, not an error: the
 * outline is republished on every edit (debounced), and a republish can drop or
 * renumber ids while the previous `activeAnchorId` is still in the store.
 * Throwing here would put a stack trace in the status bar over a keystroke.
 */
export function headingCrumb(
  items: readonly Heading[],
  activeAnchorId: string | null,
): HeadingCrumb[] {
  if (!items.length || !activeAnchorId) return [];
  // Same two calls the Outline panel makes on its own render pass.
  const chain = outlineAncestors(buildOutlineTree(items)).get(activeAnchorId);
  if (!chain) return [];
  const byId = new Map(items.map((h) => [h.anchorId, h]));
  const crumbs: HeadingCrumb[] = [];
  for (const id of [...chain, activeAnchorId]) {
    const h = byId.get(id);
    // an ancestor that is no longer in the list means the chain is stale; the
    // chain is only ever produced from this very list, so this cannot happen
    // unless the caller mixed two different lists — say so rather than render
    // a half-true breadcrumb.
    if (!h) return [];
    crumbs.push({ anchorId: h.anchorId, label: h.text, level: h.level, line: h.line });
  }
  return crumbs;
}

/**
 * How many trailing crumbs stay clickable when the row is tight. The **innermost**
 * sections are the informative ones (they are where the reader actually is), so
 * the chain is trimmed at the outer end, never at the inner one; the full chain
 * remains available as the row's `title` and the component draws the `…` marker
 * for whatever this function drops.
 */
export const BREADCRUMB_MAX_CRUMBS = 5;

/**
 * Trim a chain to its last `max` sections, prefixing an ellipsis marker when
 * something was dropped. Pure and total: `max` is clamped to at least 1 (a status
 * bar always shows the section the reader is in — an empty row is never the right
 * answer), and nothing is dropped for a chain that already fits.
 */
export function trimCrumb(crumbs: readonly HeadingCrumb[], max = BREADCRUMB_MAX_CRUMBS): HeadingCrumb[] {
  const cap = Math.max(1, max);
  if (crumbs.length <= cap) return [...crumbs];
  return crumbs.slice(crumbs.length - cap);
}

/**
 * The accessible name for the breadcrumb row: the whole chain, dropped sections
 * included, so a trimmed visual row never hides the document position from a
 * screen reader or a hover tooltip.
 */
export function crumbTitle(crumbs: readonly HeadingCrumb[]): string {
  return crumbs.map((c) => c.label).join(" › ");
}
