/**
 * Doc/file orchestration: open/save/close flows shared by UI & commands.
 * Kept framework-free (only stores + bridge) so it is unit-testable (design doc §8.1 integration layer).
 */
import { bridge } from "../bridge/index.js";
import { getNavGate, mayDrainOpens } from "../bridge/navGate.js";
import { useTabs, useUi, type TabMeta, type ClosedTab, nextTabId } from "../app/stores.js";
import { basename } from "./pathUtil.js";
import { t } from "../i18n/index.js";
import { commands } from "../app/commands.js";
import { editorSessions } from "../editor/sessions.js";
import { liveOptionsFor } from "../editor/liveConfig.js";
import { useSettings } from "../app/settings.js";
import { useMode } from "../app/stores.js";
import { useConflict } from "./conflict.js";
import { sessionSnapshot, writeSession } from "./session.js";
import { clearDraft, flushDrafts } from "./drafts.js";
import { askDirty } from "./dirtyGuard.js";
import { describeFsError } from "./fsErrors.js";

/**
 * F-09 (体验优化设计文档 §3.3): a recents row shows *when* it was opened (artboard 1
 * draws a 时间 column), so an entry is a path plus the moment it was touched.
 *
 * Older `recent.json` files hold a bare string per entry; those still open, they simply
 * have no time (`welcomeLayout.hasRecentTime`). A path may also be handed back as an
 * entry by the seed in `seedRecentFromSession`.
 */
export interface RecentEntry {
  path: string;
  /** `Date.now()` of the last open; absent only on entries written before F-09. */
  t?: number;
}

/** Either spelling is accepted on read; writes always produce `RecentEntry`. */
export type RecentItem = string | RecentEntry;

export interface RecentStore {
  recentFiles: RecentItem[];
  recentFolders: RecentItem[];
}

const RECENT_FILES_MAX = 15;
const RECENT_FOLDERS_MAX = 10;

/** Paths in the persisted order — the shape every existing consumer reads. */
export function recentPaths(items: readonly RecentItem[]): string[] {
  return items.map((it) => (typeof it === "string" ? it : it.path));
}

/**
 * The single place a new *external* open gets its timestamp (F-09, artboard 1's 时间
 * column). Files restored from `session.json` are not external: `restoreSession`
 * pre-seeds them through `seedRecentFromSession` and opens them with
 * `touchRecent: false`, because six tabs opened one after another at boot would
 * otherwise all read 「刚刚」 and the order the user actually worked in would be gone.
 */
export function openRecentFiles(now: number, items: readonly RecentItem[], path: string): RecentEntry[] {
  return [{ path, t: now }, ...withoutPath(items, path)].map(toEntry);
}

/** Same rule for folders: newest first, one entry per path, capped. */
export function openRecentFolders(now: number, items: readonly RecentItem[], path: string): RecentEntry[] {
  return openRecentFiles(now, items, path);
}

function withoutPath(items: readonly RecentItem[], path: string): RecentItem[] {
  return items.filter((it) => pathOf(it) !== path);
}

function toEntry(item: RecentItem): RecentEntry {
  return typeof item === "string" ? { path: item } : item;
}

function pathOf(item: RecentItem): string {
  return typeof item === "string" ? item : item.path;
}

/**
 * `src/app/recents.ts` installs itself at import time so the persisted list and the
 * store every panel subscribes to cannot drift; an optional seam keeps `docs.ts` free of
 * a React/zustand import (this module is the framework-free integration layer).
 */
let recentSink: ((files: readonly RecentItem[], folders: readonly RecentItem[]) => void) | null = null;

export function setRecentSink(fn: typeof recentSink): void {
  recentSink = fn;
}

function publishRecent(r: RecentStore): void {
  recentSink?.(r.recentFiles, r.recentFolders);
}

let recentCache: RecentStore | null = null;

export async function loadRecent(): Promise<RecentStore> {
  if (recentCache) return recentCache;
  try {
    const raw = await bridge().readAppData("recent.json");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<RecentStore>;
      recentCache = {
        recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles.slice(0, RECENT_FILES_MAX) : [],
        recentFolders: Array.isArray(parsed.recentFolders) ? parsed.recentFolders.slice(0, RECENT_FOLDERS_MAX) : [],
      };
      return recentCache;
    }
  } catch {
    /* fall through */
  }
  recentCache = { recentFiles: [], recentFolders: [] };
  return recentCache;
}

async function saveRecent(): Promise<void> {
  const r = await loadRecent();
  publishRecent(r);
  await bridge().writeAppData("recent.json", JSON.stringify(r, null, 2)).catch(() => undefined);
}

export async function pushRecentFile(path: string): Promise<void> {
  const r = await loadRecent();
  r.recentFiles = openRecentFiles(Date.now(), r.recentFiles, path).slice(0, RECENT_FILES_MAX);
  await saveRecent();
}

