/**
 * Find/replace orchestration (M6, FR-search-01/02/03/05).
 *
 * The single place that combines:
 *  - the pure engine (src/search/matchAll.ts),
 *  - the CodeMirror find field (src/editor/find/state.ts),
 *  - the command registry + the React find bar (via `findUi`).
 *
 * The bar itself owns only *input text* state; everything semantic lives in
 * the CM state field, so navigating between tabs keeps per-tab match lists
 * for free (each tab is its own EditorState — FR-search-05's per-tab half).
 * The flags/query/replace side is remembered across opens app-wide (the other
 * half) and persisted to settings.
 */
import type { EditorView } from "@codemirror/view";
import { useTabs, useUi } from "./stores.js";
import { commands } from "./commands.js";
import { useSettings } from "./settings.js";
import { editorSessions } from "../editor/sessions.js";
import {
  closedFind,
  dispatchClearFind,
  onFindMirror,
  findStateField,
  setFindActive,
  setFindQuery,
  type FindState,
} from "../editor/find/state.js";
import {
  activeIndex as pickActiveIndex,
  computeReplaceAll,
  computeReplaceOne,
  nextIndex,
  prevIndex,
  type FindFlags,
} from "../search/matchAll.js";
import { t } from "../i18n/index.js";

/** What the React bar asks the shell to do; also how commands drive it. */
export interface FindUiBridge {
  /** bar opened: read the editor field (pattern/replace/flags) + maybe prefill */
  onOpen(opts: { withReplace: boolean; prefill: "selection" | "keep" }): void;
  /** bar closed by command */
  onClose(): void;
  /** re-read match state (count/active) after nav, replace, doc edits */
  refresh(): void;
  /** query/flags committed (Enter, toggle click) — mirror into UI inputs */
  syncInputs(pattern: string, replace: string, flags: FindFlags, withReplace: boolean): void;
}

let uiBridge: FindUiBridge | null = null;
export function setFindUiBridge(b: FindUiBridge | null): void {
  uiBridge = b;
}

// ---------------------------------------------------------------------------
// remembered side (FR-search-05) — query/replace/flags live HERE, match
// spans live in each tab's CM field. Restored from settings at startup.
// ---------------------------------------------------------------------------

const defaultFlags: FindFlags = { caseSensitive: false, wholeWord: false, regex: false };
let remembered: Pick<FindState, "pattern" | "replace" | "flags"> = {
  pattern: "",
  replace: "",
  flags: { ...defaultFlags },
};
let lastWithReplace = false;

export function setRememberedFind(patch: Partial<typeof remembered>): void {
  remembered = { ...remembered, ...patch };
  void useSettings.getState().patch({ findMemory: { ...remembered } });
}

export function getRememberedFind(): typeof remembered {
  return remembered;
}

export function restoreFindMemory(): void {
  const m = useSettings.getState().settings.findMemory;
  if (m && typeof m === "object") {
    remembered = {
      pattern: typeof m.pattern === "string" ? m.pattern : "",
      replace: typeof m.replace === "string" ? m.replace : "",
      flags: { ...defaultFlags, ...(m.flags ?? {}) },
    };
  }
}

function activeTabId(): string | null {
  return useTabs.getState().activeId;
}

function withView(tabId: string, fn: (v: EditorView) => void): boolean {
  return editorSessions.withView(tabId, fn);
}

export function readFindState(tabId?: string | null): FindState {
  const id = tabId ?? activeTabId();
  if (!id) return closedFind;
  const s = editorSessions.get(id);
  if (!s) return closedFind;
  // works on a detached state too (bar stays in sync across tab switches)
  return s.state.field(findStateField, false) ?? closedFind;
}

// ---------------------------------------------------------------------------
// open / close
// ---------------------------------------------------------------------------

/**
 * The find bar is a *global* widget (Sublime/VS Code): closing is a user
 * action, and while it is open its query applies to whichever document is
 * active. The per-tab half of FR-search-05 is the match list itself, which
 * lives in each tab's field and survives switches untouched.
 */
