/**
 * Global find-in-files orchestration (M6, FR-search-04; Appendix C contract).
 *
 * Responsibilities:
 *  - run/cancel the bridge `search` command (Rust scanner or web scan),
 *  - fan the `search:batch` / `search:progress` event stream into the store,
 *  - remember filters in settings (FR-search-05 for the panel),
 *  - jump to a hit: open the file (if needed) and select the match by
 *    *character* column (Appendix C: col/matchLen are code points, the editor
 *    address space is UTF-16 — src/search/utf16.ts is the single translation).
 */
import { bridge, type SearchHit } from "../bridge/index.js";
import { useSearch, useTabs, useUi } from "./stores.js";
import { useSettings } from "./settings.js";
import { commands } from "./commands.js";
import { openFile, openFailureIsReported, useWorkspace } from "../fs/docs.js";
import { canReplaceAll } from "../search/applyReplace.js";
import { editorSessions } from "../editor/sessions.js";
import { charToUtf16, sliceChars } from "../search/utf16.js";
import { t } from "../i18n/index.js";

let seq = 0;
const nextSearchId = (): string => `s${Date.now().toString(36)}-${++seq}`;

/** in-flight id, so the async response knows whether it still owns the UI */
let runningId: string | null = null;

let eventsWired = false;
export function wireSearchEvents(): void {
  if (eventsWired) return;
  eventsWired = true;
  bridge().onEvent((e) => {
    if (e.kind === "search:batch") {
      if (!runningId || e.searchId !== runningId) return; // stale stream
      useSearch.getState().appendBatch(e.hits);
    } else if (e.kind === "search:progress") {
      if (!runningId || e.searchId !== runningId) return;
      useSearch.getState().applyProgress(e.filesScanned, e.hits, e.done, e.cancelled);
    }
  });
}

/** Persist the panel's filters (FR-search-05 half for global search). */
export function pushSearchFilters(): void {
  const s = useSearch.getState();
  void useSettings
    .getState()
    .patch({
      searchMemory: {
        query: s.query,
        include: s.include,
        exclude: s.exclude,
        caseSensitive: s.flags.caseSensitive,
        wholeWord: s.flags.wholeWord,
        regex: s.flags.regex,
      },
    });
}

export function restoreSearchMemory(): void {
  const m = useSettings.getState().settings.searchMemory;
  if (!m) return;
  useSearch.getState().setInputs({
    query: m.query,
    include: m.include,
    exclude: m.exclude,
    flags: { caseSensitive: m.caseSensitive, wholeWord: m.wholeWord, regex: m.regex },
  });
}

export async function runGlobalSearch(): Promise<void> {
  const st = useSearch.getState();
  const root = useWorkspace.getState().rootPath;
  if (!st.query) return;
  if (!root) {
    useUi.getState().toast({ kind: "info", msg: t("search.noRoot") });
    return;
  }
  // a second Enter while running: cancel the old one, start fresh
  if (runningId) void bridge().cancelSearch(runningId);
  const searchId = nextSearchId();
  runningId = searchId;
  st.beginRun(searchId);
  pushSearchFilters();
  let resp;
  try {
    resp = await bridge().search({
      root,
      query: st.query,
      caseSensitive: st.flags.caseSensitive,
      wholeWord: st.flags.wholeWord,
      regex: st.flags.regex,
      globInclude: st.include,
      globExclude: st.exclude,
      maxHits: 10_000,
      searchId,
    });
  } catch (e) {
    if (runningId === searchId) {
      runningId = null;
      useSearch.getState().finish([], 0, false, false, String((e as Error).message ?? e));
    }
    return;
  }
  if (runningId !== searchId) return; // superseded by a newer search
  runningId = null;
  useSearch.getState().finish(resp.hits, resp.filesScanned, resp.truncated, resp.cancelled, resp.error ?? null);
}

export function cancelGlobalSearch(): void {
  if (!runningId) return;
  void bridge().cancelSearch(runningId);
  // the response/progress stream reports cancelled=true; the id stays owned
  // until then so late batches are dropped, and finish() clears the run state.
}

/**
 * FR-search-04: click a result -> open the file (activate existing tab),
 * then select the match. Column translation: SearchHit.col is a code-point
 * column of the disk line; the *buffer* may be dirty (or the tab was edited
 * after the scan), so the reported line may have drifted. Order of attempts:
 *   1. exact char coordinates on the reported line,
 *   2. the match text (from the preview window) anywhere on that line,
 *   3. the match text on nearby lines (a few lines of drift),
 *   4. the match text anywhere in the document.
 * Never reloads the buffer: the user's unsaved edits always survive.
 */