export async function pushRecentFolder(path: string): Promise<void> {
  const r = await loadRecent();
  r.recentFolders = openRecentFolders(Date.now(), r.recentFolders, path).slice(0, RECENT_FOLDERS_MAX);
  await saveRecent();
}

/**
 * First run after F-09: `recent.json` does not exist yet, but `session.json` already
 * knows which files the user works on. Importing them (newest tab first, one minute
 * apart) gives the empty welcome page something honest to show instead of the empty
 * state, and the stagger keeps `relativeTime` monotonic until a real open rewrites it.
 *
 * Only a genuinely absent file is seeded: a corrupt `recent.json` makes `loadRecent`
 * hand back an empty store, and overwriting the user's list with a session guess is
 * worse than an empty 最近 column.
 */
export async function seedRecentFromSession(files: readonly string[]): Promise<void> {
  if (!files.length) return;
  if (await recentFileExists()) return;
  const store = await loadRecent();
  if (store.recentFiles.length) return;
  const now = Date.now();
  store.recentFiles = files
    .slice(0, RECENT_FILES_MAX)
    .map((path, i) => ({ path, t: now - i * MINUTE }));
  await saveRecent();
}

async function recentFileExists(): Promise<boolean> {
  try {
    return (await bridge().readAppData("recent.json")) != null;
  } catch {
    return false;
  }
}

const MINUTE = 60_000;

/** doc contents the editor layer will consume; decoupled from CodeMirror. */
export interface LoadedDoc {
  tabId: string;
  path: string | null;
  text: string;
  eol: "lf" | "crlf";
  bom: boolean;
  mtimeMs: number;
  encodingWarning?: string;
}

export type OpenResult = { ok: true; doc: LoadedDoc; alreadyActive: boolean } | { ok: false; error: string };

/**
 * FR-file-03: open path into a tab. If already open, activate it (and optionally reload from disk).
 * FR-file-15: utf8 with lossy warning; eol detection.
 *
 * `touchRecent: false` keeps the entry where it is: session restore opens a whole window
 * of files at once and must not stamp them all as freshly opened (F-09's 时间 column).
 */
export async function openFile(
  path: string,
  opts: { forceReloadIfClean?: boolean; forceReload?: boolean; touchRecent?: boolean } = {},
): Promise<OpenResult> {
  const touch = (p: string) => (opts.touchRecent === false ? Promise.resolve() : pushRecentFile(p));
  const tabs = useTabs.getState();
  const existing = tabs.findByPath(path);
  if (existing && !opts.forceReloadIfClean && !opts.forceReload) {
    tabs.setActive(existing.id);
    await touch(path);
    return {
      ok: true,
      doc: { tabId: existing.id, path, text: "", eol: existing.eol, bom: existing.bom, mtimeMs: 0 },
      alreadyActive: true,
    };
  }
  try {
    const r = await bridge().readFile(path);
    let tabId: string;
    if (existing && (opts.forceReloadIfClean || opts.forceReload)) {
      tabId = existing.id;
      // B73: reopening an already-open tab through the tree must also activate it —
      // `tabs.open` is the only call site that sets activeId for a known path, and
      // this branch used to bypass it, so clicking a file in the tree after switching
      // tabs left the old tab active. (jsdom repro: r2-tree-reactivate)
      tabs.setActive(existing.id);
    } else {
      // FR-file-03: never exceed the tab cap silently (see makeRoomForTab)
      if (!makeRoomForTab()) return { ok: false, error: TAB_CAP_ERROR };
      tabId = nextTabId();
      tabs.open({ id: tabId, path, name: basename(path), eol: r.eol, bom: r.hadBom });
    }
    await touch(path);
    // 《03》 R-06: reopening a file retires its closed-tab entry, so the stack
    // never offers to reopen something that is already on the tab strip.
    for (const c of [...useTabs.getState().closed]) if (c.path === path) useTabs.getState().dropClosed(c.id);
    const doc: LoadedDoc = {
      tabId,
      path,
      text: r.text,
      eol: r.eol,
      bom: r.hadBom,
      mtimeMs: r.mtimeMs,
    };
    if (r.encodingWarning) doc.encodingWarning = r.encodingWarning;
    // seed the CM state right away so the editor mounts with content and the
    // dirty flag is derived from savedDoc — no second disk read
    const s = useSettings.getState().settings;
    editorSessions.ensure(tabId, r.text, {
      isMarkdown: useMode.getState().supportsModes(useTabs.getState().byId(tabId)),
      mode: useMode.getState().modeFor(path),
      live: liveOptionsFor(path),
      wordWrap: s.wordWrap,
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      fontFamily: s.fontFamily,
      lineNumbers: s.showLineNumbers,
    });
    // FR-file-09: a re-open of a clean tab re-reads the disk version; a dirty
    // tab keeps the user's buffer unless the user explicitly chose to reload
    // (conflict banner -> "reload").
    if (existing && (opts.forceReload || (opts.forceReloadIfClean && !existing.dirty && !editorSessions.isDirty(tabId)))) {
      // B37: re-reading the disk is a document swap — drop the undo history of
      // the discarded buffer instead of letting undo resurrect it.
      editorSessions.replaceDoc(tabId, r.text, { clearHistory: true });
    }
    tabs.setSavedMtime(tabId, r.mtimeMs);
    return { ok: true, doc, alreadyActive: false };
  } catch (e) {
    return { ok: false, error: describeFsError(e) };
  }
}

