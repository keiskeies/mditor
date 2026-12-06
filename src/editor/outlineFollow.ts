/**
 * FR-nav-01 (B60) — the CodeMirror side of "the active outline item follows
 * scrolling": turn an editor view into the single number the pure model needs
 * (`topLine`), and drive the shared outline store from it.
 *
 * The interface `topLineOf` takes (`FollowView`) is deliberately a *structural*
 * subset of `EditorView` — the same trick `preview/visibleLines.ts` uses for its
 * `ViewportMeasurer`. Reason: jsdom has no layout engine, so a real CodeMirror
 * view can never produce meaningful block geometry in a test. With the geometry
 * injected, the display-row rule and the jump-suppression rule become testable
 * against plain objects, and the real view is verified in the exe smoke instead.
 */
import type { EditorView } from "@codemirror/view";
import { useOutline } from "../app/stores.js";
import {
  OUTLINE_FOLLOW_DEBOUNCE_MS,
  pickActiveHeading,
  type FollowState,
} from "./md/outlineFollow.js";

/** one line block, as CodeMirror reports it (`viewportLineBlocks`) */
export interface FollowBlock {
  from: number;
  to: number;
  /** top edge relative to the top of the *document* (negative = scrolled past) */
  top: number;
  height: number;
}

/** the subset of `EditorView` the top-line computation needs */
export interface FollowView {
  /**
   * The padding above and below the document, **in document coordinates**
   * (`EditorView.documentPadding`). The `top` half is the strip between the
   * scroller's client top edge and document y = 0 when nothing is scrolled, so
   * it is exactly what converts a `scrollTop` into an edge measured from the
   * same zero as `viewportLineBlocks[].top`.
   *
   * Deliberately *not* `EditorView.documentTop`: see `topLineOf`.
   */
  documentPadding: { top: number; bottom: number };
  defaultLineHeight: number;
  viewportLineBlocks: readonly FollowBlock[];
  state: {
    doc: {
      length: number;
      lines: number;
      lineAt(pos: number): { number: number };
    };
  };
}

/** the subset of the scroller we need; `EditorView.scrollDOM` satisfies it */
export interface FollowScroller {
  scrollTop: number;
}

/**
 * The first document line of the topmost display row that is at least partly
 * visible — the pick rule; see the header of `md/outlineFollow.ts`.
 *
 * `viewportLineBlocks` is exactly the set of rows the editor rendered for the
 * current viewport, and CodeMirror includes the row that straddles the *top*
 * edge (its `top` is negative) while excluding any row that would only begin at
 * the bottom edge. So the row to ask is the last one that has already begun at
 * or above the viewport edge: greatest `top <= edge`. Two consequences worth
 * spelling out, because both are the difference between "follows the heading I'm
 * reading" and "jumps one heading early":
 *
 *  - **Soft wrap.** A wrapped paragraph is one line block several rows tall.
 *    When its middle rows cross the edge, the block is still the answer, so the
 *    marker stays on that paragraph's own heading instead of the next heading.
 *  - **Block widgets** (live-mode images / tables) are separate blocks, so they
 *    correctly *end* a section: scrolling past a widget into the next section
 *    moves the marker even though no text line crossed the edge.
 *
 * The edge itself is derived from CodeMirror's own coordinates rather than
 * trusting `viewport.from`: CodeMirror renders one extra "gap" line above the
 * viewport for smooth scrolling, so `viewport.from`'s height is often *below*
 * the visible edge (and can even sit below an earlier block's top). Computing
 * `edge = scrollTop - documentPadding.top` and selecting by geometry is exact
 * either way.
 *
 * **Coordinate space (B60-6 — this was the bug the exe smoke caught).** Everything
 * `viewportLineBlocks` reports is *document* space: y = 0 is the top of the first
 * line, negative above it, and the numbers are what CodeMirror's `heightMap`
 * measured. `scrollDOM.scrollTop` is the scroll offset of the content box, whose
 * first `documentPadding.top` pixels are the padding above the document
 * (`.cm-content { padding: 8px 0 24vh }` — the bottom half is what lets the last
 * line scroll up to the middle of the screen). So the document y of the scroller's
 * clip edge is `scrollTop - documentPadding.top`, and CodeMirror's own idiom for
 * converting a *screen* y into that space is `y - view.documentTop`.
 *
 * That last formula is why the first version of this function was wrong:
 * `view.documentTop` is a **screen** coordinate (`contentDOM.getBoundingClientRect()
 * .top + paddingTop`, documented as "may be negative when the editor is scrolled
 * down"), so subtracting it from `scrollTop` mixed the two spaces and quietly
 * added the editor's own offset-from-the-viewport (~600 px in the smoke window)
 * once the document was scrolled — one heading too far down. `documentPadding` is
 * the document-space counterpart and the only one that belongs in this expression.
 */
export function topLineOf(view: FollowView, scroller: FollowScroller): number {
  const edge = Math.max(0, scroller.scrollTop - view.documentPadding.top);
  return topLineAtEdge(view, edge);
}

