import { create } from "zustand";
import type { ViewMode } from "./settings";
import type { DocLength } from "./docLength";
import { EMPTY_DOC_LENGTH } from "./docLength";
import { useSettings } from "./settings";
import { isMarkdownForLanguage } from "../editor/language.js";

// ---------------------------------------------------------------------------
// 「纯文本编辑」(2026-12-09): the single md-membership verdict the mode store
// gates on. `useSettings` is imported indirectly (avoid a cycle at module load);
// the verdict is computed lazily per call, so a settings change is picked up.
// ---------------------------------------------------------------------------
function isMdPath(path: string): boolean {
  return isMarkdownForLanguage(path, useSettings.getState().settings.fileExtensions);
}

// ---------------------------------------------------------------------------
// tabsSlice (design doc §7.3) — pure state, reducer-level unit tested.
// The CodeMirror EditorView lives in a side registry (M2), NOT here.
// ---------------------------------------------------------------------------

export interface TabMeta {
  id: string;
  path: string | null; // null = untitled
  name: string; // display name: basename or "untitled[N]"
  dirty: boolean;
  eol: "lf" | "crlf";
  bom: boolean;
  /** FR-file-09: mtime of the on-disk bytes this tab's savedDoc came from */
  savedMtimeMs?: number;
}

let seq = 0;
export function nextTabId(): string {
  return `t${++seq}`;
}

/**
 * 《03》 R-01: push the id counter past ids that a *draft restore* is about to
 * reuse verbatim. `nextTabId` restarts at `t1` every run, while `drafts.json`
 * carries the ids of the previous run's untitled tabs; keeping a restored id
 * (which is what lets `clearDraft(id)` and the per-doc 视图模式 survive the
 * restart) would otherwise collide with a later `Ctrl+N` the moment `seq`
 * catches up — two tabs, one id, one dirty flag shared between them. No-op
 * when `seq` already ran further.
 */
export function bumpTabIdSeq(past: number): void {
  if (past > seq) seq = past;
}

/**
 * 《03》 R-06: one entry per tab the user closed, newest last.
 *
 * A closed *file* tab needs nothing but its path (the bytes are on disk); a
 * closed *untitled* tab's only copy was in memory, so its text and caret are
 * carried here. `text: null` therefore means "a file tab", not "empty".
 */
export interface ClosedTab {
  /** the id the tab had, kept so a reopen can reseat per-doc state (mode) */
  id: string;
  path: string | null;
  name: string;
  eol: "lf" | "crlf";
  bom: boolean;
  /** `null` for a file tab; the buffer for an untitled one */
  text: string | null;
  /** caret as [anchor, head] in document offsets, or `null` when unknown */
  sel: [number, number] | null;
  dirty: boolean;
  /** the 视图模式 the tab was in, so a reopen does not drop back to the default */
  mode: ViewMode;
}

interface TabsStore {
  tabs: TabMeta[];
  activeId: string | null;
  untitledCounter: number;
  /**
   * 《03》 R-06 关闭栈 (newest last). Lives beside `tabs` rather than in the ui
   * slice because it *is* tab metadata: one store can then hold the invariant
   * "a path is open, or it is in the closed stack, never neither for long".
   * Written by `fs/docs.ts` at the moment a tab is really thrown away — not by
   * the reducer below, which has no access to the buffer and must stay pure.
   */
  closed: ClosedTab[];
  pushClosed(entry: ClosedTab, max: number): void;
  /** take the newest entry (LIFO) */
  popClosed(): ClosedTab | null;
  /** evict an entry by tab id (a path opened again must not stay reopenable) */
  dropClosed(id: string): void;
  /** Open (or activate if path already open). Returns the tab id. */
  open(tab: Partial<TabMeta> & Pick<TabMeta, "id">): string;
  openUntitled(): string;
  close(id: string): void;
  closeOthers(id: string): void;
  closeAll(): void;
  setActive(id: string): void;
  setDirty(id: string, dirty: boolean): void;
  /** after save/save-as: attach real path, clear dirty */
  setPath(id: string, path: string, opts?: { name?: string; eol?: "lf" | "crlf"; bom?: boolean }): void;
  /** FR-file-12: file renamed on disk — point the tab at the new path, keep dirty */
  retargetPath(id: string, path: string): void;
  /** FR-file-09: remember the disk mtime backing the tab's saved content */
  setSavedMtime(id: string, mtimeMs: number): void;
  renameTab(id: string, name: string): void;
  reorder(fromIdx: number, toIdx: number): void;
  active(): TabMeta | null;
  byId(id: string): TabMeta | null;
  findByPath(path: string): TabMeta | null;
}