export async function openFileDialog(): Promise<OpenResult | null> {
  const path = await bridge().openMarkdownFile();
  if (!path) return null;
  return openFile(path, { forceReloadIfClean: true });
}

/** FR-file-01 open folder; returns path or null. Emits via workspace store (M3); for M1 we record recent + ui toast. */
export async function openFolderDialog(): Promise<string | null> {
  const path = await bridge().openFolder();
  if (!path) return null;
  await openFolderWorkspace(path);
  return path;
}

/**
 * Open a folder the app already knows about as the workspace — no dialog.
 *
 * Three surfaces need exactly this (a dropped folder, a 「最近文件夹」 row, and the
 * quick panel 《03》 R-08 adds), and they had been each writing their own three-call
 * sequence. The order is not free either: `addRoot` before `setRoot`, because the
 * desktop host's root whitelist is what makes the tree read legal, and setting the
 * root first would let the tree's first read race the grant. A failed grant is
 * swallowed like it has always been: the host only refuses paths outside its scope,
 * and the web shell has no scope to grant — the workspace still opens there.
 */
export async function openFolderWorkspace(path: string): Promise<void> {
  await bridge().addRoot(path).catch(() => undefined);
  await pushRecentFolder(path);
  useWorkspace.getState().setRoot(path);
  useUi.getState().toast({ kind: "success", msg: t("toast.dropFolder", { name: basename(path) }) });
}

/** save the given tab; if untitled, go through save-as. */
export async function saveTab(tabId: string, opts: { forceAs?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  const tab = useTabs.getState().byId(tabId);
  if (!tab) return { ok: false, error: "tab gone" };
  // 《03》 R-01: a successful save-as is exactly the 「清理」 moment — the draft's
  // bytes are on disk now, so the snapshot in `drafts.json` is stale data that
  // must not resurrect after a crash. Captured before `setPath` below rewrites
  // the flag; a *file* tab never has a draft entry (`draftPlan` filters on
  // `path === null`), so only untitled saves pay the (queue-serialized) rewrite.
  const wasUntitled = tab.path === null;
  let path = tab.path;
  if (!path || opts.forceAs) {
    const p = await bridge().saveAs();
    if (!p) return { ok: false, error: "cancelled" };
    path = p;
  }
  const hasSession = editorSessions.has(tabId);
  let text: string;
  if (hasSession) {
    text = editorSessions.getText(tabId);
  } else if (tab.path && !tab.dirty) {
    // file tab whose editor state was never created (e.g. restored but closed editor)
    text = (await bridge().readFile(tab.path)).text;
  } else {
    return { ok: false, error: "no editor content" };
  }
  try {
    const wr = await bridge().writeFile(path, text, tab.eol, tab.bom);
    useTabs.getState().setPath(tabId, path, { eol: tab.eol, bom: tab.bom });
    useTabs.getState().setSavedMtime(tabId, wr.mtimeMs);
    editorSessions.markSaved(tabId);
    useConflict.getState().clear(tabId); // FR-file-09: keeping mine = banner done
    if (wasUntitled) await clearDraft(tabId); // 《03》 R-01: saved ⇒ no draft to recover
    await pushRecentFile(path);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: describeFsError(e) };
  }
}

// ---------------------------------------------------------------------------

/**
 * 《03》 R-06: how many closed tabs stay reopenable.
 *
 * 20 sits deliberately between the two caps this file already obeys: 15 recent
 * files (`RECENT_FILES_MAX` — what the user worked on lately) and the default
 * 25-tab window (`DEFAULT_MAX_TABS`, FR-file-03). Below the tab cap is the
 * mechanical reason: pressing Ctrl+Shift+T until the stack empties must never
 * itself hit 「标签已满」, which would turn a recovery command into a refusal.
 * Above the recents list is the human reason: nobody mis-closes more files than
 * they recently opened, and an unbounded stack keeps buffers the user has
 * already forgotten about alive in memory.
 */
export const REOPEN_STACK_MAX = 20;

/**
 * Remember a buffer that is really going away, so `tab.reopen` can put it back.
 *
 * Must run *before* `editorSessions.dispose` — after it, the text is gone.
 * Untitled tabs are the whole point (their only copy was in memory), so their
 * text and caret are captured verbatim; a file tab needs only its path because
 * its bytes are on disk. `text: null` therefore means "a file tab".
 *
 * Deliberately NOT called for a file that vanished or was deleted
 * (`externalChanges.handleDeleted`, `fileOps.removeEntry` close through the
 * store directly): reopening a path that no longer exists is a guaranteed
 * error dialog, not a recovery.
 */
