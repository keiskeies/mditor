import { useEffect, useMemo } from "react";
import { bridge } from "./bridge";
import { useSettings, applyFontTokens, DEFAULT_FONT_SIZE } from "./app/settings";
import { applyTheme, nextTheme, useTheme } from "./app/themeMode";
import { useUi, useTabs, useMode, syncUiFromSettings } from "./app/stores";
import { isActiveMdDoc } from "./app/mdDocGate";
// `runCommand` left with the FR-tab-04 handler below (the shell queue is the
// authority now, not a command with a path argument), so it is no longer imported.
import { commands } from "./app/commands";
import { attachGlobalKeymap, installHostAcceleratorReceiver } from "./app/keymap";
import { bindingsForStyle } from "./app/keymapModel";
import {
  registerFileCommands,
  useWorkspace,
  openFile,
  closeWindowFlow,
  drainFileOpenQueue,
  lastExternallyOpenedPath,
  seedRecentFromSession,
} from "./fs/docs";
import { restoreDrafts } from "./fs/draftsRestore";
import { pushWindowTitle } from "./fs/dirtyGuard";
import { registerExportCommands } from "./fs/exportHtml";
import { useTree } from "./fs/tree";
import { useQuick } from "./fs/quickOpen";
import { registerTreeCommands } from "./fs/fsCommands";
import { scheduleExternalCheck } from "./fs/externalChanges";
import { MenuBar } from "./panels/menuBar";
import { TabBar } from "./panels/tabs";
import { Sidebar } from "./panels/sidebar";
import { MobileToolbar } from "./panels/mobileToolbar";
import { MobileFormatBar } from "./panels/mobileFormatBar";
import { StatusBar, Toasts } from "./panels/statusbar";
import { Welcome } from "./panels/welcome";
import { CommandPalette } from "./panels/commandPalette";
import { QuickOpen } from "./panels/quickOpen";
import { QuickFolder } from "./panels/quickFolder";
import { GotoHeading, GotoLine } from "./panels/gotoPanels";
import { DirtyDialog } from "./panels/dirtyDialog";
import { SettingsPanel } from "./panels/settings";
import { wireSettingsEffects } from "./app/settingsEffects";
import { wireRecentStore } from "./app/recents";
import { resolveChordPlatform } from "./app/chordPlatform";
import { isEmptyWorkspace, shouldShowSidebar, shouldShowTabBar } from "./app/welcomeLayout";
import { writingShell } from "./app/writingMode";
import { EditorArea } from "./editor/EditorArea";
import { registerEditCommands } from "./editor/editCommands";
import { installWindowDropHandling } from "./editor/dropLinks";
import { installAutoSave } from "./fs/autoSave";
import { installFindMirror, registerFindCommands, restoreFindMemory } from "./app/findOps";
import { registerSearchCommands, restoreSearchMemory, wireSearchEvents } from "./app/searchOps";
import { sessionSnapshot, writeSession } from "./fs/session";
import { getNavGate, mayDrainOpens } from "./bridge/navGate.js";
import { useUiModeAttr } from "./app/mobileMode";
import { sidebarDrawer, useViewportWidth } from "./app/breakpoints";

