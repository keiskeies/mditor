/**
 * FR-nav-01 (B60) — 「活动标题高亮跟随滚动」.
 *
 * Layer 1: the pure model in `src/editor/md/outlineFollow.ts` (the pick rule, the
 * jump window, the reveal patch) — total functions, no DOM.
 * Layer 2: the CodeMirror adapter in `src/editor/outlineFollow.ts` (`topLine` from
 * block geometry, the follower's debounce + gates, the scroller mount).
 * Layer 3: the outline panel (reveal + scroll-into-view) and the real app's jump
 * paths, which must open the jump window.
 *
 * The rules being pinned here are rulings 24 / 25 / 26 / 27 in
 * `docs/test-reports/M7.md` §4 — read those before changing any of the numbers.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import type { EditorView } from "@codemirror/view";

import { useOutline, type OutlineHeading } from "../src/app/stores.js";
import { buildOutlineTree, extractOutline, headingAtLine } from "../src/editor/md/outline.js";
import {
  OUTLINE_FOLLOW_DEBOUNCE_MS,
  OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
  extendSuppression,
  followSuppressed,
  initialFollowState,
  outlineAncestors,
  patchChanges,
  pickActiveHeading,
  revealFor,
  type FollowState,
} from "../src/editor/md/outlineFollow.js";
import {
  OutlineFollower,
  createEditorOutlineFollow,
  topLineAtEdge,
  topLineOf,
  type FollowBlock,
  type FollowView,
} from "../src/editor/outlineFollow.js";

/** headings at source lines 1 / 5 / 9, the shape the store publishes */
const H = (level: number, text: string, line: number, anchorId: string): OutlineHeading => ({
  level,
  text,
  line,
  anchorId,
});
const ITEMS: OutlineHeading[] = [H(1, "A", 1, "mdh-0"), H(2, "B", 5, "mdh-1"), H(1, "C", 9, "mdh-2")];

// ---------------------------------------------------------------------------
// the two numbers (ruling 27: one pair for both halves of the feature)
// ---------------------------------------------------------------------------

describe("FR-nav-01 timing constants", () => {
  it("the follower debounce is 80ms — the number the preview has used since M4", () => {
    expect(OUTLINE_FOLLOW_DEBOUNCE_MS).toBe(80);
  });

  it("the jump window must be strictly longer than the debounce, or the guarantee is vacuous", () => {
    // if the window closed before the trailing flush, the follower would answer
    // the jump's own scroll animation and the marker would tear itself off the
    // target the user just asked for
    expect(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS).toBeGreaterThan(OUTLINE_FOLLOW_DEBOUNCE_MS);
    expect(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS).toBe(350);
  });
});

// ---------------------------------------------------------------------------
// the jump window
// ---------------------------------------------------------------------------