function rememberClosed(tabId: string): void {
  const tab = useTabs.getState().byId(tabId);
  if (!tab) return;
  const hasSession = editorSessions.has(tabId);
  const text = tab.path === null ? (hasSession ? editorSessions.getText(tabId) : null) : null;
  // An untitled tab with no session can only be the pristine seed — nothing to
  // recover, and restoring it would resurrect an empty tab the user already closed.
  if (tab.path === null && (!hasSession || (text === "" && !tab.dirty))) return;
  // A background tab has a state but no view, and its selection is just as worth
  // restoring — read the field directly rather than through `withView`, which
  // would only ever capture the focused tab's caret.
  const sel = editorSessions.selection(tabId);
  const entry: ClosedTab = {
    id: tab.id,
    path: tab.path,
    name: tab.name,
    eol: tab.eol,
    bom: tab.bom,
    text,
    sel,
    dirty: tab.dirty,
    mode: useMode.getState().modeFor(tab.path ?? tab.id),
  };
  const st = useTabs.getState();
  // A path that is already open elsewhere must not sit in the stack either —
  // `openFile` evicts by path when a closed file is opened again (see there).
  st.pushClosed(entry, REOPEN_STACK_MAX);
}

/**
 * 《03》 R-06 恢复关闭的标签: put the most recently closed tab back (LIFO, so
 * repeated presses walk backwards through the closes in the opposite order).
 *
 * The tab id is reused for an untitled buffer, which is what lets the restored
 * tab keep its per-doc 视图模式 (`useMode.perDoc` is keyed by id when there is no
 * path). A file tab goes through the ordinary open path instead — that re-runs
 * the FR-file-03 cap, the FR-file-09 mtime baseline and the recent-file stamp,
 * and a reopen must not be a side door around any of them.
 */
export async function reopenClosedTab(): Promise<void> {
  const st = useTabs.getState();
  const entry = st.popClosed();
  if (!entry) return; // the command is greyed when the stack is empty (FR-nav-06)
  if (entry.path) {
    const r = await openFile(entry.path, { forceReloadIfClean: true });
    if (!r.ok) {
      // The entry is gone either way — keeping it would let the user press the
      // chord forever against a path that does not exist. The toast says what
      // happened; `describeFsError` already makes it a sentence, and the path is
      // appended because a failed reopen the user cannot name is not actionable.
      if (!openFailureIsReported(r.error)) reportOpenError(r.error, entry.path);
      return;
    }
    return;
  }
  // untitled: recreate the tab and reseat the buffer. `dirty` comes from the
  // entry — a closed untitled is dirty by construction (a pristine empty one is
  // never remembered), but reading it back rather than hard-coding `true` keeps
  // this honest if the remembering rule ever changes.
  if (!makeRoomForTab()) {
    st.pushClosed(entry, REOPEN_STACK_MAX); // the cap refused: nothing was lost
    return;
  }
  st.open({ id: entry.id, path: null, name: entry.name, dirty: entry.dirty, eol: entry.eol, bom: entry.bom });
  const s = useSettings.getState().settings;
  editorSessions.ensure(entry.id, entry.text ?? "", {
    // the mode the tab had, not the global default — a reopened 所见即所得 document
    // coming back in 源码 mode reads as if the text had changed
    isMarkdown: useMode.getState().supportsModes({ id: entry.id, path: null, name: entry.name, dirty: entry.dirty, eol: entry.eol, bom: entry.bom }),
    mode: entry.mode,
    live: liveOptionsFor(entry.id),
    wordWrap: s.wordWrap,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    fontFamily: s.fontFamily,
    lineNumbers: s.showLineNumbers,
  });
  // `ensure`/`replaceDoc` both rebase `savedDoc` onto the text they install —
  // correct for a load, wrong here: an unsaved buffer's saved content is nothing,
  // so the baseline goes back to the empty document (the same representation a
  // pristine untitled already uses) and the dirty flag comes out right on its own.
  editorSessions.replaceDoc(entry.id, entry.text ?? "");
  editorSessions.markUnsaved(entry.id);
  useTabs.getState().setDirty(entry.id, entry.text !== "");
  const sel = entry.sel;
  if (sel) editorSessions.setSelection(entry.id, sel[0], sel[1]);
  useUi.getState().toast({ kind: "info", msg: t("toast.tabReopened", { name: entry.name }) });
}

/**
 * Drop a buffer without writing (FR-file-08 「不保存」). The editor session goes
 * with it — leaving it behind would resurrect a stale view if the same id were
 * ever reused, and the map is keyed by tab id.
 *
 * Every discard is remembered for 《03》 R-06, including the two the user did not
 * ask for (the FR-file-03 cap victim, and 「不保存」 during a window close):
 * offering `tab.reopen` for a buffer that is about to stop existing is never
 * wrong, and on the cap path it is the difference between an eviction the user
 * can undo and one they cannot.
 */
export function discardTab(tabId: string): void {
  rememberClosed(tabId);
  useTabs.getState().close(tabId);
  editorSessions.dispose(tabId);
}