function registerViewCommands(): void {
  commands.register({ id: "view.commandPalette", titleKey: "cmd.commandPalette", run: () => useUi.getState().setQuickPanel("cmd") });
  commands.register({ id: "view.quickOpen", titleKey: "cmd.quickOpen", run: () => useUi.getState().setQuickPanel("file") });
  commands.register({ id: "view.gotoLine", titleKey: "cmd.gotoLine", run: () => useUi.getState().setQuickPanel("line") });
  commands.register({ id: "view.gotoHeading", titleKey: "cmd.gotoHeading", run: () => useUi.getState().setQuickPanel("heading") });
  // FR-set-01 (M8, B56): settings is a real panel now, reached from the command
  // palette and the 视图 menu; it stays available with no document open.
  commands.register({ id: "view.settings", titleKey: "cmd.settings", run: () => useUi.getState().setQuickPanel("settings") });
  commands.register({ id: "view.toggleSidebar", titleKey: "cmd.toggleSidebar", run: () => useUi.getState().toggleSidebar() });
  // 「纯文本编辑」: split/live are Markdown-only surfaces. On a plain-text doc
  // these stay visible but greyed (FR-nav-06) — `setMode` itself refuses the
  // switch (stores.ts), so this only wires the command-bus affordance.
  const mdDoc = () => isActiveMdDoc();
  commands.register({ id: "view.modeSource", titleKey: "cmd.modeSource", run: () => useMode.getState().setMode("source") });
  commands.register({
    id: "view.modeSplit",
    titleKey: "cmd.modeSplit",
    run: () => useMode.getState().setMode("split"),
    enabled: mdDoc,
  });
  commands.register({
    id: "view.modeLive",
    titleKey: "cmd.modeLive",
    run: () => useMode.getState().setMode("live"),
    enabled: mdDoc,
  });
  commands.register({
    id: "view.themeToggle",
    titleKey: "cmd.themeToggle",
    run: () => {
      // F-16: the switch flips what the user *sees*, so it steps off 跟随系统 onto the
      // opposite of the current appearance rather than cycling three preferences.
      const cur = useTheme.getState().resolved;
      useSettings.getState().patch({ theme: nextTheme(cur) });
    },
  });
  commands.register({
    id: "view.zoomIn",
    titleKey: "cmd.zoomIn",
    run: () => {
      const s = useSettings.getState().settings;
      useSettings.getState().patch({ fontSize: Math.min(24, s.fontSize + 1) });
    },
  });
  commands.register({
    id: "view.zoomOut",
    titleKey: "cmd.zoomOut",
    run: () => {
      const s = useSettings.getState().settings;
      useSettings.getState().patch({ fontSize: Math.max(10, s.fontSize - 1) });
    },
  });
  commands.register({ id: "view.zoomReset", titleKey: "cmd.zoomReset", run: () => useSettings.getState().patch({ fontSize: DEFAULT_FONT_SIZE }) });
  commands.register({ id: "view.wordWrap", titleKey: "cmd.wordWrap", run: () => {
    const s = useSettings.getState().settings;
    useSettings.getState().patch({ wordWrap: !s.wordWrap });
  } });
  // FR-ed-08 (B59): the minimap is a real surface now, so the command that used to
  // be a greyed placeholder toggles the setting (and persists it, FR-set-03) —
  // `showMinimap` is a live control in Settings→编辑器 for the same reason.
  commands.register({ id: "view.toggleMinimap", titleKey: "cmd.toggleMinimap", run: () => {
    const s = useSettings.getState().settings;
    useSettings.getState().patch({ showMinimap: !s.showMinimap });
  } });
  // F-17 (《01》 §3.3 / §6.3 「专注模式 / 打字机模式（可选，默认关闭）」): both are
  // switches over how the document is *shown*, so they are plain setting toggles
  // like 自动换行 — no document required, no error path, and the shell suppression
  // they cause is a render decision (see `app/writingMode.ts`).
  commands.register({ id: "view.focusMode", titleKey: "cmd.focusMode", run: () => {
    const s = useSettings.getState().settings;
    useSettings.getState().patch({ focusMode: !s.focusMode });
  } });
  commands.register({ id: "view.typewriterMode", titleKey: "cmd.typewriterMode", run: () => {
    const s = useSettings.getState().settings;
    useSettings.getState().patch({ typewriterMode: !s.typewriterMode });
  } });
  // 《03》 R-15: the label and the setting existed (Settings→预览 and the preview
  // toolbar's 「跟随滚动」) but the command did not, so the palette could not reach
  // it. Like the other three above it is a preference toggle: no document required,
  // because the choice is remembered for the next time a preview exists.
  commands.register({ id: "view.togglePreviewFollow", titleKey: "cmd.togglePreviewFollow", run: () => {
    const s = useSettings.getState().settings;
    useSettings.getState().patch({ previewFollow: !s.previewFollow });
  } });
  commands.register({ id: "tab.next", titleKey: "cmd.nextTab", run: () => cycleTab(1) });
  commands.register({ id: "tab.prev", titleKey: "cmd.prevTab", run: () => cycleTab(-1) });
  commands.register({ id: "help.about", titleKey: "cmd.about", run: () => useUi.getState().setQuickPanel("about") });
  registerEditCommands();
  registerTreeCommands();
  registerFindCommands();
  registerSearchCommands();
  installFindMirror();
  wireSearchEvents();
  registerExportCommands();
}