let barOpen = false;

export function openFind(opts: { replace?: boolean } = {}): void {
  const id = activeTabId();
  if (!id) {
    useUi.getState().toast({ kind: "info", msg: t("quick.noDoc") });
    return;
  }
  const sess = editorSessions.get(id);
  if (!sess) return;
  const wasOpen = (sess.state.field(findStateField, false) ?? closedFind).open;
  // FR-search-03: prefill from the selection only when (re)opening fresh or
  // with an empty box — never overwrite text the user is mid-edit on.
  const sel = sess.state.selection.main;
  const selText = sess.state.sliceDoc(sel.from, sel.to);
  const usable = selText && selText.length <= 100 && !selText.includes("\n");
  const prefill: "selection" | "keep" =
    usable && (!wasOpen || remembered.pattern === "") ? "selection" : "keep";
  lastWithReplace = !!opts.replace;
  barOpen = true;
  // NOTE: dispatch through dispatchEffects, NOT withView — withView only
  // absorbs the new state into the session *after* its callback returns, so
  // uiBridge.onOpen would otherwise read the pre-dispatch state (and the bar
  // would open with an empty box).
  editorSessions.dispatchEffects(id, [
    setFindQuery.of({
      open: true,
      withReplace: lastWithReplace,
      pattern: prefill === "selection" ? selText : remembered.pattern,
      replace: remembered.replace,
      flags: remembered.flags,
    }),
  ]);
  editorSessions.withView(id, (view) => void view.focus());
  uiBridge?.onOpen({ withReplace: lastWithReplace, prefill });
  focusActiveMatch(false); // position the pointer, keep the caret/selection the user made
}

/**
 * Active tab changed while the bar stayed open: re-apply the bar's query to
 * the new document so highlights + the count follow the tab (FR-search-05).
 * Must run BEFORE the React bar re-reads stats.
 */
export function resyncFindForActiveTab(): void {
  if (!barOpen) return;
  const id = activeTabId();
  if (!id) return;
  const st = readFindState(id);
  if (
    st.open &&
    st.pattern === remembered.pattern &&
    st.replace === remembered.replace &&
    st.withReplace === lastWithReplace &&
    st.flags.caseSensitive === remembered.flags.caseSensitive &&
    st.flags.wholeWord === remembered.flags.wholeWord &&
    st.flags.regex === remembered.flags.regex
  ) {
    return; // this tab already carries the bar's query (per-tab field kept it)
  }
  editorSessions.dispatchEffects(id, [
    setFindQuery.of({
      open: true,
      withReplace: lastWithReplace,
      pattern: remembered.pattern,
      replace: remembered.replace,
      flags: remembered.flags,
    }),
  ]);
}

export function closeFind(): void {
  // the bar is global: closing drops the highlight state from EVERY document,
  // not just the active one (a background tab must not keep painted matches)
  barOpen = false;
  for (const id of editorSessions.ids()) {
    editorSessions.dispatchEffects(id, [setFindQuery.of({ open: false, withReplace: false })]);
  }
  const id = activeTabId();
  if (id) editorSessions.withView(id, (view) => void view.focus());
  uiBridge?.onClose();
}

/** The bar pushes its current input state here (pattern/replace/flags). */
export function pushFindQuery(
  patch: Partial<Pick<FindState, "pattern" | "replace" | "flags" | "withReplace">>,
): void {
  setRememberedFind(patch);
  if ("withReplace" in patch && patch.withReplace !== undefined) lastWithReplace = patch.withReplace;
  const id = activeTabId();
  if (!id) return;
  if (!findBarOpen(id)) return; // bar closed; the next open will pick it up
  editorSessions.dispatchEffects(id, [setFindQuery.of(patch)]);
}

export function currentFindState(): FindState {
  return readFindState();
}

// ---------------------------------------------------------------------------
// navigation (Enter / Shift+Enter / F3 / Shift+F3)
// ---------------------------------------------------------------------------