/**
 * 《03》 R-15: throw the buffer away and show what is on disk.
 *
 * This is the same action the FR-file-09 conflict banner's 「重新载入」 performs, and
 * the banner is what proved it needed a home of its own: until now the only way to
 * say "the disk is right, mine is wrong" was to notice an external change first.
 *
 * Discarding is *not* reversible, so the two callers differ on purpose. The banner
 * button is an explicit answer to a question the app asked, so it calls this
 * directly even when dirty. The palette/menu path has `enabled` gate on a clean tab
 * instead (see `registerFileCommands`): offering a silent discard to a buffer with
 * unsaved work — without asking, next to commands that never lose anything — is the
 * one thing FR-file-08 forbids, and FR-nav-06 prefers a greyed row to a trap.
 */
export async function reloadFromDisk(tabId: string): Promise<void> {
  const tab = useTabs.getState().byId(tabId);
  if (!tab?.path) return;
  const r = await openFile(tab.path, { forceReload: true });
  if (r.ok) useUi.getState().toast({ kind: "success", msg: t("toast.reloaded", { name: tab.name }) });
  else if (!openFailureIsReported(r.error)) reportOpenError(r.error, tab.path);
  // FR-file-09: the banner existed to ask *which* version to keep; this answered it.
  useConflict.getState().clear(tabId);
}

/** close tab with the FR-file-08 three-state prompt (保存 / 不保存 / 取消). */
export async function closeTab(tabId: string): Promise<boolean> {
  const tab = useTabs.getState().byId(tabId);
  if (!tab) return true;
  if (tab.dirty) {
    const a = await askDirty(tab.name);
    if (a === "cancel") return false;
    if (a === "save") {
      const r = await saveTab(tabId);
      // a failed write must not lose the buffer, so it is treated as a cancel
      if (!r.ok) return false;
    } else {
      // 《03》 R-01 「不保存」: the user explicitly threw the buffer away, so the
      // snapshot must go with it — otherwise a crash *after* this close would
      // resurrect text the user chose to delete. Only an untitled dirty tab ever
      // has an entry (`draftPlan` filters), and a *clean* close skips this
      // because `clearDraft` no-ops when the id is absent from the file.
      if (tab.path === null) await clearDraft(tabId);
    }
  }
  discardTab(tabId);
  return true;
}

// ---------------------------------------------------------------------------
// FR-file-03 tab cap (default 25) + FR-tab-02 close-others/right/all
//
// The cap must never cost the user work: FR-file-08 forbids silently discarding
// a dirty buffer, so overflow drops the leftmost *clean* tab (the same shape as
// VS Code's LRU editor limit), and when every open tab is dirty the open is
// refused with a toast instead. Refusals travel back as a sentinel error so the
// call sites do not report the same failure a second time.
// ---------------------------------------------------------------------------

export const TAB_CAP_ERROR = "tab-cap";

/** an open failure the user was already told about ⇒ call sites stay quiet */
export function openFailureIsReported(error?: string): boolean {
  return error === "cancelled" || error === TAB_CAP_ERROR;
}

/**
 * Make room for one more tab. Returns false when no room could be made
 * (cap reached and every tab dirty), after raising the toast itself.
 */
export function makeRoomForTab(): boolean {
  const st = useTabs.getState();
  const cap = useSettings.getState().settings.maxTabs;
  if (st.tabs.length < cap) return true;
  const victim = st.tabs.find((x: TabMeta) => !x.dirty);
  if (!victim) {
    useUi.getState().toast({ kind: "warn", msg: t("toast.tabsFull", { max: String(cap) }) });
    return false;
  }
  discardTab(victim.id); // clean ⇒ nothing to lose, session write follows
  return true;
}

/** FR-tab-02 关闭其他标签 — every other tab goes through the FR-file-08 prompt. */
export async function closeOtherTabs(keepId: string): Promise<void> {
  const ids = useTabs.getState()
    .tabs.filter((x: TabMeta) => x.id !== keepId)
    .map((x: TabMeta) => x.id);
  for (const id of ids) {
    // a cancel (or a failed save) stops the batch: the user said "not this one",
    // so continuing would be ignoring an explicit no
    if (!(await closeTab(id))) return;
  }
}

/** FR-tab-02 关闭右侧标签. */
export async function closeTabsToRight(fromId: string): Promise<void> {
  const tabs = useTabs.getState().tabs;
  const at = tabs.findIndex((x: TabMeta) => x.id === fromId);
  if (at < 0) return;
  for (const tab of tabs.slice(at + 1)) {
    if (!(await closeTab(tab.id))) return;
  }
}

/** FR-tab-02 关闭所有标签 (guarded tab by tab, never a silent bulk wipe). */
export async function closeAllTabs(): Promise<void> {
  const ids = useTabs.getState().tabs.map((x: TabMeta) => x.id);
  for (const id of ids) {
    if (!(await closeTab(id))) return;
  }
}

