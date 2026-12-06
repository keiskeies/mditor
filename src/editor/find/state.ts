/**
 * In-document find state INSIDE the CodeMirror state (M6, FR-search-01).
 *
 * Why not @codemirror/search's panel? Its `openSearchPanel` renders CM's own
 * UI (a bottom panel), which contradicts §5.3 (floating bar, top-right, 34px).
 * So the editor keeps only the *data half*: a StateField holding the current
 * query + match spans (recomputed on every doc change), plus a ViewPlugin that
 * paints the highlights. All UI + commands live in src/app/findOps.ts and go
 * through `applyFindOps` below, so there is exactly one write path.
 *
 * kernel.ts therefore drops `search({top:true})` and `searchKeymap` (the
 * built-in panel can never appear); `highlightSelectionMatches()` stays.
 */
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { matchAll, nextIndex, type FindFlags, type Span } from "../../search/matchAll.js";

export interface FindState {
  open: boolean;
  /** replace row visible (Ctrl+H) */
  withReplace: boolean;
  pattern: string;
  replace: string;
  flags: FindFlags;
  spans: Span[];
  total: number;
  truncated: boolean;
  error?: string;
  /** 0-based index into spans of the "current" match, -1 = none */
  activeIdx: number;
}

export const closedFind: FindState = {
  open: false,
  withReplace: false,
  pattern: "",
  replace: "",
  flags: { caseSensitive: false, wholeWord: false, regex: false },
  spans: [],
  total: 0,
  truncated: false,
  activeIdx: -1,
};

/** Partial update of the query side; recomputes matches. */
export const setFindQuery = StateEffect.define<
  Partial<Pick<FindState, "open" | "withReplace" | "pattern" | "replace" | "flags">>
>();
/** Jump the "current match" pointer (also used to seed it on open). */
export const setFindActive = StateEffect.define<number>();
/** Forget the query entirely (tab close). */
export const clearFind = StateEffect.define<null>();

export function isFindEffect(e: StateEffect<unknown>): boolean {
  return e.is(setFindQuery) || e.is(setFindActive) || e.is(clearFind);
}

export const findStateField = StateField.define<FindState>({
  create: () => closedFind,
  update(value, tr) {
    if (tr.docChanged && !value.open) return value; // closed: nothing to recompute
    let next = value;
    let queryChanged = false;
    const docChanged = tr.docChanged;
    for (const e of tr.effects) {
      if (e.is(setFindQuery)) {
        next = { ...next, ...e.value };
        queryChanged = true;
      } else if (e.is(setFindActive)) {
        next = { ...next, activeIdx: e.value };
      } else if (e.is(clearFind)) {
        next = { ...closedFind, flags: next.flags }; // FR-search-05: flags persist
      }
    }
    if (!next.open) {
      // a closed bar never carries matches (also clears stale highlights)
      if (next.spans.length || next.total || next.activeIdx !== -1) next = { ...next, spans: [], total: 0, activeIdx: -1 };
      return next;
    }
    if (queryChanged || docChanged) {
      const doc = tr.newDoc.toString();
      const r = matchAll(doc, next.pattern, next.flags);
      const spans = r.spans;
      let activeIdx = next.activeIdx;
      if (activeIdx >= spans.length) activeIdx = spans.length ? 0 : -1; // keep pointer valid after edits
      if (activeIdx < 0 && spans.length) {
        // seed the pointer at the first match at/after the caret, wrapping —
        // the Sublime behavior when a query is typed and nothing selected yet
        activeIdx = nextIndex(spans, tr.state.selection.main.head);
      }
      next = { ...next, spans, total: r.total, truncated: r.truncated, error: r.error, activeIdx };
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => spansToDecorations(v)),
});

const matchMark = Decoration.mark({ class: "cm-searchMatch" });
const activeMark = Decoration.mark({ class: "cm-searchMatch cm-searchMatch--active" });

function spansToDecorations(state: FindState): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  if (!state.open) return b.finish();
  for (let i = 0; i < state.spans.length; i++) {
    const s = state.spans[i]!;
    b.add(s.start, s.end, i === state.activeIdx ? activeMark : matchMark);
  }
  return b.finish();
}

/**
 * The single mutation path for the editor half of find. Callers (findOps)
 * translate a user action into a dispatch: selection for the active match,
 * scrollIntoView, and the state effects.
 */
export function dispatchFind(
  view: EditorView,
  q: Partial<Pick<FindState, "open" | "withReplace" | "pattern" | "replace" | "flags">>,
): void {
  view.dispatch({ effects: setFindQuery.of(q) });
}

export function dispatchFindActive(view: EditorView, idx: number, span?: Span): void {
  view.dispatch({
    effects: setFindActive.of(idx),
    ...(span ? { selection: { anchor: span.start, head: span.end }, scrollIntoView: true } : {}),
  });
}

export function dispatchClearFind(view: EditorView): void {
  view.dispatch({ effects: clearFind.of(null) });
}

export function readFind(view: EditorView): FindState {
  return view.state.field(findStateField, false) ?? closedFind;
}

export function findExtensions(): Extension {
  return [findStateField, findHighlightPlugin];
}

/**
 * Publishes painted match state to the React find bar (the ViewPlugin is the
 * only code guaranteed to see EVERY state transition, including plain typing
 * while the bar is open). findOps filters by provenance and tab.
 */
export interface FindPublish {
  state: FindState;
  /** at least one transaction carried a find state effect (open/query/active) */
  viaEffects: boolean;
}
type FindMirrorCb = (view: EditorView, p: FindPublish) => void;
const mirrorCbs = new Set<FindMirrorCb>();
export function onFindMirror(cb: FindMirrorCb): () => void {
  mirrorCbs.add(cb);
  return () => mirrorCbs.delete(cb);
}

/**
 * Keeps a `data-find-active` count on the content element so tests (and any
 * external verifier) can read the painted match count without CSS classes.
 */
const findHighlightPlugin = ViewPlugin.fromClass(
  class {
    constructor(private view: EditorView) {
      this.syncCount();
    }
    update(u: ViewUpdate): void {
      const before = u.startState.field(findStateField, false) ?? closedFind;
      const after = u.state.field(findStateField, false) ?? closedFind;
      if (before === after) return;
      let viaEffects = false;
      for (const tr of u.transactions) {
        if (tr.effects.some(isFindEffect)) {
          viaEffects = true;
          break;
        }
      }
      for (const cb of mirrorCbs) cb(this.view, { state: after, viaEffects });
      this.syncCount();
    }
    private syncCount(): void {
      const st = this.view.state.field(findStateField, false) ?? closedFind;
      this.view.contentDOM.setAttribute("data-find-matches", String(st.open ? st.spans.length : 0));
      this.view.contentDOM.setAttribute("data-find-active", String(st.activeIdx));
    }
  },
);