export function stepFind(forward: boolean): void {
  const id = activeTabId();
  if (!id) return;
  withView(id, (view) => {
    const st = view.state.field(findStateField, false) ?? closedFind;
    if (!st.open || !st.spans.length) return;
    // Step relative to the ACTIVE POINTER, not the raw caret. The editor's
    // selection often sits elsewhere (the bar input keeps the editor sel from
    // the moment the bar opened); using the caret alone made "next" jump back
    // to a match before the visible active one (found by the m6 walk test).
    // The caret is only the fallback when no pointer exists yet.
    const cur = st.activeIdx >= 0 ? st.spans[st.activeIdx] : undefined;
    let idx: number;
    if (forward) {
      idx = cur ? (st.activeIdx + 1) % st.spans.length : nextIndex(st.spans, view.state.selection.main.head);
    } else {
      idx = cur ? (st.activeIdx - 1 + st.spans.length) % st.spans.length : prevIndex(st.spans, view.state.selection.main.head - 1);
    }
    if (idx < 0 || idx >= st.spans.length) return;
    const span = st.spans[idx]!;
    if (span.end > view.state.doc.length) return; // stale; field recomputes on next tick
    view.dispatch({
      effects: setFindActive.of(idx),
      selection: { anchor: span.start, head: span.end },
      scrollIntoView: true,
    });
  });
  // Called outside the callback so the bar can never re-read a pre-dispatch
  // state (`withView` absorbs view.state on return). The absorbed state is
  // also kept current by the state-level update listener, which is why the
  // jsdom tests passed with the call inside as well — see sessions.ts.
  uiBridge?.refresh();
}

export function findBarOpen(tabId?: string | null): boolean {
  return readFindState(tabId).open;
}

/** Seed/repair the active pointer after open or query change (no caret steal unless asked). */
export function focusActiveMatch(select: boolean): void {
  const id = activeTabId();
  if (!id) return;
  withView(id, (view) => {
    const st = view.state.field(findStateField, false) ?? closedFind;
    if (!st.open || !st.spans.length) return;
    const caret = view.state.selection.main.head;
    let idx = st.activeIdx;
    if (idx < 0 || idx >= st.spans.length || st.spans[idx]!.end > view.state.doc.length) {
      idx = pickActiveIndex(st.spans, caret);
      if (idx < 0) idx = nextIndex(st.spans, caret);
    }
    if (idx < 0) return;
    const span = st.spans[idx]!;
    if (select) {
      view.dispatch({
        effects: setFindActive.of(idx),
        selection: { anchor: span.start, head: span.end },
        scrollIntoView: true,
      });
    } else {
      view.dispatch({ effects: setFindActive.of(idx) });
    }
  });
  uiBridge?.refresh(); // outside the callback — see stepFind's note
}

// ---------------------------------------------------------------------------
// replace (FR-search-02)
// ---------------------------------------------------------------------------

export function replaceCurrent(): void {
  const id = activeTabId();
  if (!id) return;
  withView(id, (view) => {
    const st = view.state.field(findStateField, false) ?? closedFind;
    if (!st.open || st.activeIdx < 0 || !st.spans.length) return;
    const change = computeReplaceOne(view.state.doc.toString(), st.pattern, st.replace, st.flags, st.activeIdx);
    if (!change) return;
    // The replaced span disappears from the recomputed list, so every later
    // span shifts down by one index — "advance to the next match" must be
    // computed from the *position after the replacement*, not activeIdx+1
    // (that would skip one; caught by the m6 replace-one test).
    const pos = change.from + change.insert.length;
    view.dispatch({ changes: change });
    const st2 = view.state.field(findStateField, false) ?? closedFind;
    const idx = st2.spans.length ? nextIndex(st2.spans, pos) : -1;
    if (idx >= 0) {
      const span = st2.spans[idx]!;
      view.dispatch({
        effects: setFindActive.of(idx),
        selection: { anchor: span.start, head: span.end },
        scrollIntoView: true,
      });
    } else {
      view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) }, scrollIntoView: true });
    }
  });
  uiBridge?.refresh(); // outside the callback — see stepFind's note
}