// ---------------------------------------------------------------------------
// window close (appendix A `Ctrl+Shift+W`, and the native (✕) which the Rust
// shell vetoes — see src/lib.rs on_window_event). FR-file-08 applies to the
// window as well as to a tab: dirty buffers must never be discarded silently,
// so the flow walks every dirty tab through the 保存/不保存/取消 prompt first.
// ---------------------------------------------------------------------------

/**
 * Ask about every dirty tab in order; `ok:false` = the user cancelled (or a save
 * failed), so the window must stay open.
 */
export async function confirmDiscardDirtyTabs(): Promise<{ ok: boolean }> {
  for (;;) {
    const dirty = useTabs.getState().tabs.filter((x: TabMeta) => x.dirty);
    const tab = dirty[0];
    if (!tab) return { ok: true };
    const a = await askDirty(tab.name);
    if (a === "cancel") return { ok: false };
    if (a === "save") {
      const r = await saveTab(tab.id);
      if (!r.ok) return { ok: false }; // a failed save must not risk the buffer
      continue; // saving cleared the flag; the loop re-scans
    }
    // 《03》 R-01 「不保存」: same cleanup as `closeTab`'s discard branch — the
    // user gave the buffer up, so the crash snapshot goes with it. Read the
    // untitled flag before the tab leaves the store.
    if (tab.path === null) await clearDraft(tab.id);
    discardTab(tab.id); // 不保存: the buffer (and the reason to ask) is gone
  }
}

/** FR-file-10 immediate write (the debounced effect may still be pending). */
export async function persistSessionNow(): Promise<void> {
  const { tabs, activeId: aid } = useTabs.getState();
  await writeSession(sessionSnapshot(tabs, aid, useWorkspace.getState().rootPath));
}

/**
 * Run the FR-file-08 guard, then close for real.
 *
 * Deliberately *not* split per caller: the request can arrive either from
 * `Ctrl+Shift+W` (appendix A) or from the shell's vetoed `CloseRequested` (native
 * (✕) / Alt+F4 forwarded as `app:close-request`), and both must end in the same
 * answer — close, or release whatever claim the shell holds. `touch_window_close`
 * / `cancel_window_close` are no-ops when nothing is pending, so always calling
 * them is both safe and the only way to avoid a stale claim from a *second*
 * (✕) click that arrived while this flow was already running.
 */
export async function closeWindowFlow(): Promise<void> {
  // Re-entrancy guard: the shell vetoes duplicate (✕) clicks itself, but Alt+F4
  // plus a (✕) click could still land as two events; two concurrent guards would
  // prompt twice for the same buffer.
  if (closeFlowRunning) return;
  closeFlowRunning = true;
  // Keep the shell's pending claim fresh while the prompt is up. The shell has a
  // stall hatch for a renderer that never answers (otherwise a wedged page would
  // trap the user in an uncloseable window); without this heartbeat that hatch
  // would also fire against a perfectly live page whose user is still thinking —
  // i.e. it would silently discard a dirty buffer, exactly what FR-file-08 forbids.
  const hb = setInterval(() => void bridge().touchWindowClose().catch(() => undefined), 2_000);
  try {
    const r = await confirmDiscardDirtyTabs();
    if (!r.ok) {
      // Always release a pending claim, whichever path got us here: a
      // Ctrl+Shift+W cancel must also drop the claim a (✕) click may have raised
      // while this flow was running, or the hatch would close the window 5 s
      // later without ever asking.
      await bridge().cancelWindowClose().catch(() => undefined);
      return;
    }
    // The session is written on every change (debounced), but a change made less
    // than the debounce interval before closing would never be flushed — and this
    // is the one path where no later write can be relied on to restore the tabs.
    await persistSessionNow();
    // 《03》 R-01: same reason, same place, for the draft snapshots — the close
    // path must not end on a pending 800 ms debounce. (On the *clean* exit the
    // tabs were just saved or discarded, so this rewrite is what deletes their
    // entries; on a force-quit that skips this function, the last debounced
    // snapshot is exactly what a later boot restores.)
    await flushDrafts();
    await bridge().closeWindow();
  } finally {
    clearInterval(hb);
    closeFlowRunning = false;
  }
}

let closeFlowRunning = false;

// ---------------------------------------------------------------------------
// workspace slice (root folder) — used by sidebar; full tree model arrives M3
// ---------------------------------------------------------------------------
import { create } from "zustand";

interface WorkspaceStore {
  rootPath: string | null;
  setRoot(p: string | null): void;
}

export const useWorkspace = create<WorkspaceStore>()((set) => ({
  rootPath: null,
  setRoot(p) {
    set({ rootPath: p });
  },
}));