export const useTabs = create<TabsStore>()((set, get) => ({
  tabs: [],
  activeId: null,
  untitledCounter: 1,
  closed: [],

  pushClosed(entry, max) {
    // Newest last, trimmed from the front: the caller supplies the cap and owns
    // its rationale (`REOPEN_STACK_MAX` in fs/docs.ts); this reducer only keeps
    // the LIFO order the reopen loop depends on.
    set((s) => {
      const kept = [...s.closed.filter((c) => c.id !== entry.id), entry];
      return { closed: kept.length > max ? kept.slice(kept.length - max) : kept };
    });
  },

  popClosed() {
    const last = get().closed[get().closed.length - 1] ?? null;
    if (last) set((s) => ({ closed: s.closed.slice(0, -1) }));
    return last;
  },

  dropClosed(id) {
    if (!get().closed.some((c) => c.id === id)) return;
    set((s) => ({ closed: s.closed.filter((c) => c.id !== id) }));
  },

  open(tab) {
    const full: TabMeta = {
      id: tab.id,
      path: tab.path ?? null,
      name: tab.name ?? "untitled",
      dirty: tab.dirty ?? false,
      eol: tab.eol ?? "lf",
      bom: tab.bom ?? false,
      savedMtimeMs: tab.savedMtimeMs,
    };
    if (full.path) {
      const existing = get().findByPath(full.path);
      if (existing) {
        set({ activeId: existing.id });
        return existing.id;
      }
    }
    set((s) => ({ tabs: [...s.tabs, full], activeId: full.id }));
    return full.id;
  },

  openUntitled() {
    const c = get().untitledCounter;
    const name = c === 1 ? "untitled" : `untitled${c}`;
    const id = nextTabId();
    set((s) => ({
      tabs: [...s.tabs, { id, path: null, name, dirty: false, eol: "lf", bom: false }],
      activeId: id,
      untitledCounter: c + 1,
    }));
    return id;
  },

  close(id) {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeId = s.activeId;
      if (s.activeId === id) {
        const next = tabs[idx] ?? tabs[idx - 1] ?? null;
        activeId = next ? next.id : null;
      }
      return { tabs, activeId };
    });
  },

  closeOthers(id) {
    set((s) => ({ tabs: s.tabs.filter((t) => t.id === id), activeId: id }));
  },

  closeAll() {
    set({ tabs: [], activeId: null });
  },

  setActive(id) {
    if (get().byId(id)) set({ activeId: id });
  },

  setDirty(id, dirty) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)) }));
  },

  setPath(id, path, opts) {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id
          ? {
              ...t,
              path,
              name: opts?.name ?? basenameOf(path),
              dirty: false,
              eol: opts?.eol ?? t.eol,
              bom: opts?.bom ?? t.bom,
            }
          : t,
      ),
    }));
  },

  renameTab(id, name) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, name } : t)) }));
  },

  retargetPath(id, path) {
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, path, name: basenameOf(path) } : t)),
    }));
  },

  setSavedMtime(id, mtimeMs) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, savedMtimeMs: mtimeMs } : t)) }));
  },

  reorder(fromIdx, toIdx) {
    set((s) => {
      if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= s.tabs.length || toIdx >= s.tabs.length)
        return s;
      const tabs = [...s.tabs];
      const [moved] = tabs.splice(fromIdx, 1);
      if (!moved) return s;
      tabs.splice(toIdx, 0, moved);
      return { tabs };
    });
  },

  active() {
    const { tabs, activeId } = get();
    return tabs.find((t) => t.id === activeId) ?? null;
  },
  byId(id) {
    return get().tabs.find((t) => t.id === id) ?? null;
  },
  findByPath(path) {
    return get().tabs.find((t) => t.path === path) ?? null;
  },
}));

function basenameOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

// ---------------------------------------------------------------------------
// modeSlice — three editing modes (design doc §6.5)
// ---------------------------------------------------------------------------

interface ModeStore {
  /** docKey -> mode; docKey = path ?? tabId for untitled */
  perDoc: Record<string, ViewMode>;
  activeKey: string | null;
  mode: ViewMode; // resolved: perDoc[activeKey] ?? settings.defaultViewMode
  setActiveDoc(key: string | null): void;
  setMode(mode: ViewMode): void; // sets for active doc + updates global default
  modeFor(key: string): ViewMode;
  /**
   * 「纯文本编辑」(2026-12-09): whether a tab's document supports the split/live
   * modes. Markdown (including untitled) → yes; every other text file → no
   * (its surface is the source editor only — the decision the user confirmed).
   */
  supportsModes(tab: TabMeta | null | undefined): boolean;
  /** the same verdict for a doc key, resolving through the tab store */
  isMarkdownDoc(tab: TabMeta | null | undefined): boolean;
}

/**
 * ModeStore keys are *doc keys* (path for a file tab, tab id for an untitled
 * one — the same key `perDoc` uses). `useTabs.byId` is keyed by tab id only,
 * so a file tab's key (its path) cannot be resolved through it. This resolves
 * either spelling to the live tab, matching the per-doc override semantics.
 */
function tabByDocKey(key: string): TabMeta | null {
  return useTabs.getState().tabs.find((t) => t.path === key || t.id === key) ?? null;
}

/** 非 Markdown 文档强制源码模式（「纯文本编辑」）. */
const SOURCE_GATED = "source" as const;

export const useMode = create<ModeStore>()((set, get) => ({
  perDoc: {},
  activeKey: null,
  mode: useSettings.getState().settings.defaultViewMode,

  setActiveDoc(key) {
    const def = useSettings.getState().settings.defaultViewMode;
    const requested = (key && get().perDoc[key]) || def;
    const tab = key ? tabByDocKey(key) : null;
    // 非 Markdown: force the source mode (「纯文本编辑」 — the doc has no
    // split/live surface). The per-doc override is *not* consulted so a stored
    // split/live value from a Markdown document never leaks into a plain one.
    const mode = tab && !get().supportsModes(tab) ? SOURCE_GATED : requested;
    set({ activeKey: key, mode });
  },

  setMode(mode) {
    const key = get().activeKey;
    const tab = key ? tabByDocKey(key) : null;
    // 非 Markdown: refuse the switch (the mode buttons are disabled too, so
    // this only guards the keyboard chord paths). FR-nav-06: a refusal is
    // silent — the affordance should not exist for this document.
    const allowed = !tab || get().supportsModes(tab);
    const perDoc = key && allowed ? { ...get().perDoc, [key]: mode } : get().perDoc;
    const resolved = !allowed ? SOURCE_GATED : mode;
    set({ perDoc, mode: resolved });
    // global default follows explicit user switch (FR-mode-06). A *refused*
    // switch must not leak into the default: on a plain-text doc a keyboard
    // chord for split/live would otherwise silently flip every Markdown
    // document's startup mode.
    if (allowed) useSettings.getState().patch({ defaultViewMode: mode });
  },

  modeFor(key) {
    return get().perDoc[key] ?? useSettings.getState().settings.defaultViewMode;
  },

  supportsModes(tab) {
    if (!tab || tab.path === null) return true; // untitled buffer is Markdown (FR-file-04)
    return isMdPath(tab.path);
  },

  isMarkdownDoc(tab) {
    return get().supportsModes(tab);
  },
}));

/**
 * FR-mode-06 × FR-set-01 (B56): 「修改即生效」 for 默认视图模式. The default reaches a
 * document through `setActiveDoc` / `modeFor`, so without this the panel's change
 * would only become visible after the user switched tabs. The active doc is
 * re-resolved when it has no explicit per-document choice (FR-mode-06 keeps a
 * per-doc override winning over the default).
 */