export async function openSearchHit(hit: SearchHit): Promise<void> {
  const r = await openFile(hit.file);
  if (!r.ok) {
    // FR-file-03: a cap refusal already raised its own toast. (The message here
    // used to say "save failed" even though the *open* is what failed.)
    if (!openFailureIsReported(r.error))
      useUi.getState().toast({ kind: "error", msg: t("toast.openFailed", { msg: r.error ?? "" }) });
    return;
  }
  const tabId = r.doc.tabId;
  editorSessions.withView(tabId, (view) => {
    const doc = view.state.doc;
    const want = sliceChars(hit.preview, hit.matchStart, hit.matchStart + hit.matchLen);
    const sel = locateHit(doc, hit, want);
    const anchor = sel ? sel.from : doc.line(Math.min(hit.line, doc.lines)).from;
    view.dispatch(
      sel
        ? { selection: { anchor: sel.from, head: sel.to }, scrollIntoView: true }
        : { selection: { anchor }, scrollIntoView: true },
    );
    void view.focus();
  });
  // the editor is the point of a search result; the sidebar may stay open but
  // the tab must be visible
  useTabs.getState().setActive(tabId);
}

interface Range1 {
  from: number;
  to: number;
}

/** one line's text + its doc offsets */
function lineRange(doc: import("@codemirror/state").Text, n: number): { text: string; from: number } | null {
  if (n < 1 || n > doc.lines) return null;
  const ln = doc.line(n);
  return { text: doc.sliceString(ln.from, ln.to), from: ln.from };
}

function locateHit(
  doc: import("@codemirror/state").Text,
  hit: SearchHit,
  want: string,
): Range1 | null {
  const at = (lineFrom: number, utfFrom: number, utfTo: number): Range1 => ({
    from: lineFrom + utfFrom,
    to: lineFrom + utfTo,
  });
  const cur = lineRange(doc, hit.line);
  if (!cur) return null;
  // 1. exact coordinates (verified against the preview text so astral prefixes
  //    and edited lines cannot produce a wrong selection)
  if (hit.matchLen > 0 && want) {
    const f = charToUtf16(cur.text, hit.col);
    const g = charToUtf16(cur.text, hit.col + hit.matchLen);
    if (g <= cur.text.length && cur.text.slice(f, g) === want) return at(cur.from, f, g);
  }
  if (!want) return null;
  // 2. same line, re-located by text
  const same = cur.text.indexOf(want);
  if (same >= 0) return at(cur.from, same, same + want.length);
  // 3. nearby lines (the buffer shifted a little since the scan)
  for (let d = 1; d <= 8; d++) {
    for (const n of [hit.line - d, hit.line + d]) {
      const l = lineRange(doc, n);
      if (!l) continue;
      const i = l.text.indexOf(want);
      if (i >= 0) return at(l.from, i, i + want.length);
    }
  }
  // 4. anywhere in the document (first occurrence)
  for (let n = 1; n <= doc.lines; n++) {
    const l = lineRange(doc, n);
    if (!l) continue;
    const i = l.text.indexOf(want);
    if (i >= 0) return at(l.from, i, i + want.length);
  }
  return null;
}

export function registerSearchCommands(): void {
  commands.register({ id: "search.run", titleKey: "cmd.findInFiles", run: () => void runGlobalSearch(), enabled: () => !!useWorkspace.getState().rootPath });
  commands.register({ id: "search.cancel", titleKey: "search.cancel", run: cancelGlobalSearch, enabled: () => useSearch.getState().state === "run" });
  // 《03》 R-05. The command never writes: it opens the panel and asks it to arm
  // the two-step, because the confirmation must name the files, and only the
  // panel can print a list. `enabled` is the same gate the button uses. The title
  // is 「全局替换」 — 裁决 50's own name for this feature — deliberately NOT a
  // 「全部替换」 superstring: the palette lists every command regardless of enabled
  // state, and fuzzy matching accepts any subsequence, so 「全部替换」 would score on
  // both replace-alls and make the palette's Enter target a coin flip (p2 proves it).
  commands.register({ id: "search.replaceAll", titleKey: "search.replaceAll", run: armReplaceConfirm, enabled: canReplaceAll });
}

/**
 * Set while the `search.replaceAll` command asks for confirmation and no panel is
 * mounted to hear the tick. The command bus cannot open a sidebar tab and then
 * wait for the React tree to mount — so it records the intent, opens the panel,
 * and the first panel to mount adopts it. Read-once, like `launcherSeed`: a later
 * mount (tab switch back) must never re-arm a question that was already answered.
 */
let pendingReplaceArm = false;

export function armReplaceConfirm(): void {
  pendingReplaceArm = true;
  useUi.getState().openSearchPanel();
  useUi.getState().bumpReplaceArm();
}

/** Take the armed intent, clearing it. True only for the mount that was asked. */
export function takeReplaceArm(): boolean {
  const had = pendingReplaceArm;
  pendingReplaceArm = false;
  return had;
}