/** Register core file commands once (called from App bootstrap). */
export function registerFileCommands(): void {
  commands.register({ id: "file.new", titleKey: "cmd.newFile", run: () => void openUntitledFlow() });
  commands.register({
    id: "file.open",
    titleKey: "cmd.openFile",
    // B61: the palette / menus / keymap pass no ctx, so the default must stay
    // 「ask the user for a file」; a shell-delivered open hands the path in ctx.
    run: (ctx) => void openFileCommandFlow(typeof ctx?.path === "string" ? ctx.path : undefined),
  });
  commands.register({ id: "file.openFolder", titleKey: "cmd.openFolder", run: () => void openFolderDialog() });
  // 《03》 R-08 · FR-file-10 「最近文件夹菜单」. Deliberately *not* gated on a non-empty
  // history: with no records the picker says 「还没有打开过文件夹」, which teaches the user
  // where this row will be useful next week. A greyed row teaches nothing and reads as a
  // broken feature on a fresh install.
  commands.register({
    id: "file.openRecentFolder",
    titleKey: "cmd.openRecentFolder",
    run: () => useUi.getState().setQuickPanel("folder"),
  });
  commands.register({ id: "file.save", titleKey: "cmd.save", run: () => void saveActive() });
  commands.register({ id: "file.saveAs", titleKey: "cmd.saveAs", run: () => void saveActive(true) });
  commands.register({ id: "file.saveAll", titleKey: "cmd.saveAll", run: () => void saveAll() });
  // 《03》 R-15: the i18n key existed with no command behind it. Gate keeps it
  // unreachable for a buffer a reload would silently destroy (see `reloadFromDisk`).
  commands.register({
    id: "file.reloadFromDisk",
    titleKey: "cmd.reloadFromDisk",
    run: () => {
      const tab = useTabs.getState().active();
      if (tab) void reloadFromDisk(tab.id);
    },
    enabled: () => {
      const tab = useTabs.getState().active();
      return !!tab?.path && !tab.dirty;
    },
  });
  commands.register({ id: "tab.close", titleKey: "cmd.closeTab", run: () => void closeActive(), enabled: () => useTabs.getState().activeId !== null });
  // FR-tab-02 right-click menu items. Registered as commands (not inline
  // handlers) so the palette, the menu and the context menu are the same code
  // path, and so the `enabled` gate can hide them when they would be no-ops —
  // a dead affordance is a contract violation (FR-nav-06).
  commands.register({
    id: "tab.closeOthers",
    titleKey: "cmd.closeOtherTabs",
    run: () => {
      const id = useTabs.getState().activeId;
      if (id) void closeOtherTabs(id);
    },
    enabled: () => useTabs.getState().tabs.length > 1,
  });
  commands.register({
    id: "tab.closeToRight",
    titleKey: "cmd.closeTabsRight",
    run: () => {
      const id = useTabs.getState().activeId;
      if (id) void closeTabsToRight(id);
    },
    enabled: () => {
      const st = useTabs.getState();
      const at = st.tabs.findIndex((x: TabMeta) => x.id === st.activeId);
      return at >= 0 && at < st.tabs.length - 1;
    },
  });
  commands.register({
    id: "tab.closeAll",
    titleKey: "cmd.closeAllTabs",
    run: () => void closeAllTabs(),
    enabled: () => useTabs.getState().tabs.length > 0,
  });
  // 《03》 R-06 恢复关闭的标签. Greyed on an empty stack (FR-nav-06: a dead
  // affordance is a contract violation), which is also what keeps the chord
  // harmless when pressed for the first time.
  commands.register({
    id: "tab.reopen",
    titleKey: "cmd.reopenClosed",
    run: () => void reopenClosedTab(),
    enabled: () => useTabs.getState().closed.length > 0,
  });
  // appendix A Ctrl+Shift+W 关闭窗口 (dirty-guarded above)
  commands.register({ id: "window.close", titleKey: "cmd.closeWindow", run: () => void closeWindowFlow() });
}

function openUntitledFlow(): void {
  const tabs = useTabs.getState();
  // reuse an existing pristine untitled tab instead of stacking empties
  const pristine = tabs.tabs.find((t) => t.path === null && !t.dirty);
  if (pristine) {
    tabs.setActive(pristine.id);
    return;
  }
  // FR-file-03: Ctrl+N obeys the same cap as opening a file
  if (!makeRoomForTab()) return;
  tabs.openUntitled();
}

/**
 * FR-tab-04 / open-with: the command takes an optional path. Before B61 the
 * registration ignored its `ctx` entirely, so `App`'s `runCommand("file.open", { path })`
 * for an externally delivered file silently turned into a *file dialog* — in a desktop
 * build the user saw a picker they never asked for, and in a host with no dialog the
 * request vanished. That asymmetry (dialog vs. direct open) is the whole contract of
 * this function, so it lives here rather than at the call site.
 */
async function openFileCommandFlow(path?: string): Promise<void> {
  const r = path ? await openFile(path, { forceReloadIfClean: true }) : await openFileDialog();
  // "cancelled" is a native dialog dismissal and a cap refusal already toasted
  // its own reason; neither may surface the raw sentinel string.
  if (r && !r.ok && !openFailureIsReported(r.error)) reportOpenError(r.error);
}