/** split out so a test can hand it an exact pixel edge without a real scroller */
export function topLineAtEdge(view: FollowView, edgePx: number): number {
  const blocks = view.viewportLineBlocks;
  if (!blocks.length) {
    // no rendered geometry at all (empty doc / detached view): line 1 is the
    // only defensible answer, and headingAtLine() returns null for it anyway
    return 1;
  }
  let chosen: FollowBlock = blocks[0]!;
  for (const b of blocks) {
    if (b.top <= edgePx + 0.5) chosen = b;
    else break;
  }
  if (edgePx < chosen.top) {
    // the edge is above the first rendered row: the heading above the viewport
    // is still the one being read, so report the first rendered row's line
    return view.state.doc.lineAt(chosen.from).number;
  }
  // Inside a *block* (a wrapped paragraph's second row, or a block widget) the
  // answer is that block's first line — never a later line of the same block.
  // Below every rendered block (the smooth-scroll gap CodeMirror leaves) step
  // forward by whole default-height rows, the same uniform assumption the
  // minimap's `lineMetrics` re-anchoring makes (ruling 23).
  let line = view.state.doc.lineAt(chosen.from).number;
  const bottom = chosen.top + chosen.height;
  if (edgePx >= bottom) {
    const unit = view.defaultLineHeight > 0 ? view.defaultLineHeight : 1;
    line += 1 + Math.floor((edgePx - bottom) / unit);
    line = Math.min(line, view.state.doc.lines);
  }
  return line;
}

/* ------------------------------- follower ------------------------------- */

export interface OutlineFollowLog {
  topLine: number;
  anchorId: string | null;
  at: number;
}

/**
 * The follower: it turns scroll activity on the *editor* scroller into a change
 * of `activeAnchorId`.
 *
 * There is exactly one of these, on the editor, and that is a deliberate design
 * decision rather than an oversight (ruling 24b). Split mode keeps the two
 * surfaces at the same reading position — SyncScroll maps preview→editor always
 * and editor→preview when 预览跟随 is on — so the editor's exact CodeMirror
 * block geometry already describes what the preview is showing. A second
 * follower measuring the *mirrored* preview scroller would answer every gesture
 * twice, and because the preview's estimate is block-anchored (coarser) and its
 * scroll events arrive one frame later, the coarse answer would land *after* the
 * exact one and win. The preview pane therefore subscribes to the store instead
 * of measuring, which is precisely the 单一真相 §7.4.2 asks for: one writer,
 * three readers (outline / breadcrumb / preview marker).
 *
 * `measure()` returns the two numbers the model needs; the debounce, the jump
 * window and publishing are shared code, so the editor and any future surface
 * cannot drift apart.
 */
export class OutlineFollower {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private st: FollowState;
  /** what *this* instance last reported (not what the store currently says) */
  private published: string | null;

  constructor(
    private readonly measure: () => { topLine: number; now: number },
    private readonly after?: (anchorId: string | null) => void,
    private readonly log?: (e: OutlineFollowLog) => void,
  ) {
    const store = useOutline.getState();
    this.published = store.activeAnchorId;
    this.st = { current: this.published, suppressedUntil: store.getFollowSuppression() };
  }

  /** a scroll event: (re)schedule the pick; only the trailing edge publishes */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, OUTLINE_FOLLOW_DEBOUNCE_MS);
  }

  /** run one pick now (tests, or a re-publish whose result must land at once) */
  flush(): void {
    const store = useOutline.getState();
    const { topLine, now } = this.measure();
    // the store, not this instance, is the authority on the jump window: it can
    // be opened by any surface anywhere in the app
    this.st.suppressedUntil = store.getFollowSuppression();
    // `published`, not `activeAnchorId`: after an edit the outline is rebuilt
    // with new anchor ids, and the pick for the same position must still land
    this.st.current = this.published;
    const pick = pickActiveHeading(store.items, topLine, this.st, now);
    if (pick.suppressed || !pick.changed) return;
    const id = pick.heading?.anchorId ?? null;
    useOutline.getState().setActiveAnchor(id);
    this.published = id;
    this.st.current = id;
    this.after?.(id);
    this.log?.({ topLine, anchorId: id, at: now });
  }

  /** discard a pending pick (view torn down / tab switched) */
  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  get last(): string | null {
    return this.published;
  }
}

/**
 * Mount the follower on one editor view. Kept a plain function (not a hook) so
 * `EditorArea` can call it from the same effect that owns the view, and so a
 * test can drive a fake view through the same path. It returns a handle rather
 * than a bare teardown because the caller also needs `tick()`: when the outline
 * is *republished* (an edit added, removed or renamed a heading) the marker has
 * to be re-derived from the viewport even though nothing scrolled.
 *
 * The scroller's `scroll` event — not CodeMirror's `updateListener` — is what
 * makes this cover *every* way the viewport moves: wheel, scrollbar drag, Page
 * Down, a split-divider drag, a minimap click or drag. All of those move the
 * viewport without touching the caret, which is exactly the case the pick rule
 * must handle (the caret is never the input).
 *
 * The `ResizeObserver` matters because a width change re-wraps the document, so
 * the block sitting at the top edge can change while `scrollTop` stays put. Same
 * reason the minimap observes the scroller.
 */
export interface OutlineFollowHandle {
  dispose(): void;
  /** force a pick now (still subject to both gates) */
  tick(): void;
}

export function createEditorOutlineFollow(
  view: EditorView,
  after?: (anchorId: string | null) => void,
): OutlineFollowHandle {
  const sc = view.scrollDOM;
  const follower = new OutlineFollower(
    () => ({ topLine: topLineOf(view, sc), now: Date.now() }),
    after,
  );
  const onScroll = (): void => follower.schedule();
  sc.addEventListener("scroll", onScroll, { passive: true });
  const ro = new ResizeObserver(() => follower.schedule());
  ro.observe(sc);
  return {
    dispose() {
      sc.removeEventListener("scroll", onScroll);
      ro.disconnect();
      follower.cancel();
    },
    tick() {
      follower.flush();
    },
  };
}