export function applyDefaultModeToOpenDocs(mode: ViewMode): void {
  const { activeKey, perDoc } = useMode.getState();
  if (activeKey && !perDoc[activeKey]) useMode.setState({ mode });
}

// ---------------------------------------------------------------------------
// uiSlice — shell panels, toasts, quick panels
// ---------------------------------------------------------------------------

/**
 * Which overlay the shell shows. `tests/m4-goto.test.tsx` compares this union against
 * the panels it can actually mount, so a new kind cannot ship without its panel.
 *
 * `"folder"` is 《03》 R-08: the 文件 menu is a flat structure, so 「打开最近文件夹…」
 * has nowhere to put a submenu and opens this picker instead.
 */
export type QuickPanelKind = null | "cmd" | "file" | "line" | "heading" | "folder" | "settings" | "about";
export type SidebarTab = "files" | "outline" | "search";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error" | "warn";
  msg: string;
  action?: { label: string; run(): void };
}

/**
 * FR-file-08: the three answers the dirty-buffer prompt must offer.
 * Kept in the store (not in a component) because both the flow (`src/fs`) and
 * the panel (`src/panels`) need it, and the native host dialog has no 3-button
 * API — see `src/fs/dirtyGuard.ts`.
 */
export type DirtyAnswer = "save" | "discard" | "cancel";

export interface DirtyAsk {
  message: string;
  /** resolve the pending `openDirtyAsk()` promise */
  answer(a: DirtyAnswer): void;
}

/**
 * FR-file-09 compare (M9 slice 4): the side-by-side view that the conflict bar's
 * "对比" button opens. Holds the two texts being compared so the panel can render
 * them without re-reading the buffer or the disk while it is open.
 */
export interface ConflictDiff {
  /** the tab this comparison belongs to; the bar clears it via `useConflict.clear` */
  tabId: string;
  /** the doc path, used for the title */
  path: string | null;
  /** the local (dirty) buffer text */
  local: string;
  /** the on-disk text */
  disk: string;
}

interface UiStore {
  sidebarOpen: boolean;
  /**
   * F-09 empty-state override for the 侧栏. `null` = "no empty state, follow
   * `sidebarOpen`"; `true`/`false` = the shell is in the F-09 empty state (no tabs and no
   * folder), where the 页面设计稿 wants the sidebar *hidden by default* but still reachable
   * with Ctrl/⌘+B. Keeping this separate from `sidebarOpen` is what stops the two from
   * fighting: 「默认隐藏」 is not 「强制隐藏」, and 「显示侧栏」 in the settings panel stays an
   * honest description of the persisted preference instead of lying about an empty window.
   *
   * `<App/>` arms it (`setSidebarRevealed(false)`) when the workspace empties and clears
   * it when anything arrives, so the flag cannot outlive the state it belongs to.
   */
  sidebarRevealed: boolean | null;
  sidebarTab: SidebarTab;
  sidebarWidth: number;
  statusbarVisible: boolean;
  quickPanel: QuickPanelKind;
  /**
   * F-22 统一启动器: the query handed from Quick Open to the command list by the
   * `>` prefix. Read-once — `consumeLauncherSeed()` clears it in the same call, so a
   * later `Ctrl+Shift+P` opens an empty palette instead of resurrecting a dead query.
   */
  launcherSeed: string;
  toasts: Toast[];
  menuOpen: string | null; // open menubar menu id
  /** M6: bump when Ctrl+Shift+F wants the search panel focused/filled */
  searchFocusTick: number;
  /**
   * 《03》 R-05: bump when the `search.replaceAll` command should arm the panel's
   * two-step confirmation. A tick, not a boolean, for the same reason
   * `searchFocusTick` is one: the second press of the same command must still do
   * something, and a latch the panel clears can already be cleared by the first.
   */
  replaceArmTick: number;
  /** FR-file-08: in-flight 保存/不保存/取消 prompt (null = none) */
  dirtyAsk: DirtyAsk | null;
  /** FR-file-09 compare: in-flight side-by-side diff (null = none) */
  conflictDiff: ConflictDiff | null;
  /**
   * Installed by `<DirtyDialog/>` while it is mounted. `src/fs/dirtyGuard.ts`
   * uses it when present and falls back to the 2-button native confirm when the
   * panel is not mounted at all (headless tests, boot failure).
   */
  askDirty: ((message: string) => Promise<DirtyAnswer>) | null;
  setSidebarOpen(v: boolean): void;
  /** F-09: arm (`true`/`false`) or clear (`null`) the empty-state sidebar override. */
  setSidebarRevealed(v: boolean | null): void;
  toggleSidebar(): void;
  setSidebarTab(t: SidebarTab): void;
  openSearchPanel(): void;
  bumpSearchFocus(): void;
  /** 《03》 R-05: ask the search panel to arm its replace-all confirmation. */
  bumpReplaceArm(): void;
  setSidebarWidth(w: number): void;
  setQuickPanel(k: QuickPanelKind): void;
  /** F-22: hand a `>`-prefixed query from Quick Open to the command list. */
  setLauncherSeed(q: string): void;
  /** F-22: take the launcher seed handed over by the `>` prefix, clearing it. */
  consumeLauncherSeed(): string;
  setMenuOpen(id: string | null): void;
  toast(t: Omit<Toast, "id">): number;
  dismissToast(id: number): void;
  setAskDirty(p: ((message: string) => Promise<DirtyAnswer>) | null): void;
  openDirtyAsk(message: string): Promise<DirtyAnswer>;
  resolveDirtyAsk(a: DirtyAnswer): void;
  closeDirtyAsk(): void;
  /** open the FR-file-09 compare panel for a conflict */
  openConflictDiff(d: ConflictDiff): void;
  closeConflictDiff(): void;
}