/**
 * Commands that land in later milestones are registered as disabled so menus
 * show the right label + greyed state instead of a raw id (design doc §7.1).
 *
 * The list is empty since M9 slice 3: `view.toggleMinimap` left it in B59
 * (FR-ed-08) and `view.exportHtml` left it here (FR-pv-06). It stays as a named
 * constant because the guard is the *mechanism* — the next unbuilt command has an
 * obvious place to be declared instead of silently rendering its raw id.
 */
const PLACEHOLDERS: [string, string][] = [];

/**
 * Register the placeholders above. Exported so the table is not dead code while
 * it is empty: the contract test reads it and asserts the guard still exists.
 */
export function registerPlaceholderCommands(): void {
  for (const [id, titleKey] of PLACEHOLDERS) {
    if (commands.get(id)) continue;
    commands.register({ id, titleKey, run: () => undefined, enabled: () => false });
  }
}

function cycleTab(dir: number): void {
  const { tabs, activeId } = useTabs.getState();
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  const n = (i + dir + tabs.length) % tabs.length;
  useTabs.getState().setActive(tabs[n]!.id);
}

export function App() {
  const load = useSettings((s) => s.load);
  const loaded = useSettings((s) => s.loaded);
  const settings = useSettings((s) => s.settings);
  // `settings.theme` is what the user chose; this is what is painted (`system` resolves to
  // dark/light). `data-theme-id` reports the latter, so the attribute and `data-theme` on
  // `<html>` can never tell two different stories about the same moment.
  const paintedTheme = useTheme((s) => s.resolved);
  const hasTabs = useTabs((s) => s.tabs.length > 0);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const sidebarRevealed = useUi((s) => s.sidebarRevealed);
  const rootPath = useWorkspace((s) => s.rootPath);
  const uiModeAttr = useUiModeAttr();
  // §5.5.1 / F-02: the shell (who owns the top of the window) and the width band
  // (what fits) are separate questions. `data-ui-mode` comes from the bridge, so a
  // 580px desktop window is never mistaken for a phone; the drawer is the one
  // behaviour the two axes share.
  const viewportWidth = useViewportWidth();
  const drawer = sidebarDrawer(viewportWidth, uiModeAttr === "mobile");
  // F-09 (体验优化设计文档 §3.3): 「无工作区时不显示侧栏和标签栏」. Everything the two
  // strips can address is absent in that session — no tab to switch, no file to list —
  // so the welcome page takes the whole window. A session opened straight from a file
  // picker has tabs, so it keeps its strip; that reading is also what keeps 《00》
  // FR-ui-03 (标签栏 + 侧栏 in every layout) satisfiable for every real workspace.
  const showTabBar = shouldShowTabBar(hasTabs, rootPath);
  const showSidebar = shouldShowSidebar(hasTabs, rootPath, sidebarOpen, sidebarRevealed ?? false);
  const statusbarVisible = useUi((s) => s.statusbarVisible);
  // F-17 (《00》 FR-ui-05 / 《01》 §6.3): 专注模式 hides the chrome, but it is an
  // *overlay* on the user's own switches rather than a write to them — a user who
  // leaves 显示侧栏 on must get the sidebar back when F11 is pressed again, and a
  // session that quits inside 专注模式 must not persist a chrome they never chose.
  const shell = writingShell(settings.focusMode, {
    sidebar: showSidebar,
    tabbar: showTabBar,
    statusbar: statusbarVisible,
    minimap: settings.showMinimap,
  });
  usePersistSession();

  useMemo(() => {
    registerFileCommands();
    registerViewCommands();
  }, []);

  // 「纯文本编辑」(2026-12-09): the tree and quick-open index show *every* file —
  // they are where a non-Markdown text file is discovered, and the former extension
  // filter would hide exactly that. `fileExtensions` still decides the
  // Markdown-vs-plain verdict (`isMarkdownForLanguage`), just not visibility, so
  // the provider wiring below is deliberately gone. (The setters remain exported
  // for the tests that pin the markdown-surface contract via the same seam.)

  useEffect(() => {
    // FR-set-01: settings keys whose consumers live in other stores are applied
    // here (sidebar/statusbar visibility, default view mode, extension filter).
    const off = wireSettingsEffects();
    return off;
  }, []);

  useEffect(() => {
    // F-09: the 「最近」 list is one store shared by the welcome page and the sidebar
    // card, fed by the writer in `fs/docs.ts` (which owns every open/save path).
    wireRecentStore();
    // §5.6: shortcut chips are spelled per platform; priming the cache here means the
    // first paint already shows ⌘ or Ctrl instead of correcting itself a frame later.
    void resolveChordPlatform();
  }, []);

  useEffect(() => {
    // F-09: the empty-state sidebar override is armed only while the workspace is empty
    // and cleared the moment anything arrives, so a 「显示侧栏」 = true user who opens a
    // folder gets their sidebar back without touching a setting.
    //
    // Mobile never arms it: the sidebar there is already an overlay drawer that is closed
    // until the toolbar toggle opens it, so F-09's 「默认隐藏」 is satisfied by the drawer
    // itself, and a second hidden-by-default flag would swallow the toggle.
    const empty = isEmptyWorkspace(hasTabs, rootPath) && uiModeAttr !== "mobile";
    useUi.getState().setSidebarRevealed(empty ? false : null);
  }, [hasTabs, rootPath, uiModeAttr]);

  useEffect(() => {
    // the find/search memories live in settings, so they can only be restored
    // once the file has been read (FR-search-05)
    void load().then(() => {
      syncUiFromSettings();
      restoreFindMemory();
      restoreSearchMemory();
    });
  }, [load]);

  useEffect(
    () =>
      // FR-set-02 (B57): the table is resolved per keypress, so switching
      // `keymapStyle` takes effect immediately without re-attaching listeners —
      // and a style change arriving from `settings.json` behaves identically to
      // one coming from the panel. Both presets are the same table today
      // (appendix A froze one chord set); `bindingsForStyle` is the seam a second
      // preset will land in, and Settings→键位 renders whichever one is selected.
      attachGlobalKeymap(() => bindingsForStyle(useSettings.getState().settings.keymapStyle)),
    [],
  );

  // WebView2 hands us F3/Shift+F3 through the host hook instead of a keydown
  // (it keeps those keys for its own Find-on-Page) — see app/keymap.ts.
  useEffect(() => installHostAcceleratorReceiver(), []);

  // FR-file-13 (B63): with `dragDropEnabled: false` in tauri.conf.json, external
  // file drops arrive as HTML5 drops, and the default action of an unhandled drop
  // is to *navigate the window* — which would lose the whole session. These
  // capture-phase handlers turn a folder drop into "open as workspace" and a file
  // drop into a markdown link at the drop point, while leaving CodeMirror's own
  // selection drag (FR-ed-11 拖放选区) untouched.
  useEffect(() => installWindowDropHandling(), []);

  // FR-set-02 (M9 slice 1): autosave owns two triggers — the "5s" interval and
  // the "focusout" window blur. Every *rule* (dirty / untitled / conflict /
  // in-flight) lives in `fs/autosaveModel.ts`; this effect only installs them.
  useEffect(() => installAutoSave(), []);

  // FR-file-01/11: workspace root owns the tree model and the native watcher
  // (`rootPath` is subscribed once, near the visibility decisions above).
  useEffect(() => {
    useTree.getState().setRoot(rootPath);
    useQuick.getState().rescan();
    if (rootPath) void bridge().watchRoot(rootPath).catch(() => undefined);
    else void bridge().unwatchRoot().catch(() => undefined);
  }, [rootPath]);

  // app-level events (open-with, fs changed, host close request) — wired once
  useEffect(() => {
    const off = bridge().onEvent((e) => {
      // FR-tab-04: a second launch hands its files to the *surviving* instance.
      // The event carries no path on purpose (the shell queue is the single
      // authority); drain it. `file.open` without a path would be a file dialog.
      if (e.kind === "app:file-open") void drainFileOpenQueue();
      // FR-file-09: dirty/clean tab handling (the tree refresh lives in the panel)
      if (e.kind === "fs:changed") scheduleExternalCheck(e.paths);
      // FR-file-08: the shell vetoed the native (✕)/Alt+F4 and handed the
      // decision to the page — the guard saves/discards, then either closes for
      // real or releases the shell's claim.
      if (e.kind === "app:close-request") void closeWindowFlow();
    });
    return off;
  }, []);

  // FR-file-08: the `*` dirty marker lives in the window title as well as on the
  // tab dot, so it must be pushed to the host whenever tabs/active/dirty change.
  useWindowTitle();

  useEffect(() => {
    applyTheme(settings.theme);
    applyFontTokens(settings);
    useWorkspace.setState({}); // no-op keeps HMR-friendly
  }, [settings]);

  // FR-tab-04: the queue can already hold a request from a launch that raced window
  // creation (Tauri drops an emit with no listener), so the page asks once itself
  // instead of waiting for a wake-up that already happened.
  useEffect(() => {
    void drainFileOpenQueue();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    // 《03》 R-01: drafts land after the session, so session files keep their
    // tabs (and their slot budget under FR-file-03) first, and a draft whose id
    // collides with a just-restored tab is detected by `mergeOnRestore`.
    // Sequenced through the promise instead of a second effect: the two restores
    // share one ordering requirement and one `loaded` gate.
    void restoreSession().then(() => restoreDrafts());
  }, [loaded]);

  return (
    <div className="app" data-testid="app-shell" data-theme-id={paintedTheme} data-ui-mode={uiModeAttr} data-drawer={drawer ? "true" : "false"}>
      <MenuBar />
      {shell.tabbar && <TabBar />}
      <MobileToolbar />
      <div
        className="app__body"
        data-drawer-open={shell.sidebar && drawer ? "true" : "false"}
        // The scrim is painted by ::before, which cannot carry a handler; the
        // element behind it is the body, so a click that misses the drawer while it
        // is open closes it (the scrim only receives pointer-events when open).
        onClick={(e) => {
          if (!drawer) return;
          if (!sidebarOpen && sidebarRevealed !== true) return;
          if ((e.target as HTMLElement).closest(".sidebar")) return;
          // The scrim covers the F-09 empty-state overlay too, so a click beside it
          // closes that as well — `setSidebarOpen` routes itself to the right flag.
          useUi.getState().setSidebarOpen(false);
        }}
      >
        {shell.sidebar && <Sidebar />}
        <main className="app__main">{hasTabs ? <EditorArea /> : <Welcome />}</main>
      </div>
      {shell.statusbar && <StatusBar />}
      <MobileFormatBar />
      <CommandPalette />
      <QuickOpen />
      <QuickFolder />
      <GotoLine />
      <GotoHeading />
      <DirtyDialog />
      <SettingsPanel />
      <Toasts />
    </div>
  );
}