describe("FR-nav-01 jump suppression window", () => {
  it("is open until its end instant and closes exactly at it", () => {
    const st: FollowState = { current: null, suppressedUntil: 1000 };
    expect(followSuppressed(st, 999)).toBe(true);
    expect(followSuppressed(st, 1000)).toBe(false); // `now >= until` frees the follower
  });

  it("is monotone: a second jump extends it and can never shorten an existing one", () => {
    let until = extendSuppression(100, 0, 350);
    expect(until).toBe(450);
    until = extendSuppression(200, until, 350); // overlapping jump
    expect(until).toBe(550);
    until = extendSuppression(300, until, 10); // a shorter request must not shrink it
    expect(until).toBe(550);
  });

  it("fresh state is unsuppressed", () => {
    const st = initialFollowState();
    expect(st.current).toBeNull();
    expect(st.suppressedUntil).toBe(0);
    expect(followSuppressed(st, Date.now())).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// the pick rule (ruling 24)
// ---------------------------------------------------------------------------

describe("FR-nav-01 pickActiveHeading", () => {
  it("picks the last heading at or above the top display row", () => {
    const st = initialFollowState();
    for (const [line, want] of [
      [1, "mdh-0"],
      [4, "mdh-0"],
      [5, "mdh-1"],
      [8, "mdh-1"],
      [9, "mdh-2"],
      [400, "mdh-2"],
    ] as const) {
      const pick = pickActiveHeading(ITEMS, line, st, 0);
      expect(pick.heading?.anchorId ?? null).toBe(want);
      expect(pick.suppressed).toBe(false);
    }
  });

  it("refuses to move while a jump owns the highlight", () => {
    const st: FollowState = { current: "mdh-0", suppressedUntil: 1000 };
    const pick = pickActiveHeading(ITEMS, 9, st, 999);
    expect(pick.suppressed).toBe(true);
    expect(pick.heading).toBeNull();
    expect(pick.changed).toBe(false); // a refused pick must never publish
  });

  it("reports `changed` relative to what the follower last said, not to the doc", () => {
    const same = pickActiveHeading(ITEMS, 5, { current: "mdh-1", suppressedUntil: 0 }, 0);
    expect(same.changed).toBe(false); // same heading: nothing to write
    const moved = pickActiveHeading(ITEMS, 9, { current: "mdh-1", suppressedUntil: 0 }, 0);
    expect(moved.changed).toBe(true);
  });

  it("clearing the marker is a legitimate publish (ruling 24: no stale marker)", () => {
    // a document whose first heading starts below the very top: above it there is
    // no active heading, and leaving the old one marked would be the worse lie
    const items = [H(1, "A", 8, "mdh-0")];
    const pick = pickActiveHeading(items, 1, { current: "mdh-0", suppressedUntil: 0 }, 0);
    expect(pick.heading).toBeNull();
    expect(pick.changed).toBe(true);
  });

  it("agrees with headingAtLine, the shared outline helper (§7.4.2 单一真相)", () => {
    const st = initialFollowState();
    for (let line = 1; line <= 12; line++) {
      expect(pickActiveHeading(ITEMS, line, st, 0).heading).toBe(headingAtLine(ITEMS, line));
    }
  });
});

// ---------------------------------------------------------------------------
// topLine from CodeMirror's block geometry (ruling 24: display rows, not lines)
// ---------------------------------------------------------------------------

/** fake view: 10 chars per source line, so `lineAt(pos) = floor(pos/10)+1` */
function fakeView(
  blocks: FollowBlock[],
  opts: { padding?: number; defaultLineHeight?: number; lines?: number } = {},
): { view: FollowView; lineOf: (pos: number) => number } {
  const view: FollowView = {
    // document-space padding, exactly as `EditorView.documentPadding` reports it
    documentPadding: { top: opts.padding ?? 0, bottom: 0 },
    defaultLineHeight: opts.defaultLineHeight ?? 20,
    viewportLineBlocks: blocks,
    state: {
      doc: {
        length: (opts.lines ?? 100) * 10,
        lines: opts.lines ?? 100,
        lineAt: (pos: number) => ({ number: Math.floor(pos / 10) + 1 }),
      },
    },
  };
  return { view, lineOf: (pos: number) => Math.floor(pos / 10) + 1 };
}

describe("FR-nav-01 topLine from viewportLineBlocks", () => {
  it("empty geometry (no rendered rows) answers line 1", () => {
    const { view } = fakeView([]);
    expect(topLineAtEdge(view, 0)).toBe(1);
    expect(topLineAtEdge(view, 500)).toBe(1);
  });

  it("the row straddling the top edge is the answer, not the next one", () => {
    // CodeMirror reports the partly scrolled-away row with a negative top; that
    // row is the one the user is still reading the beginning of
    const { view } = fakeView([
      { from: 0, to: 10, top: -20, height: 20 },
      { from: 10, to: 20, top: 0, height: 20 },
      { from: 20, to: 30, top: 20, height: 20 },
    ]);
    expect(topLineAtEdge(view, 0)).toBe(2); // edge at row 2's top: row 2
    expect(topLineAtEdge(view, 10)).toBe(2); // inside row 2: still row 2
    expect(topLineAtEdge(view, 21)).toBe(3); // row 3 has begun
  });

  it("a single wrapped line block keeps the marker on its own line (soft wrap)", () => {
    // one paragraph, 3 rendered rows tall: the heading above it must not change
    // while its continuation rows cross the edge — that is the whole point of
    // asking for a *display row* rather than a source line
    const { view } = fakeView([{ from: 10, to: 40, top: 0, height: 60 }]);
    for (const edge of [0, 15, 30, 45, 59]) expect(topLineAtEdge(view, edge)).toBe(2);
  });

  it("a block widget is its own row: its section stays active until the next heading crosses", () => {
    const { view } = fakeView([
      { from: 0, to: 10, top: 0, height: 20 }, // heading line
      { from: 10, to: 12, top: 20, height: 80 }, // a live-mode image / table widget
      { from: 20, to: 30, top: 100, height: 20 }, // the next heading's line
    ]);
    expect(topLineAtEdge(view, 25)).toBe(2); // inside the widget
    expect(topLineAtEdge(view, 99)).toBe(2);
    expect(topLineAtEdge(view, 100)).toBe(3);
  });

  it("an edge above the first rendered row still reports that row (smooth-scroll gap)", () => {
    // CodeMirror renders a gap line above the viewport, so the reported blocks
    // can start *below* the visible edge. The heading above the viewport is
    // still the one being read, so the first rendered row is the right answer.
    const { view } = fakeView([
      { from: 40, to: 50, top: 50, height: 20 },
      { from: 50, to: 60, top: 70, height: 20 },
    ]);
    expect(topLineAtEdge(view, 0)).toBe(5);
    expect(topLineAtEdge(view, 49)).toBe(5);
  });

  it("below the last rendered row it steps by whole default-height rows (lineMetrics precedent)", () => {
    // the only rendered row is line 1 and it is exactly one row tall (20px), so
    // beyond it the document continues at the default line height: line 2 occupies
    // 20..40, line 3 occupies 40..60, and so on
    const { view } = fakeView([{ from: 0, to: 10, top: 0, height: 20 }], { defaultLineHeight: 20 });
    expect(topLineAtEdge(view, 19)).toBe(1);
    expect(topLineAtEdge(view, 20)).toBe(2);
    expect(topLineAtEdge(view, 39)).toBe(2);
    expect(topLineAtEdge(view, 40)).toBe(3);
    expect(topLineAtEdge(view, 100)).toBe(6);
  });

  it("clamps to the document's last line (a short doc cannot produce line N+1)", () => {
    const { view } = fakeView([{ from: 0, to: 10, top: 0, height: 20 }], { lines: 4, defaultLineHeight: 20 });
    expect(topLineAtEdge(view, 10_000)).toBe(4);
  });

  it("a zero defaultLineHeight (unmeasured view) must not divide by zero", () => {
    const { view } = fakeView([{ from: 0, to: 10, top: 0, height: 0 }], { defaultLineHeight: 0 });
    expect(Number.isFinite(topLineAtEdge(view, 100))).toBe(true);
  });

  it("the edge is a *document* coordinate: scrollTop - documentPadding.top (B60-6)", () => {
    // The exe smoke caught this. `viewportLineBlocks[].top` is measured from the
    // top of the document (y = 0 = the first line, negative above it) and
    // `scrollDOM.scrollTop` counts from the top of the content box, whose first
    // `documentPadding.top` pixels are the padding above the document. The
    // screen-space `EditorView.documentTop` is the *other* half of CodeMirror's
    // conversion (`y - documentTop` turns a screen y into document space);
    // subtracting it from scrollTop instead adds ~the editor's own offset from the
    // viewport, i.e. hundreds of pixels, and the marker lands a heading too low.
    const blocks = Array.from({ length: 40 }, (_, i): FollowBlock => ({
      from: i * 10,
      to: i * 10 + 10,
      top: i * 20,
      height: 20,
    }));
    const view = fakeView(blocks, { padding: 8, defaultLineHeight: 20 }).view;
    // unscrolled: the padding strip is the only thing above the edge
    expect(topLineOf(view, { scrollTop: 0 })).toBe(1);
    expect(topLineOf(view, { scrollTop: 8 })).toBe(1); // edge 0 -> line 1
    expect(topLineOf(view, { scrollTop: 28 })).toBe(2); // edge 20 -> line 2
    // the smoke's shape: the document is scrolled so far that its *screen* top
    // would be -597, while the document-space edge sits at 692, inside the row of
    // line 35 (680..700). A screen-space subtraction would answer line 66 instead.
    expect(topLineOf(view, { scrollTop: 700 })).toBe(35);
    expect(topLineAtEdge(view, 700 - (-597))).not.toBe(35);
    // scrollTop is never negative, and the edge never moves above document y = 0
    expect(topLineOf(view, { scrollTop: -40 })).toBe(1);
  });

  it("the pick and the measurement are one chain: headingAtLine(topLine(blocks))", () => {
    // lines 1,5,9 -> blocks at 20px each; the row for line 9 crosses the edge at
    // 160, and only then does the marker move to mdh-2
    const { view } = fakeView(
      Array.from({ length: 10 }, (_, i): FollowBlock => ({
        from: i * 10,
        to: i * 10 + 10,
        top: i * 20,
        height: 20,
      })),
    );
    const st = initialFollowState();
    expect(pickActiveHeading(ITEMS, topLineAtEdge(view, 159), st, 0).heading?.anchorId).toBe("mdh-1");
    expect(pickActiveHeading(ITEMS, topLineAtEdge(view, 160), st, 0).heading?.anchorId).toBe("mdh-2");
  });
});

// ---------------------------------------------------------------------------
// the follower: debounce + both gates + publishing
// ---------------------------------------------------------------------------

describe("FR-nav-01 OutlineFollower", () => {
  beforeEach(() => {
    useOutline.getState().clear();
    useOutline.getState().setOutline(ITEMS);
  });

  it("publishes only on the trailing edge of a scroll burst, at the final position", () => {
    vi.useFakeTimers();
    let top = 9;
    const f = new OutlineFollower(() => ({ topLine: top, now: 5000 }));
    f.schedule(); // a wheel notch puts line 9 (mdh-2) at the top edge
    vi.advanceTimersByTime(60);
    expect(useOutline.getState().activeAnchorId).toBeNull(); // inside the 80ms window
    top = 1; // the flywheel carries on and the edge ends up back at line 1
    f.schedule();
    vi.advanceTimersByTime(OUTLINE_FOLLOW_DEBOUNCE_MS - 1); // t = 139
    expect(useOutline.getState().activeAnchorId).toBeNull(); // still nothing mid-burst
    vi.advanceTimersByTime(1); // t = 140 = the last schedule + 80
    // line 1 -> mdh-0: the burst's final position; an intermediate frame would
    // have said mdh-2, and publishing that is exactly the flicker this avoids
    expect(useOutline.getState().activeAnchorId).toBe("mdh-0");
    expect(f.last).toBe("mdh-0");
    vi.useRealTimers();
  });

  it("honours the jump window held in the store, not a private copy", () => {
    const now = 10_000;
    useOutline.getState().setActiveAnchor("mdh-1", { now, ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS });
    const f = new OutlineFollower(() => ({ topLine: 1, now })); // viewport says mdh-0
    f.flush();
    // the follower was constructed *before* the window existed and still sees it:
    // the store is the authority, which is what makes a jump from the palette,
    // the panel or a TOC link hold equally well
    expect(useOutline.getState().activeAnchorId).toBe("mdh-1");
  });

  it("after the window closes the follower takes the highlight back", () => {
    const now = 10_000;
    useOutline.getState().setActiveAnchor("mdh-1", { now, ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS });
    const f = new OutlineFollower(() => ({ topLine: 1, now: now + OUTLINE_FOLLOW_JUMP_SUPPRESS_MS }));
    f.flush();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-0");
  });

  it("does not republish when the answer has not changed (no store churn per wheel notch)", () => {
    useOutline.getState().setActiveAnchor("mdh-1");
    let writes = 0;
    const off = useOutline.subscribe((s, prev) => {
      if (s.activeAnchorId !== prev.activeAnchorId) writes++;
    });
    const f = new OutlineFollower(() => ({ topLine: 6, now: 1 }));
    f.flush();
    f.flush();
    f.flush();
    off();
    expect(writes).toBe(0);
  });

  it("re-derives the marker after the outline is *rebuilt* by an edit", () => {
    // an edit republishes items with the same anchor ids but new line numbers;
    // the marker must follow the *viewport*, not the previous string
    useOutline.getState().setActiveAnchor("mdh-0");
    const f = new OutlineFollower(() => ({ topLine: 9, now: 1 }));
    f.flush();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-2");
    expect(f.last).toBe("mdh-2");
  });

  it("publishes null when the viewport scrolls above the first heading", () => {
    useOutline.getState().setOutline([H(1, "A", 40, "mdh-0")]);
    useOutline.getState().setActiveAnchor("mdh-0");
    const f = new OutlineFollower(() => ({ topLine: 1, now: 1 }));
    f.flush();
    expect(useOutline.getState().activeAnchorId).toBeNull();
  });

  it("runs the `after` hook with the new anchor (the preview marker's seam)", () => {
    const seen: (string | null)[] = [];
    const f = new OutlineFollower(() => ({ topLine: 5, now: 1 }), (id) => seen.push(id));
    f.flush();
    f.flush();
    expect(seen).toEqual(["mdh-1"]);
  });

  it("cancel() discards a pending pick (tab switch must not write a dead doc's marker)", () => {
    vi.useFakeTimers();
    const f = new OutlineFollower(() => ({ topLine: 9, now: 1 }));
    f.schedule();
    f.cancel();
    vi.advanceTimersByTime(OUTLINE_FOLLOW_DEBOUNCE_MS + 50);
    expect(useOutline.getState().activeAnchorId).toBeNull();
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// the mount on a scroller: what the real editor gets
// ---------------------------------------------------------------------------

describe("FR-nav-01 createEditorOutlineFollow", () => {
  beforeEach(() => {
    useOutline.getState().clear();
    useOutline.getState().setOutline(ITEMS);
  });

  /** a fake EditorView whose scrollDOM is a real element, so DOM events work */
  function fakeScrollerView(blocks: FollowBlock[], scrollTop: number) {
    const el = document.createElement("div");
    const { view } = fakeView(blocks);
    const v = { ...view, scrollDOM: el, state: view.state } as unknown as EditorView;
    Object.defineProperty(el, "scrollTop", { value: scrollTop, writable: true, configurable: true });
    return { v, el };
  }

  it("a scroll event alone moves the marker — no caret, no doc change involved", async () => {
    // this is the case every other listener in the app misses: CM's
    // updateListener fires only on docChanged || selectionSet, while a wheel,
    // a scrollbar drag, Page Down or a minimap drag move the viewport and
    // nothing else (ruling 24's core)
    const blocks = Array.from({ length: 10 }, (_, i): FollowBlock => ({
      from: i * 10,
      to: i * 10 + 10,
      top: i * 20,
      height: 20,
    }));
    const { v, el } = fakeScrollerView(blocks, 0);
    const h = createEditorOutlineFollow(v);
    el.scrollTop = 200; // line 11-ish -> mdh-2
    el.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-2"), { timeout: 2000 });
    h.dispose();
  });

  it("teardown removes the listener, so a detached view cannot write the store", async () => {
    const blocks = [{ from: 0, to: 10, top: 0, height: 20 }];
    const { v, el } = fakeScrollerView(blocks, 0);
    const h = createEditorOutlineFollow(v);
    h.dispose();
    el.scrollTop = 200;
    el.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, OUTLINE_FOLLOW_DEBOUNCE_MS + 40));
    expect(useOutline.getState().activeAnchorId).toBeNull();
  });

  it("a jump window opened elsewhere holds the mounted follower off", async () => {
    const blocks = Array.from({ length: 10 }, (_, i): FollowBlock => ({
      from: i * 10,
      to: i * 10 + 10,
      top: i * 20,
      height: 20,
    }));
    const { v, el } = fakeScrollerView(blocks, 0);
    useOutline.getState().setActiveAnchor("mdh-0", { now: Date.now(), ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS });
    const h = createEditorOutlineFollow(v);
    el.scrollTop = 200;
    el.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, OUTLINE_FOLLOW_DEBOUNCE_MS + 60));
    expect(useOutline.getState().activeAnchorId).toBe("mdh-0"); // not torn off the target
    h.dispose();
  });
});

// ---------------------------------------------------------------------------
// reveal: a collapsed branch is opened rather than an unmounted row marked
// ---------------------------------------------------------------------------

const NESTED = "# A\n\n## B\n\n### C\n\n## D\n";

describe("FR-nav-01 reveal of collapsed ancestors (ruling 26)", () => {
  const tree = buildOutlineTree(extractOutline(NESTED));
  const anc = outlineAncestors(tree);

  it("maps each anchor to its ancestor chain, outermost first", () => {
    const ids = tree.map((n) => n.anchorId);
    expect(ids).toEqual(["mdh-0"]);
    const c = anc.get("mdh-2");
    expect(c).toEqual(["mdh-0", "mdh-1"]);
    expect(anc.get("mdh-0")).toEqual([]);
  });

  it("the patch reveals the chain and the row itself, never descendants", () => {
    const patch = revealFor("mdh-2", anc);
    expect(patch).toEqual({ "mdh-0": false, "mdh-1": false, "mdh-2": false });
    expect(Object.values(patch).every((v) => v === false)).toBe(true);
  });

  it("no active heading means no patch at all", () => {
    expect(revealFor(null, anc)).toEqual({});
  });

  it("an unknown anchor yields a patch that touches only itself (a stale id is harmless)", () => {
    expect(revealFor("mdh-9", anc)).toEqual({ "mdh-9": false });
  });

  it("change detection skips the setState when everything is already expanded", () => {
    const patch = revealFor("mdh-2", anc);
    expect(patchChanges({}, patch)).toBe(false);
    expect(patchChanges({ "mdh-1": true }, patch)).toBe(true);
    expect(patchChanges({ "mdh-1": false }, patch)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// the store is the shared authority for both gates
// ---------------------------------------------------------------------------

describe("FR-nav-01 outline store follow state", () => {
  beforeEach(() => useOutline.getState().clear());

  it("a plain setActiveAnchor does NOT open the window (only jumps do)", () => {
    useOutline.getState().setActiveAnchor("mdh-1");
    expect(useOutline.getState().getFollowSuppression()).toBe(0);
    expect(useOutline.getState().outlineFollowAllowed(Date.now())).toBe(true);
  });

  it("a jump opens the window from `now` for `ms`", () => {
    useOutline.getState().setActiveAnchor("mdh-1", { now: 1000, ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS });
    expect(useOutline.getState().getFollowSuppression()).toBe(1000 + OUTLINE_FOLLOW_JUMP_SUPPRESS_MS);
    // the boundary matches `followSuppressed` exactly: the window is open while
    // `now < until`, and the instant it closes the follower may take over again
    expect(useOutline.getState().outlineFollowAllowed(1349)).toBe(false);
    expect(useOutline.getState().outlineFollowAllowed(1350)).toBe(true);
  });

  it("two jumps never shorten the window", () => {
    const s = useOutline.getState();
    s.setActiveAnchor("mdh-0", { now: 1000, ms: 350 });
    useOutline.getState().setActiveAnchor("mdh-1", { now: 1010, ms: 10 });
    expect(useOutline.getState().getFollowSuppression()).toBe(1350);
  });

  it("clear() drops the window with the items (a new doc must not inherit it)", () => {
    useOutline.getState().setActiveAnchor("mdh-1", { now: Date.now(), ms: 5000 });
    expect(useOutline.getState().outlineFollowAllowed(Date.now())).toBe(false);
    useOutline.getState().clear();
    expect(useOutline.getState().getFollowSuppression()).toBe(0);
    expect(useOutline.getState().outlineFollowAllowed(Date.now())).toBe(true);
  });
});