let toastSeq = 0;

export const useUi = create<UiStore>()((set, get) => ({
  sidebarOpen: true,
  sidebarRevealed: null,
  sidebarTab: "files",
  sidebarWidth: 240,
  statusbarVisible: true,
  quickPanel: null,
  launcherSeed: "",
  toasts: [],
  menuOpen: null,
  searchFocusTick: 0,
  replaceArmTick: 0,
  dirtyAsk: null,
  conflictDiff: null,
  askDirty: null,

  setSidebarOpen(v) {
    // F-09: while the shell is in the empty state the same gesture addresses the overlay
    // card, not the persisted preference — a Ctrl+B there must reveal the 开始 card
    // (页面设计稿 「按 Ctrl/⌘+B 仍可随时打开侧栏」) without rewriting 「显示侧栏」 to a value
    // the user never chose for a real workspace.
    if (get().sidebarRevealed !== null) {
      set({ sidebarRevealed: v });
      return;
    }
    set({ sidebarOpen: v });
    // FR-set-01 (B56): the same flag is the persisted startup value. Without
    // this write-back, 「显示侧栏」 in the settings panel and Ctrl+B disagreed
    // with what the next start reads, and the panel checkbox could not follow
    // the keyboard.
    useSettings.getState().patch({ showSidebar: v });
  },
  setSidebarRevealed(v) {
    set({ sidebarRevealed: v });
  },
  toggleSidebar() {
    // In the empty state `sidebarRevealed` *is* what the user sees, so the toggle has to
    // read the visible state rather than the persisted one — otherwise Ctrl+B on a fresh
    // window (persisted "show sidebar" = true, overlay = closed) would "close" a sidebar
    // that is already hidden and appear to do nothing.
    const visible = get().sidebarRevealed ?? get().sidebarOpen;
    get().setSidebarOpen(!visible);
  },
  setSidebarTab(t) {
    set({ sidebarTab: t });
  },
  openSearchPanel() {
    set((s) => ({
      sidebarOpen: true,
      sidebarRevealed: s.sidebarRevealed === null ? null : true,
      sidebarTab: "search",
      searchFocusTick: s.searchFocusTick + 1,
    }));
  },
  bumpSearchFocus() {
    set((s) => ({ searchFocusTick: s.searchFocusTick + 1 }));
  },
  bumpReplaceArm() {
    set((s) => ({ replaceArmTick: s.replaceArmTick + 1 }));
  },
  setSidebarWidth(w) {
    set({ sidebarWidth: Math.min(480, Math.max(160, w)) });
  },
  setQuickPanel(k) {
    set({ quickPanel: k });
  },
  setLauncherSeed(q) {
    set({ launcherSeed: q });
  },
  consumeLauncherSeed() {
    const seed = get().launcherSeed;
    if (seed) set({ launcherSeed: "" });
    return seed;
  },
  setMenuOpen(id) {
    set({ menuOpen: id });
  },
  toast(t) {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { ...t, id }].slice(-6) }));
    return id;
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
  },
  setAskDirty(p) {
    set({ askDirty: p });
  },
  openDirtyAsk(message) {
    // one prompt at a time: the flows are sequential, and a second concurrent
    // open would leave the first promise unresolved (a stuck window close).
    const prev = get().dirtyAsk;
    if (prev) prev.answer("cancel");
    return new Promise<DirtyAnswer>((resolve) => {
      set({ dirtyAsk: { message, answer: (a) => { set({ dirtyAsk: null }); resolve(a); } } });
    });
  },
  resolveDirtyAsk(a) {
    const ask = get().dirtyAsk;
    if (ask) ask.answer(a);
  },
  closeDirtyAsk() {
    // Escape / backdrop = 取消: the safest of the three answers.
    get().resolveDirtyAsk("cancel");
  },
  openConflictDiff(d) {
    set({ conflictDiff: d });
  },
  closeConflictDiff() {
    set({ conflictDiff: null });
  },
}));