/** gate so session persistence never writes before the restore attempt finished */
let sessionReady = false;

async function restoreSession(): Promise<void> {
  // FR-tab-04 (B61-2): the adapter decides whether *this* document survives; the
  // session lives in it, so that answer decides whether anything may be read or
  // written here at all. A document on its way to a reload would restore tabs the
  // navigation throws away and then persist an empty window over the real session
  // file — turning a lost file argument into lost tabs. Staying before the `try`
  // keeps `sessionReady` false, so `usePersistSession` never writes that snapshot;
  // the reloaded document does the restoring.
  await getNavGate().settled();
  if (!mayDrainOpens()) return;
  try {
    // FR-tab-04 (B61): the shell queue is drained before anything is restored, so a
    // file handed over by a second launch is already open (and remembered as the
    // external open) by the time this function decides which tab is active. Doing it
    // the other way round is the bug: restore finishes last and re-activates the
    // remembered tab, which looks exactly like the delivered file was lost.
    await drainFileOpenQueue();
    if (!useSettings.getState().settings.restoreSession) return;
    const raw = await bridge().readAppData("session.json");
    if (!raw) return;
    const s = JSON.parse(raw) as { openFiles?: string[]; active?: string | null; root?: string | null };
    const all = Array.isArray(s.openFiles) ? s.openFiles : [];
    // FR-file-03: a session saved with more tabs than the current cap restores
    // the *tail* of the list (the most recently opened ones), so the active tab
    // survives the trim instead of being the one that gets dropped.
    const cap = useSettings.getState().settings.maxTabs;
    const paths = all.length > cap ? all.slice(all.length - cap) : all;
    if (typeof s.root === "string" && s.root) {
      // FR-file-01: reopen the last workspace (tree + watcher come back with it)
      useWorkspace.getState().setRoot(s.root);
      await bridge().addRoot(s.root).catch(() => undefined);
    }
    for (const p of paths) await openFile(p, { forceReloadIfClean: true, touchRecent: false });
    // F-09: the first run after the recents store existed would otherwise show an empty
    // 「最近」 column although `session.json` already knows what the user works on.
    void seedRecentFromSession(paths);
    if (s.active) {
      // FR-tab-04 (B61): a second launch may have delivered a file while this
      // restore was in flight. An explicit external open outranks the remembered
      // active tab — otherwise `mditor other.md` would open the right tab and then
      // show a different one, which is indistinguishable from the file being lost.
      const ext = lastExternallyOpenedPath();
      const tab =
        (ext ? useTabs.getState().findByPath(ext) : null) ?? useTabs.getState().findByPath(s.active);
      if (tab) useTabs.getState().setActive(tab.id);
    }
  } catch {
    /* ignore corrupt session */
  } finally {
    sessionReady = true;
  }
}

export function __resetSessionGate(): void {
  sessionReady = false;
}

/**
 * FR-file-08: mirror the dirty state into the window title.
 * Subscribes to exactly the three pieces of tab state the title is built from,
 * so a cursor move never triggers a `setTitle` round trip to the host.
 */
function useWindowTitle(): void {
  const tabCount = useTabs((s) => s.tabs.length);
  const activeId = useTabs((s) => s.activeId);
  const dirtyTick = useTabs((s) => s.tabs.filter((t) => t.dirty).length);
  useEffect(() => {
    void pushWindowTitle();
  }, [tabCount, activeId, dirtyTick]);
}

export function usePersistSession(): void {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const rootPath = useWorkspace((s) => s.rootPath);
  const loaded = useSettings((s) => s.loaded);
  useEffect(() => {
    if (!loaded || !sessionReady) return; // never persist before the restore attempt finished
    const timer = setTimeout(() => {
      void writeSession(sessionSnapshot(tabs, activeId, rootPath));
    }, 400);
    return () => clearTimeout(timer);
  }, [tabs, activeId, rootPath, loaded]);
}