export function replaceAllAction(): void {
  const id = activeTabId();
  if (!id) return;
  withView(id, (view) => {
    const st = view.state.field(findStateField, false) ?? closedFind;
    if (!st.open || !st.pattern) return;
    const text = view.state.doc.toString();
    const { changes, count, truncated, error } = computeReplaceAll(text, st.pattern, st.replace, st.flags);
    if (error) {
      useUi.getState().toast({ kind: "error", msg: t("search.invalidRegex") });
      return;
    }
    if (!changes.length) return;
    view.dispatch({ changes }); // ONE transaction = one undo step (FR-search-02)
    if (truncated) {
      useUi.getState().toast({ kind: "info", msg: t("search.truncated", { n: changes.length }) });
    } else {
      useUi.getState().toast({ kind: "success", msg: t("toast.replaced", { n: count }) });
    }
  });
  uiBridge?.refresh(); // outside the callback — see stepFind's note
}

/** Drop find data when a tab is disposed (no leaks into recycled ids). */
export function clearFindForTab(tabId: string): void {
  editorSessions.withView(tabId, (view) => dispatchClearFind(view));
}

// ---------------------------------------------------------------------------
// mirror: keep the bar fed from the editor (typing re-filters live)
// ---------------------------------------------------------------------------

let mirrorInstalled = false;

export function installFindMirror(): void {
  if (mirrorInstalled) return;
  mirrorInstalled = true;
  onFindMirror((view, pub) => {
    const tabId = editorSessions.tabIdForView(view);
    if (!tabId || tabId !== activeTabId()) return; // background tab — bar must not churn
    // The field already recomputed spans against the NEW doc (doc-changed
    // branch), which is exactly what the bar needs: it shows the *committed*
    // query, so we must never re-push remembered state here (that would echo
    // old input text back into the box).
    if (!pub.viaEffects && pub.state.open && remembered.pattern !== pub.state.pattern) {
      // the bar's committed query is not what the field holds (e.g. a tab we
      // never pushed to) — adopt the field's query into the remembered side.
      setRememberedFind({ pattern: pub.state.pattern, replace: pub.state.replace, flags: pub.state.flags });
    }
    uiBridge?.refresh();
  });
  // Tab switches must re-apply the bar's query to the new document. The
  // subscription fires synchronously inside setActive — before React effects
  // re-read the stats and before EditorArea detaches/attaches views.
  useTabs.subscribe((s, prev) => {
    if (s.activeId === prev.activeId) return;
    resyncFindForActiveTab();
  });
}

// ---------------------------------------------------------------------------
// command registration (replaces App.tsx placeholders; FR-nav-06 guard)
// ---------------------------------------------------------------------------

export function registerFindCommands(): void {
  const needDoc = () => activeTabId() !== null;
  commands.register({ id: "find.inDoc", titleKey: "cmd.findInDoc", run: () => openFind({ replace: false }), enabled: needDoc });
  commands.register({ id: "find.replace", titleKey: "cmd.replace", run: () => openFind({ replace: true }), enabled: needDoc });
  commands.register({ id: "find.inFiles", titleKey: "cmd.findInFiles", run: () => useUi.getState().openSearchPanel(), enabled: () => true });
  const needBar = () => findBarOpen();
  commands.register({
    id: "find.next",
    titleKey: "cmd.findNext",
    run: () => stepFind(true),
    enabled: needBar,
    /** view-scoped variant for the editor keymap (F3) */
  });
  commands.register({ id: "find.prev", titleKey: "cmd.findPrev", run: () => stepFind(false), enabled: needBar });
  commands.register({
    id: "find.replaceOne",
    titleKey: "cmd.replaceOne",
    run: replaceCurrent,
    enabled: () => findBarOpen() && readFindState().withReplace,
  });
  commands.register({
    id: "find.replaceAll",
    titleKey: "cmd.replaceAll",
    run: replaceAllAction,
    enabled: () => findBarOpen() && readFindState().withReplace,
  });
}