function reportOpenError(msg: string, path?: string): void {
  // A *delivered* path (FR-tab-04) is one the user typed or double-clicked, so a
  // failure has to name it — 「文件不存在」 alone cannot be acted on.
  useUi.getState().toast({ kind: "error", msg: path ? `${msg} — ${path}` : msg });
}

/**
 * FR-tab-04: open everything the shell queued from a *second* launch.
 *
 * Draining (not reading an event payload) is what makes the protocol correct:
 * `takePendingOpens` empties the queue, so the same path can never be opened twice
 * no matter whether the queue was filled before or after the page installed its
 * listener. The re-drain loop covers a *third* launch arriving while the first
 * batch is still opening; the single-flight promise covers the entry points
 * (startup probe + event wake-up + session restore) asking at the same time.
 */
export function drainFileOpenQueue(): Promise<number> {
  // single-flight, and callers get *the same promise*: awaiting the drain means
  // awaiting the work, not a flag. Session restore relies on that (B61) — a
  // boolean guard would let restore continue while an open was still in flight,
  // putting the ordering back to a race.
  if (drainInFlight) return drainInFlight;
  const p = (async (): Promise<number> => {
    let opened = 0;
    try {
      // FR-tab-04 (B61-2): taking a path out of the host queue is only safe if this
      // document will still be here afterwards. The Tauri bridge reloads the page
      // once (the WebView2 accelerator fix needs a navigation to take effect), and a
      // drain that raced it emptied the queue into tabs the reload threw away — a
      // cold start opened nothing while a second launch opened the same file. So the
      // drain waits for the adapter's document decision, and a document that is about
      // to navigate leaves the queue untouched for the reloaded one.
      await getNavGate().settled();
      if (!mayDrainOpens()) return 0;
      for (;;) {
        const paths = await bridge().takePendingOpens();
        if (!paths.length) return opened;
        for (const p of paths) {
          const r = await openFile(p, { forceReloadIfClean: true });
          if (r.ok) {
            opened++;
            lastExternalOpen = p;
            // FR-tab-04: 「打开该文件」 means *show* it. A fresh open activates its
            // tab through the tab store, but a path that was already open in a
            // background tab takes the reload branch (FR-file-09), which deliberately
            // leaves the focus alone — right for an on-disk change, wrong for a launch
            // the user asked about. Activating here (delivery, not `openFile`) keeps
            // that distinction, and it is what makes the outcome order-independent: a
            // wake-up that arrives after session restore used to leave the remembered
            // tab on screen while the delivered tab sat un-focused.
            useTabs.getState().setActive(r.doc.tabId);
          } else if (!openFailureIsReported(r.error)) {
            reportOpenError(r.error, p);
          }
        }
      }
    } catch (e) {
      // a bridge failure is a lost file from the user's point of view, so it is
      // reported rather than swallowed; the promise stays total so a caller that
      // awaits it is never left hanging
      reportOpenError(String(e));
      return opened;
    }
  })();
  drainInFlight = p;
  const clear = (): void => {
    if (drainInFlight === p) drainInFlight = null;
  };
  void p.then(clear, clear);
  return p;
}

let drainInFlight: Promise<number> | null = null;
let lastExternalOpen: string | null = null;

/**
 * FR-tab-04: the path a *second* launch asked us to open, if any. Session restore
 * consults this so a deliberate external open is not overridden by the remembered
 * active tab (settings load is async, the shell queue is not, so restore usually
 * lands *after* the delivered file has been opened).
 */
export function lastExternallyOpenedPath(): string | null {
  return lastExternalOpen;
}

/**
 * Test seam (same role as `__resetSessionGate` in App.tsx): the delivered-path
 * memory and the single-flight drain are module singletons, and a suite that
 * asserts 「nothing was delivered」 has to be able to say so about its own case.
 */
export function __resetFileOpenDelivery(): void {
  lastExternalOpen = null;
  drainInFlight = null;
}

/**
 * Test seam for the other singleton on this path: `recentCache` is filled on first read,
 * so a suite that seeds `recent.json` (or wants the genuinely-empty 「最近」 state) after
 * another case already read it would otherwise see the previous case's list.
 */
export function __resetRecentCache(): void {
  recentCache = null;
}

async function saveActive(forceAs = false): Promise<void> {
  const tab = useTabs.getState().active();
  if (!tab) return;
  const r = await saveTab(tab.id, { forceAs });
  if (r.ok) useUi.getState().toast({ kind: "success", msg: t("toast.saved", { name: basename(tab.path ?? "") }) });
  else if (r.error && r.error !== "cancelled") useUi.getState().toast({ kind: "error", msg: t("toast.saveFailed", { msg: r.error }) });
}

async function saveAll(): Promise<void> {
  const tabs = useTabs.getState().tabs.filter((x: TabMeta) => x.dirty);
  for (const t of tabs) await saveTab(t.id);
}

async function closeActive(): Promise<void> {
  const tab = useTabs.getState().active();
  if (tab) await closeTab(tab.id);
}