/** sync helpers used by shell when settings load / patch */
export function syncUiFromSettings(): void {
  const s = useSettings.getState().settings;
  useUi.setState({ sidebarOpen: s.showSidebar, statusbarVisible: s.showStatusbar });
}

// ---------------------------------------------------------------------------
// editorInfoSlice — cursor position + document length for the status bar.
// Kept separate from editor internals (design doc §7.3 selection discipline).
// ---------------------------------------------------------------------------

interface EditorInfoStore {
  line: number;
  col: number;
  /**
   * F-12: the whole measurement, not a single number. The status bar picks one of
   * the two counts by script (and shows both in its tooltip), so keeping only the
   * word count here would throw away the 字数 the same keystroke just computed.
   */
  length: DocLength;
  setCursor(line: number, col: number): void;
  setLength(length: DocLength): void;
}

export const useEditorInfo = create<EditorInfoStore>()((set) => ({
  line: 1,
  col: 1,
  length: EMPTY_DOC_LENGTH,
  setCursor(line, col) {
    set({ line, col });
  },
  setLength(length) {
    set({ length });
  },
}));

// ---------------------------------------------------------------------------
// outlineSlice — heading list + active heading (design doc §7.4.2 / FR-nav-01).
// Single source of truth: the preview render pass publishes it, the sidebar
// Outline panel and Go-to-Heading (M7) consume it.
// ---------------------------------------------------------------------------

export interface OutlineHeading {
  level: number;
  text: string;
  line: number;
  anchorId: string;
}

interface OutlineStore {
  /** headings of the active doc, document order */
  items: OutlineHeading[];
  /** anchor of the heading currently in view (follows scrolling) */
  activeAnchorId: string | null;
  /**
   * FR-nav-01 (B60): epoch ms until which a scroll follower must not re-pick the
   * active heading. A *deliberate* jump (Go-to-Heading, the palette, an outline
   * click, an in-text TOC link) marks its target and then opens this window;
   * the scroll animation the jump itself causes would otherwise undo that mark
   * ~80 ms later. Monotone: overlapping jumps extend it, never shorten it.
   * `0` when the highlight is follower-owned.
   */
  followSuppressedUntil: number;
  setOutline(items: OutlineHeading[]): void;
  /**
   * Set the active heading. `jump` (a human-triggered jump: Go-to-Heading, the
   * palette, an outline click, an in-text TOC link) additionally opens the
   * suppression window from `jump.now` for `jump.ms`; the scroll follower omits
   * it and must call `outlineFollowAllowed()` first. `jump.ms` comes from
   * `OUTLINE_FOLLOW_JUMP_SUPPRESS_MS` in `editor/md/outlineFollow.ts` — the
   * store deliberately holds no duration of its own, so there is exactly one
   * number to change and one place the contract test reads.
   */
  setActiveAnchor(id: string | null, jump?: { now: number; ms: number }): void;
  /** extend the suppression window (monotone) */
  suppressOutlineFollow(until: number): void;
  /** may the scroll follower change the highlight at `now`? */
  outlineFollowAllowed(now: number): boolean;
  /** epoch ms of the window's end (0 = free); read by tests/diagnostics */
  getFollowSuppression(): number;
  clear(): void;
}

export const useOutline = create<OutlineStore>()((set, get) => ({
  items: [],
  activeAnchorId: null,
  followSuppressedUntil: 0,
  setOutline(items) {
    set({ items });
  },
  setActiveAnchor(id, jump) {
    if (jump) get().suppressOutlineFollow(jump.now + jump.ms);
    set({ activeAnchorId: id });
  },
  suppressOutlineFollow(until) {
    set((s) => ({ followSuppressedUntil: Math.max(s.followSuppressedUntil, until) }));
  },
  outlineFollowAllowed(now) {
    return now >= get().followSuppressedUntil;
  },
  getFollowSuppression() {
    return get().followSuppressedUntil;
  },
  clear() {
    set({ items: [], activeAnchorId: null, followSuppressedUntil: 0 });
  },
}));

// ---------------------------------------------------------------------------
// searchSlice — global find-in-files state (design doc §7.3, FR-search-04).
// Orchestration (bridge calls, event fan-in) lives in app/searchOps.ts; this
// slice is pure state so the panel re-renders on batch events.
// ---------------------------------------------------------------------------

import type { SearchHit } from "../bridge/index.js";

export type SearchRunState = "idle" | "run" | "done";

export interface SearchFlags {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

interface SearchStore {
  state: SearchRunState;
  searchId: string;
  query: string;
  /** 《03》 R-05: the replace field. Session-only on purpose — FR-search-05 scopes
   * memory to 「pattern/开关」, and a remembered *replacement* string would be an
   * invisible operand to a destructive bulk write on next launch. */
  replace: string;
  include: string;
  exclude: string;
  flags: SearchFlags;
  /** raw hits in arrival order; the panel groups by file */
  results: SearchHit[];
  filesScanned: number;
  truncated: boolean;
  cancelled: boolean;
  error: string | null;
  setInputs(p: Partial<Pick<SearchStore, "query" | "replace" | "include" | "exclude" | "flags">>): void;
  beginRun(searchId: string): void;
  applyProgress(filesScanned: number, hits: number, done: boolean, cancelled: boolean): void;
  appendBatch(hits: SearchHit[]): void;
  finish(results: SearchHit[], filesScanned: number, truncated: boolean, cancelled: boolean, error: string | null): void;
  clear(): void;
}

export const useSearch = create<SearchStore>()((set) => ({
  state: "idle",
  searchId: "",
  query: "",
  replace: "",
  include: "",
  exclude: "",
  flags: { caseSensitive: false, wholeWord: false, regex: false },
  results: [],
  filesScanned: 0,
  truncated: false,
  cancelled: false,
  error: null,

  setInputs(p) {
    set(p as Partial<SearchStore>);
  },
  beginRun(searchId) {
    set({ state: "run", searchId, results: [], filesScanned: 0, truncated: false, cancelled: false, error: null });
  },
  applyProgress(filesScanned, _hits, done, cancelled) {
    set({ filesScanned, state: done ? "done" : "run", cancelled });
  },
  appendBatch(hits) {
    set((s) => ({ results: [...s.results, ...hits] }));
  },
  finish(results, filesScanned, truncated, cancelled, error) {
    set({ state: "done", results, filesScanned, truncated, cancelled, error });
  },
  clear() {
    set({ state: "idle", searchId: "", results: [], filesScanned: 0, truncated: false, cancelled: false, error: null });
  },
}));
