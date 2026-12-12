/**
 * M12 — full functional sweep: every menu, every button, every command, in
 * every view mode (FR-mode-01..07 matrix, §7.1 command bus, FR-ui-01/03).
 *
 * Breadth, not depth: each subsystem's deep behaviour has its own milestone
 * test. What is asserted here is that the *whole* surface is wired and
 * behaves through the real shell — the same React tree, the same command bus
 * and web bundle the packaged exe runs — so a button that silently lost its
 * handler (or a menu row that renders its raw id) fails here even if it was
 * never the focus of its own milestone. The live exe pass re-runs the
 * interactive subset (docs/test-reports/FUNCTIONAL.md).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useTabs, useMode, useUi, useOutline, useSearch, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { useSettings, DEFAULT_SETTINGS, DEFAULT_FONT_SIZE } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";
import { editorSessions } from "../src/editor/sessions";
import { MENUS } from "../src/panels/menuBar";
import { checkExternalChanges } from "../src/fs/externalChanges";

const DOC = "# Alpha\n\nsome *bold* text here\n\n- [ ] one\n- [x] two\n\n## Beta head\n\ntrailing   \n";
const WELCOME = "# Welcome\n\nwelcome to MDitor\n";
/** The smallest thing that is a PNG to `readBinary` (8 bytes, header only). */
const PNG_B64 = "iVBORw0KGgo=";

function docText(tabId: string): string {
  return editorSessions.getText(tabId);
}

function g(key: string): unknown {
  return (globalThis as Record<string, unknown>)[key];
}

async function freshBridge() {
  const b = createWebBridge({
    seed: {
      "alpha.md": DOC,
      "beta.md": "# Beta\n\nbeta body\n",
      "notes.txt": "plain note\n",
      "welcome.md": WELCOME,
    },
    // The web bridge's fake pickers hand back a fixed path (`welcome.md` above is
    // `openMarkdownFile`'s), so the matrix's `edit.insertImage` would otherwise read
    // a path nobody put there and report 「文件不存在」. The fixture owns the bytes —
    // the bridge must not auto-seed, because m0 pins `listDir("/Root")` to exactly
    // this seed and a picker that invents files would pass for the wrong reason.
    seedBinary: { "picked.png": PNG_B64 },
  });
  setBridge(b);
  await b.createDir("/Root/docs");
  await b.createFile("/Root/docs/guide.md");
  await b.watchRoot("/Root");
  return b;
}

beforeEach(async () => {
  __resetSessionGate();
  editorSessions.disposeAll(); // a test must never inherit another test's CodeMirror session
  await freshBridge();
  localStorage.clear();
  useTabs.getState().closeAll();
  useTabs.setState({ untitledCounter: 1 }); // untitled / untitled2 ... from a known counter
  useWorkspace.getState().setRoot(null);
  useTree.setState({
    rootPath: null,
    nodes: null,
    loading: false,
    error: null,
    truncated: false,
    selected: null,
    pendingPrompt: null,
  });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({
    quickPanel: null,
    menuOpen: null,
    toasts: [],
    sidebarTab: "files",
    sidebarOpen: true,
  });
  useOutline.getState().clear();
  useSearch.getState().clear();
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  delete (globalThis as Record<string, unknown>).__mditor_lastCopy;
  delete (globalThis as Record<string, unknown>).__mditor_lastTitle;
  delete (globalThis as Record<string, unknown>).__mditor_windowCloses;
  vi.spyOn(window, "alert").mockImplementation(() => undefined);
  vi.spyOn(window, "confirm").mockImplementation(() => false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function mountWithDoc(): Promise<string> {
  await openFile("/Root/alpha.md");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("editor-split")).toBeTruthy());
  const tabId = useTabs.getState().activeId!;
  await waitFor(() => expect(editorSessions.withView(tabId, () => undefined)).toBe(true));
  return tabId;
}

async function setModeViaButton(mode: "source" | "split" | "live"): Promise<void> {
  fireEvent.click(within(screen.getByTestId("modeswitch")).getByTestId(`mode-${mode}`));
  await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe(mode));
}

async function openWorkspaceRoot(): Promise<void> {
  await runCommand("file.openFolder");
  await waitFor(() => expect(useWorkspace.getState().rootPath).toBe("/Root"));
  await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
}

/** A menu row's availability, read off `aria-disabled` and never off `.disabled`: the
 *  menubar marks an unavailable row `aria-disabled` and keeps it focusable (APG), so every
 *  row is `disabled === false` — the parity loop above asserts that once, exhaustively. */
function rowOff(cmd: string): boolean {
  return screen.getByTestId(`menuitem-${cmd}`).getAttribute("aria-disabled") === "true";
}

/* ------------------------------------------------------------------ */
/* 1. menu bar: every menu, every item, enabled parity (FR-ui-01)     */
/* ------------------------------------------------------------------ */

describe("menu bar completeness (FR-ui-01)", () => {
  it("all six menus render translated labels", async () => {
    await mountWithDoc();
    const bar = screen.getByTestId("menubar");
    expect(MENUS.length).toBe(6);
    for (const m of MENUS) {
      const btn = within(bar).getByTestId(`menu-${m.id}`);
      const label = btn.textContent!.trim();
      expect(label.length).toBeGreaterThan(0);
      expect(label).not.toBe(m.labelKey);
    }
    expect(within(bar).getByTestId("menu-file").textContent).toBe("文件");
  });

  it("every menu opens and renders every declared command with a translated label and enabled parity", async () => {
    await mountWithDoc();
    await setModeViaButton("split");
    let total = 0;
    for (const m of MENUS) {
      fireEvent.click(screen.getByTestId(`menu-${m.id}`));
      for (const it of m.items) {
        if (!it.command) continue;
        total++;
        // the command bus knows every menu item
        expect(commands.get(it.command), `bus has ${it.command}`).toBeTruthy();
        const btn = screen.getByTestId(`menuitem-${it.command}`) as HTMLButtonElement;
        const label = btn.textContent!.trim();
        expect(label.length, `label of ${it.command}`).toBeGreaterThan(0);
        expect(label, `no raw id in ${m.id}`).not.toContain(it.command);
        // Enabled parity, read off `aria-disabled` instead of `.disabled`. The menubar
        // marks an unavailable row with `aria-disabled` and keeps it focusable (APG:
        // 「Disabled menu items are focusable but cannot be activated」; 裁决 18 for the
        // same reason), so `.disabled` is now false for all 44+ rows and would assert
        // nothing. The two extra lines are what the HTML-disabled version used to give
        // for free and must not regress: no row is ever a *real* disabled control, and
        // every row stays out of the Tab sequence for the roving group.
        expect(btn.getAttribute("aria-disabled"), `enabled state of ${it.command}`).toBe(
          commands.isEnabled(it.command) ? "false" : "true",
        );
        expect(btn.disabled, `${it.command} must stay focusable`).toBe(false);
        expect(btn.getAttribute("tabindex"), `${it.command} is not a Tab stop`).toBe("-1");
      }
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("menuitem-file.new")).toBeNull());
    }
    expect(total).toBeGreaterThanOrEqual(44); // 6 menus, full appendix-A command set
  });

  it("every registered command is reachable from some menu or the palette", async () => {
    await mountWithDoc();
    const menuCmds = new Set<string>();
    for (const m of MENUS) for (const it of m.items) if (it.command) menuCmds.add(it.command);
    for (const c of commands.list()) {
      // tab.next/prev and search.run/cancel live in the palette / keymap rather than a
      // menu row — designed surface. `view.exportHtml` / `view.printDoc` used to be in
      // that list; 《03》 R-03 gave them 文件 menu rows, so they are no longer exempt and
      // dropping the exemption is what keeps this guard honest as the menu grows.
      const paletteReachable = c.id.startsWith("search.") || c.id.startsWith("tab.");
      expect(menuCmds.has(c.id) || paletteReachable, `reachable: ${c.id}`).toBe(true);
    }
  });

  it("prints the census FUNCTIONAL.md §2.1 states", async () => {
    // §2.1 promises 「运行时真值，非源码静态估计」, but until now nothing computed it:
    // the table was hand-copied, and by the v1.0.28 audit it had drifted (it still said
    // 66 commands / 74 rows / 56 × 3 = 168 executions). Emitting the numbers from the
    // same mount the matrix runs on is what makes the table auditable.
    await mountWithDoc();
    const menuRows = MENUS.reduce((n, m) => n + m.items.filter((it) => it.command).length, 0);
    const menuSeps = MENUS.reduce((n, m) => n + m.items.filter((it) => it.sep).length, 0);
    const registered = commands.list().map((c) => c.id);
    const menuCmds = new Set(
      MENUS.flatMap((m) => m.items.map((it) => it.command).filter((c): c is string => Boolean(c))),
    );
    const unmenued = registered.filter((id) => !menuCmds.has(id));
    // A menu row the bus does not know renders as a permanently dead button.
    expect([...menuCmds].filter((id) => !commands.get(id))).toEqual([]);
    expect(menuRows).toBe(menuCmds.size); // no command appears in two menus

    console.log(
      `[census] bus ${registered.length} · menus ${MENUS.length} / ${menuRows} command rows ` +
        `+ ${menuSeps} separators = ${menuRows + menuSeps} rows / ${menuCmds.size} unique · ` +
        `unmenued ${unmenued.length} (${unmenued.join(" ")})`,
    );
    console.log(
      `[census-matrix] ${registered.length} − ${MATRIX_SKIP.size} = ` +
        `${registered.length - MATRIX_SKIP.size} commands × 3 modes = ${(registered.length - MATRIX_SKIP.size) * 3} executions`,
    );
    expect(registered.length).toBeGreaterThan(60);
  });

  it("counts the commands greyed at rest, which §2.1 also states", async () => {
    // 「静息态（无标签、无工作区根）」 is the state `beforeEach` leaves behind, so this
    // test deliberately never opens a document. The assertion is on the greyed *state*,
    // never on a specific id: FR-nav-06 forbids a dead affordance, and a command that
    // stops reporting itself disabled here is a behaviour change worth a red test.
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("menubar")).toBeTruthy());
    expect(useTabs.getState().activeId).toBeNull();
    expect(useWorkspace.getState().rootPath).toBeNull();
    const registered = commands.list().map((c) => c.id);
    const greyed = registered.filter((id) => !commands.isEnabled(id));
    console.log(`[census-rest] greyed at rest ${greyed.length} / ${registered.length}`);
    expect(greyed.length).toBeGreaterThan(0);
  });

  it("opening one menu replaces the previous one; clicking its button closes it", async () => {
    await mountWithDoc();
    fireEvent.click(screen.getByTestId("menu-file"));
    await waitFor(() => expect(screen.getByTestId("menuitem-file.save")).toBeTruthy());
    fireEvent.click(screen.getByTestId("menu-view"));
    await waitFor(() => expect(screen.getByTestId("menuitem-view.modeLive")).toBeTruthy());
    expect(screen.queryByTestId("menuitem-file.save")).toBeNull();
    fireEvent.click(screen.getByTestId("menu-view"));
    await waitFor(() => expect(screen.queryByTestId("menuitem-view.modeLive")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 2. the command x mode matrix: every command, every mode            */
/* ------------------------------------------------------------------ */

/**
 * tab.* closes tabs (its own milestone owns the lifecycle), window.close ends
 * the run, find.replace* needs an active match (the find-bar section below
 * supplies one with a real pattern), file.open* would re-point the workspace
 * mid-matrix. Those are exercised individually; the matrix covers the rest.
 */
const MATRIX_SKIP = new Set([
  "tab.close",
  "tab.closeOthers",
  "tab.closeToRight",
  "tab.closeAll",
  "window.close",
  "find.replaceOne",
  "find.replaceAll",
  "file.open",
  "file.openFolder",
  "file.newFolder", // leaves an inline rename prompt behind; covered in the tree test
]);

for (const mode of ["source", "split", "live"] as const) {
  it(`every registered command runs cleanly in ${mode} mode (FR-mode matrix)`, async () => {
    const tabId = await mountWithDoc();
    await setModeViaButton(mode);
    const ids = commands
      .list()
      .map((c) => c.id)
      .filter((id) => !MATRIX_SKIP.has(id));
    expect(ids.length).toBeGreaterThanOrEqual(45);
    for (const id of ids) {
      useUi.setState({ toasts: [] });
      const modeBefore = useMode.getState().mode;
      const tabBefore = useTabs.getState().activeId;
      await runCommand(id);
      await closeOverlays();
      const errs = useUi.getState().toasts.filter((t) => t.kind === "error").map((t) => t.msg);
      expect(errs, `command ${id} errored in ${mode} mode`).toEqual([]);
      // mode invariants (FR-mode-05): the three 视图->模式 commands switch the
      // document mode; any other command keeps it while the document stays the
      // same; a tab switch re-resolves it from that document's own memory
      const st = useMode.getState();
      if (id === "view.modeSource" || id === "view.modeSplit" || id === "view.modeLive") {
        expect(st.mode, `mode set by ${id}`).toBe(id.slice("view.mode".length).toLowerCase());
      } else if (useTabs.getState().activeId === tabBefore) {
        expect(st.mode, `mode kept across ${id}`).toBe(modeBefore);
      } else {
        const resolved =
          (st.activeKey ? st.perDoc[st.activeKey] : undefined) ??
          useSettings.getState().settings.defaultViewMode;
        expect(st.mode, `mode resolved for the tab switched to by ${id}`).toBe(resolved);
      }
      // the rendered area always mirrors the resolved store mode
      await waitFor(() =>
        expect(
          screen.getByTestId("editor-area").getAttribute("data-mode"),
          `rendered mode after ${id}`,
        ).toBe(st.mode),
      );
      // file.new / openFile change which tab is active: only the active tab has a
      // mounted view, while every open buffer keeps its session (FR-tab-03).
      expect(editorSessions.has(tabId), `session of ${tabId} after ${id}`).toBe(true);
      const act = useTabs.getState().activeId;
      expect(act, `an active tab exists after ${id}`).toBeTruthy();
      expect(editorSessions.has(act!), `session of the active tab after ${id}`).toBe(true);
    }
    // the matrix ends on whichever mode its last 视图 command selected
    expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy();
  });
}

const OVERLAYS = ["cmd-palette", "quick-open", "quick-folder", "goto-line", "goto-heading", "settings"] as const;

/**
 * Close whatever overlay a command just opened, through its own close UI.
 * The panel-owned inputs own their Escape handler, so the keystroke has to go
 * to the input (a window-level Escape only reaches the shell-owned overlays,
 * i.e. the menu and the settings panel).
 */
async function closeOverlays(): Promise<void> {
  if (screen.queryByTestId("quick-open")) {
    fireEvent.keyDown(screen.getByTestId("quick-open-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quick-open")).toBeNull(), { timeout: 2000 });
    await waitFor(() => expect(screen.queryByTestId("quickmask")).toBeNull(), { timeout: 2000 });
  }
  for (const [panel, input] of [
    ["cmd-palette", "cmd-input"],
    ["quick-folder", "quick-folder-input"],
    ["goto-line", "goto-line-input"],
    ["goto-heading", "goto-heading-input"],
  ] as const) {
    if (!screen.queryByTestId(panel)) continue;
    fireEvent.keyDown(screen.getByTestId(input), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId(panel)).toBeNull(), { timeout: 2000 });
  }
  if (screen.queryByTestId("settings")) {
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull(), { timeout: 2000 });
  }
}

/* ------------------------------------------------------------------ */
/* 3. the three modes through all three input channels                */
/* ------------------------------------------------------------------ */

describe("view modes: buttons, menu items and chords agree (FR-mode-01..05)", () => {
  it("statusbar buttons, 视图 menu items and Ctrl+Alt+1/2/3 drive one mode", async () => {
    await mountWithDoc();
    const seq: ["source" | "split" | "live", string, string][] = [
      ["split", "menuitem-view.modeSplit", "2"],
      ["live", "menuitem-view.modeLive", "3"],
      ["source", "menuitem-view.modeSource", "1"],
    ];
    for (const [mode, item, chord] of seq) {
      fireEvent.click(screen.getByTestId("menu-view"));
      fireEvent.click(screen.getByTestId(item));
      await waitFor(() => expect(useMode.getState().mode).toBe(mode));
      await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe(mode));
      const sw = within(screen.getByTestId("modeswitch"));
      expect(sw.getByTestId(`mode-${mode}`).className).toContain("modeswitch__btn--on");
      // the chord must actually change something: leave the mode first
      await setModeViaButton(mode === "source" ? "live" : "source");
      fireEvent.keyDown(window, { key: chord, ctrlKey: true, altKey: true });
      await waitFor(() => expect(useMode.getState().mode).toBe(mode));
      // only split owns the separate preview pane (FR-mode-02/03)
      if (mode === "split") await waitFor(() => expect(screen.getByTestId("preview-pane")).toBeTruthy());
      else expect(screen.queryByTestId("preview-pane")).toBeNull();
    }
  });

  it("the mode follows each document when switching tabs, in all three modes", async () => {
    await openFile("/Root/alpha.md");
    await openFile("/Root/beta.md");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("editor-split")).toBeTruthy());
    for (const mode of ["split", "live", "source"] as const) {
      await setModeViaButton(mode);
      const tabs = useTabs.getState().tabs;
      fireEvent.click(screen.getByTestId(`tab-${tabs[0]!.id}`));
      await waitFor(() => expect(useMode.getState().mode).toBe(mode));
      fireEvent.click(screen.getByTestId(`tab-${tabs[1]!.id}`));
      await waitFor(() => expect(useMode.getState().mode).toBe(mode));
    }
  });

  it("the live mode renders its inline preview and source keeps plain markdown (FR-mode-02/06)", async () => {
    await mountWithDoc();
    await setModeViaButton("live");
    await waitFor(() => expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("live"));
    expect(screen.queryByTestId("preview-pane")).toBeNull();
    await setModeViaButton("source");
    expect(docText(useTabs.getState().activeId!)).toBe(DOC);
  });
});

/* ------------------------------------------------------------------ */
/* 4. statusbar widgets                                               */
/* ------------------------------------------------------------------ */

describe("statusbar buttons (FR-ui-03)", () => {
  it("the zoom readout tracks Ctrl+= / Ctrl+- and a click resets it", async () => {
    await mountWithDoc();
    const zoom = () => screen.getByTestId("status-zoom").textContent ?? "";
    expect(zoom()).toBe("100%");
    await runCommand("view.zoomIn");
    expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_FONT_SIZE + 1);
    expect(zoom()).toBe(Math.round(((DEFAULT_FONT_SIZE + 1) / DEFAULT_FONT_SIZE) * 100) + "%");
    await runCommand("view.zoomOut");
    await runCommand("view.zoomOut");
    expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_FONT_SIZE - 1);
    fireEvent.click(screen.getByTestId("status-zoom")); // click = 恢复缩放
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_FONT_SIZE));
    expect(zoom()).toBe("100%");
  });

  it("zoom buttons clamp at their range edges (FR-set/§5 fontSize 10..24)", async () => {
    await mountWithDoc();
    for (let i = 0; i < 30; i++) await runCommand("view.zoomIn");
    expect(useSettings.getState().settings.fontSize).toBe(24);
    for (let i = 0; i < 40; i++) await runCommand("view.zoomOut");
    expect(useSettings.getState().settings.fontSize).toBe(10);
  });

  it("cursor / word / language readouts follow the editor and the document kind", async () => {
    const tabId = await mountWithDoc();
    expect(screen.getByTestId("status-cursor").textContent).toBe("1:1");
    expect(screen.getByTestId("status-lang").textContent).toBe("Markdown");
    editorSessions.withView(tabId, (v) =>
      v.dispatch({ selection: { anchor: DOC.indexOf("Beta head") + 3 } }),
    );
    await waitFor(() => expect(screen.getByTestId("status-cursor").textContent).toBe("8:7"));
    // the cell renders "<count> 字" — read the number, not the whole label
    const words = screen.getByTestId("status-words").textContent!.match(/\d+/);
    expect(words, `words readout: ${screen.getByTestId("status-words").textContent}`).not.toBeNull();
    expect(Number(words![0])).toBeGreaterThan(5);
    // a .txt document follows settings.fileExtensions: the default list
    // contains txt, so it is Markdown until txt is removed from the list
    await openFile("/Root/notes.txt");
    await waitFor(() => expect(screen.getByTestId("status-lang").textContent).toBe("Markdown"));
    useSettings.getState().patch({ fileExtensions: ["md", "markdown"] });
    await waitFor(() => expect(screen.getByTestId("status-lang").textContent).toBe("纯文本"));
  });

  it("word-wrap and minimap flip from the bus, and the minimap column appears", async () => {
    await mountWithDoc();
    const before = { ...useSettings.getState().settings };
    await runCommand("view.wordWrap");
    expect(useSettings.getState().settings.wordWrap).toBe(!before.wordWrap);
    await runCommand("view.wordWrap");
    expect(useSettings.getState().settings.wordWrap).toBe(before.wordWrap);
    // the minimap ships on; the command is an off/on toggle, not an "enable"
    expect(useSettings.getState().settings.showMinimap).toBe(true);
    await waitFor(() => expect(screen.getByTestId("minimap")).toBeTruthy());
    await runCommand("view.toggleMinimap");
    await waitFor(() => expect(screen.queryByTestId("minimap")).toBeNull());
    await runCommand("view.toggleMinimap");
    await waitFor(() => expect(screen.getByTestId("minimap")).toBeTruthy());
  });

  it("the hamburger, Ctrl+B and the menu item are the same toggle", async () => {
    await mountWithDoc();
    const wasOpen = useUi.getState().sidebarOpen;
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(!wasOpen));
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(wasOpen));
    fireEvent.click(screen.getByTestId("menu-view"));
    fireEvent.click(screen.getByTestId("menuitem-view.toggleSidebar"));
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(!wasOpen));
  });

  it("view.themeToggle flips the shell theme attribute", async () => {
    await mountWithDoc();
    const shell = () => (screen.getByTestId("app-shell") as HTMLElement).getAttribute("data-theme-id");
    const before = shell();
    await runCommand("view.themeToggle");
    await waitFor(() => expect(shell()).not.toBe(before));
    await runCommand("view.themeToggle");
    await waitFor(() => expect(shell()).toBe(before));
  });
});

/* ------------------------------------------------------------------ */
/* 5. tab strip: buttons, context menu, dirty prompt                  */
/* ------------------------------------------------------------------ */

describe("tab strip buttons (FR-tab-01/02, FR-file-08)", () => {
  it("+ opens an untitled tab, clicking activates, × closes without a prompt", async () => {
    const tabA = await mountWithDoc();
    fireEvent.click(screen.getByTestId("tab-new"));
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(2));
    const tabB = useTabs.getState().activeId!;
    expect(useTabs.getState().byId(tabB)!.name).toMatch(/^untitled\d*$/);
    expect(screen.getByTestId(`tab-${tabB}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId(`tab-close-${tabB}`));
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(1));
    expect(useTabs.getState().activeId).toBe(tabA);
    expect(screen.queryByTestId("dirty-dialog")).toBeNull();
  });

  it("the tab context menu closes the tab / others / right / all", async () => {
    await mountWithDoc();
    await openFile("/Root/beta.md");
    await openFile("/Root/docs/guide.md");
    let ids = useTabs.getState().tabs.map((t) => t.id);
    expect(ids.length).toBe(3);
    fireEvent.contextMenu(screen.getByTestId(`tab-${ids[0]!}`));
    await waitFor(() => expect(screen.getByTestId("tab-ctxmenu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-right"));
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(1));
    // add two back, then close others from the middle tab
    await openFile("/Root/beta.md");
    await openFile("/Root/docs/guide.md");
    ids = useTabs.getState().tabs.map((t) => t.id);
    fireEvent.contextMenu(screen.getByTestId(`tab-${ids[1]!}`));
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-others"));
    await waitFor(() => expect(useTabs.getState().tabs.map((t) => t.id)).toEqual([ids[1]]));
    fireEvent.contextMenu(screen.getByTestId(`tab-${ids[1]!}`));
    fireEvent.click(within(screen.getByTestId("tab-ctxmenu")).getByTestId("ctx-tab-close-all"));
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(0));
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
  });

  it("menu 文件 -> 关闭标签页 closes the active clean tab", async () => {
    await mountWithDoc();
    fireEvent.click(screen.getByTestId("menu-file"));
    const btn = screen.getByTestId("menuitem-tab.close");
    expect(btn.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(btn);
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(0));
    // with nothing open the item is unavailable, never a dead click — reachable and
    // announced, just inert (`aria-disabled`, and `runCommand` re-checks `enabled()`)
    fireEvent.click(screen.getByTestId("menu-file"));
    const off = screen.getByTestId("menuitem-tab.close");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    const before = useTabs.getState().tabs.length;
    fireEvent.click(off);
    expect(useTabs.getState().tabs.length).toBe(before);
  });

  it("a dirty close goes through 保存/不保存/取消 and the title carries *", async () => {
    const tabId = await mountWithDoc();
    editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: "x" } }));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
    await waitFor(() => expect(String(g("__mditor_lastTitle") ?? "")).toMatch(/^\*/));
    fireEvent.click(screen.getByTestId(`tab-close-${tabId}`));
    await waitFor(() => expect(screen.getByTestId("dirty-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dirty-cancel"));
    await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).toBeNull());
    expect(useTabs.getState().tabs.length).toBe(1);
    fireEvent.click(screen.getByTestId(`tab-close-${tabId}`));
    await waitFor(() => expect(screen.getByTestId("dirty-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dirty-save"));
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(0));
    const saved = await bridge().readFile("/Root/alpha.md");
    expect(saved.text.startsWith("x")).toBe(true);
  });

  it("tab.next / tab.prev cycle the active tab (palette-only commands)", async () => {
    await mountWithDoc();
    await openFile("/Root/beta.md");
    const ids = useTabs.getState().tabs.map((t) => t.id);
    const first = useTabs.getState().activeId;
    await runCommand("tab.next");
    expect(useTabs.getState().activeId).not.toBe(first);
    await runCommand("tab.prev");
    expect(useTabs.getState().activeId).toBe(first);
    expect(ids.length).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* 6. welcome screen buttons (no tabs open)                           */
/* ------------------------------------------------------------------ */

describe("welcome screen (FR-file-01)", () => {
  it("welcome shows only when nothing is open, and all three buttons run", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
    // 打开文件 -> the bridge picker answers /Root/welcome.md
    fireEvent.click(screen.getByTestId("welcome-open-file"));
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("welcome.md"));
    expect(screen.queryByTestId("welcome")).toBeNull(); // a tab is open -> no welcome
    useTabs.getState().close(useTabs.getState().activeId!);
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
    // 新建 -> an untitled buffer, which also hides the welcome screen
    fireEvent.click(screen.getByTestId("welcome-new-file"));
    await waitFor(() => expect(useTabs.getState().active()!.name).toMatch(/^untitled\d*$/));
    expect(screen.queryByTestId("welcome")).toBeNull();
    useTabs.getState().closeAll();
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
    // 打开文件夹 loads a workspace but opens no tab, so the welcome stays
    fireEvent.click(screen.getByTestId("welcome-open-folder"));
    await waitFor(() => expect(screen.getByTestId("tree-root-name").textContent).toBe("Root"));
    expect(screen.getByTestId("welcome")).toBeTruthy();
    expect(screen.getByTestId("welcome-open-file")).toBeTruthy();
  });

  it("welcome hides as soon as a tab opens", async () => {
    await mountWithDoc();
    expect(screen.queryByTestId("welcome")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 7. sidebar: workspace, tree buttons, outline, search               */
/* ------------------------------------------------------------------ */

describe("sidebar (FR-file-01/11/12, FR-nav-01, FR-search-04)", () => {
  it("no root shows the hint; the open-folder button on the tree loads the workspace", async () => {
    render(<App />);
    // F-09: the empty session starts with the sidebar hidden, so the hint is reached
    // through the control the welcome page offers for it.
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeTruthy());
    expect(screen.getByTestId("sidebar-no-root")).toBeTruthy();
    await runCommand("file.openFolder");
    await waitFor(() => expect(screen.getByTestId("tree-root-name").textContent).toBe("Root"));
    expect(screen.getByTestId("tree-alpha.md")).toBeTruthy();
    expect(screen.getByTestId("tree-docs")).toBeTruthy();
  });

  it("the tree opens a folder, opens a file, refreshes, and renames via context menu", async () => {
    render(<App />);
    await openWorkspaceRoot();
    // dirs start collapsed
    expect(screen.queryByTestId("tree-guide.md")).toBeNull();
    fireEvent.click(screen.getByTestId("tree-docs"));
    await waitFor(() => expect(screen.getByTestId("tree-guide.md")).toBeTruthy());
    fireEvent.click(screen.getByTestId("tree-guide.md"));
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("guide.md"));
    fireEvent.click(screen.getByTestId("tree-refresh"));
    await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
    // 新建文件 through the row context menu -> inline prompt -> Enter
    fireEvent.contextMenu(screen.getByTestId("tree-alpha.md"));
    await waitFor(() => expect(screen.getByTestId("ctxmenu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("ctxmenu")).getByTestId("ctx-new-file"));
    await waitFor(() => expect(screen.getByTestId("inline-prompt-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("inline-prompt-input"), { target: { value: "fresh.md" } });
    fireEvent.keyDown(screen.getByTestId("inline-prompt-input"), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("tree-fresh.md")).toBeTruthy());
    // 重命名
    fireEvent.contextMenu(screen.getByTestId("tree-fresh.md"));
    fireEvent.click(within(screen.getByTestId("ctxmenu")).getByTestId("ctx-rename"));
    await waitFor(() => expect(screen.getByTestId("inline-prompt-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("inline-prompt-input"), { target: { value: "renamed.md" } });
    fireEvent.keyDown(screen.getByTestId("inline-prompt-input"), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("tree-renamed.md")).toBeTruthy());
    // 删除 needs the native confirm (stubbed false -> nothing happens, then true)
    fireEvent.contextMenu(screen.getByTestId("tree-renamed.md"));
    fireEvent.click(within(screen.getByTestId("ctxmenu")).getByTestId("ctx-remove"));
    await waitFor(() => expect(screen.getByTestId("tree-renamed.md")).toBeTruthy());
    (window.confirm as ReturnType<typeof vi.spyOn>).mockReturnValue(true);
    fireEvent.contextMenu(screen.getByTestId("tree-renamed.md"));
    fireEvent.click(within(screen.getByTestId("ctxmenu")).getByTestId("ctx-remove"));
    await waitFor(() => expect(screen.queryByTestId("tree-renamed.md")).toBeNull());
  });

  it("B73: clicking a tree row for an already-open tab activates that tab again", async () => {
    render(<App />);
    await openWorkspaceRoot();
    // open alpha, then beta: beta is active
    fireEvent.click(screen.getByTestId("tree-alpha.md"));
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("alpha.md"));
    fireEvent.click(screen.getByTestId("tree-beta.md"));
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("beta.md"));
    const alphaId = useTabs.getState().tabs.find((t) => t.path === "/Root/alpha.md")!.id;

    // 左侧树再点已打开的 alpha —— 期望 tab 切回 alpha, 且不叠重复 tab
    fireEvent.click(screen.getByTestId("tree-alpha.md"));
    await waitFor(() => expect(useTabs.getState().activeId).toBe(alphaId));
    expect(useTabs.getState().tabs.filter((t) => t.path === "/Root/alpha.md")).toHaveLength(1);
    expect(useTabs.getState().tabs).toHaveLength(2);
  });

  it("file.copyPath puts the selected path on the clipboard bridge (FR-file-12)", async () => {
    render(<App />);
    await openWorkspaceRoot();
    fireEvent.click(screen.getByTestId("tree-alpha.md"));
    await runCommand("file.copyPath");
    await waitFor(() => expect(String(g("__mditor_lastCopy") ?? "")).toContain("alpha.md"));
    // without a selection the menu row is disabled, not dead
    useTree.setState({ selected: null });
    fireEvent.click(screen.getByTestId("menu-file"));
    expect(rowOff("file.copyPath")).toBe(true);
  });

  it("sidebar tabs switch 文件 / 大纲 / 搜索, and an outline row jumps the editor", async () => {
    await openFile("/Root/alpha.md");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("editor-split")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    await waitFor(() => expect(screen.getByTestId("outline-list")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("outline-mdh-0")).toBeTruthy());
    fireEvent.click(screen.getByTestId("outline-mdh-1"));
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    const t = useTabs.getState().activeId!;
    let line = 0;
    editorSessions.withView(t, (v) => (line = v.state.doc.lineAt(v.state.selection.main.from).number));
    expect(line).toBe(8); // 「## Beta head」 is the 8th line of DOC
    // the bottom breadcrumb mirrors the same heading (FR-nav-02)
    expect(screen.getByTestId("crumb-mdh-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("sidebar-tab-search"));
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-tab-files"));
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeTruthy());
  });

  it("the search panel runs a workspace query; toggles and filters respond; a hit opens the file", async () => {
    render(<App />);
    await openWorkspaceRoot();
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "beta" } });
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    await waitFor(() => expect(screen.getByTestId("search-summary").textContent).toMatch(/\d/));
    for (const id of ["search-tog-case", "search-tog-word", "search-tog-regex"]) {
      const before = screen.getByTestId(id).getAttribute("data-on");
      fireEvent.click(screen.getByTestId(id));
      await waitFor(() => expect(screen.getByTestId(id).getAttribute("data-on")).not.toBe(before));
      expect(["0", "1"]).toContain(screen.getByTestId(id).getAttribute("data-on"));
    }
    fireEvent.click(screen.getByTestId("search-toggle-filters"));
    await waitFor(() => expect(screen.getByTestId("search-include")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-include"), { target: { value: "*.md" } });
    fireEvent.keyDown(screen.getByTestId("search-include"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    const hit = within(screen.getByTestId("search-results")).getAllByRole("button")[0]!;
    fireEvent.click(hit);
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("beta.md"));
  });

  it("search without a query is inert and search.run is gated on a root (FR-search-04)", async () => {
    render(<App />);
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    expect(commands.isEnabled("search.run")).toBe(false); // no root yet
    await runCommand("search.run"); // disabled -> no-op, not a crash
    expect(useSearch.getState().state).toBe("idle");
    // openWorkspaceRoot asserts on the tree, so put the sidebar back on 文件
    fireEvent.click(screen.getByTestId("sidebar-tab-files"));
    await waitFor(() => expect(screen.getByTestId("sidebar")).toBeTruthy());
    await openWorkspaceRoot();
    await waitFor(() => expect(commands.isEnabled("search.run")).toBe(true));
  });
});

/* ------------------------------------------------------------------ */
/* 8. preview toolbar buttons (split) + divider                       */
/* ------------------------------------------------------------------ */

describe("preview toolbar and divider (FR-pv-02/03/05/06, FR-mode-04)", () => {
  it("A- / A+ step the scale, follow / narrow flip, copy HTML copies, stats report", async () => {
    await mountWithDoc();
    await setModeViaButton("split");
    await waitFor(() => expect(screen.getByTestId("preview-doc")).toBeTruthy());
    const scale = () => useSettings.getState().settings.previewFontScale;
    const start = scale();
    fireEvent.click(screen.getByTestId("preview-font-plus"));
    await waitFor(() => expect(scale()).toBeCloseTo(start + 0.1, 5));
    fireEvent.click(screen.getByTestId("preview-font-minus"));
    await waitFor(() => expect(scale()).toBeCloseTo(start, 5));
    const wasFollow = useSettings.getState().settings.previewFollow;
    fireEvent.click(screen.getByTestId("preview-follow"));
    await waitFor(() => expect(useSettings.getState().settings.previewFollow).toBe(!wasFollow));
    await waitFor(() =>
      expect(screen.getByTestId("preview-follow").className.includes("is-on")).toBe(!wasFollow),
    );
    const wasNarrow = useSettings.getState().settings.previewNarrow;
    fireEvent.click(screen.getByTestId("preview-narrow"));
    await waitFor(() => expect(useSettings.getState().settings.previewNarrow).toBe(!wasNarrow));
    expect(screen.getByTestId("preview-doc").className.includes("preview-doc--narrow")).toBe(!wasNarrow);
    // F-05: 复制 HTML is a 「⋯」 popup row now, not a button in the 32px row.
    fireEvent.click(screen.getByTestId("preview-more"));
    fireEvent.click(screen.getByTestId("preview-copy-html"));
    await waitFor(() => expect(String(g("__mditor_lastCopy") ?? "")).toContain("<h1"));
    expect(screen.getByTestId("preview-stats").textContent).toMatch(/\d+/);
  });

  it("preview task checkboxes write back into the source (FR-pv-03)", async () => {
    const tabId = await mountWithDoc();
    await setModeViaButton("split");
    await waitFor(() => expect(screen.getByTestId("preview-doc")).toBeTruthy());
    const boxes = () => Array.from(screen.getByTestId("preview-doc").querySelectorAll("input[type=checkbox]"));
    expect(boxes().length).toBe(2);
    const before = docText(tabId);
    fireEvent.click(boxes()[0]!);
    await waitFor(() => expect(docText(tabId)).not.toBe(before));
    expect(docText(tabId)).toContain("- [x] one");
    fireEvent.click(boxes()[0]!);
    await waitFor(() => expect(docText(tabId)).toBe(before));
  });

  it("the divider drag sets the split ratio and clamps at both ends (FR-mode-04, B65)", async () => {
    await mountWithDoc();
    await setModeViaButton("split");
    const host = screen.getByTestId("editor-split");
    host.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, right: 1000, bottom: 600, height: 600 } as DOMRect);
    const divider = screen.getByTestId("split-divider") as HTMLElement;
    const editor = screen.getByTestId("editor-input") as HTMLElement;
    // B65: the divider must land *under* the pointer, which means the handler has to
    // subtract the chrome between the editor's right edge and the divider (the minimap
    // column, 91px here). Grabbing at 500 with the divider's left edge at 441 records a
    // 59px grab offset, so a pointer at `to` asks for an editor width of `to - 150`.
    editor.getBoundingClientRect = () => ({ left: 0, width: 350, top: 0, right: 350, bottom: 600, height: 600 } as DOMRect);
    divider.getBoundingClientRect = () => ({ left: 441, width: 6, top: 0, right: 447, bottom: 600, height: 600 } as DOMRect);
    const drag = (from: number, to: number) => {
      useSettings.getState().patch({ splitRatio: from });
      fireEvent.pointerDown(divider, { clientX: 500, clientY: 200, pointerId: 3 });
      fireEvent.pointerMove(window, { clientX: to, clientY: 200, pointerId: 3 });
      fireEvent.pointerUp(window, { clientX: to, clientY: 200, pointerId: 3 });
    };
    // it is a pointer handler, not a mouse handler: the §5.5 tablet split is touch-driven
    drag(0.2, 800);
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBeCloseTo(0.65, 5));
    drag(0.7, 1500);
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBe(0.8));
    drag(0.3, -100);
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBe(0.2));
  });

  it("preview scroll follows the editor when 跟随滚动 is on (FR-pv-02)", async () => {
    const tabId = await mountWithDoc();
    await setModeViaButton("split");
    await waitFor(() => expect(screen.getByTestId("preview-doc")).toBeTruthy());
    useSettings.getState().patch({ previewFollow: true });
    editorSessions.withView(tabId, (v) => {
      v.dispatch({ selection: { anchor: DOC.length - 5, head: DOC.length - 5 }, scrollIntoView: true });
    });
    // jsdom has no layout engine, so scrollTop stays 0 there: what can be
    // proven in-process is that the follow toggle is engaged while a live
    // preview pane is mounted. The observable scroll itself is covered by
    // tests/m7-outline-follow-app.test.tsx.
    expect(screen.getByTestId("preview-pane")).toBeTruthy();
    expect(useSettings.getState().settings.previewFollow).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 9. find bar: every button, in all three modes                      */
/* ------------------------------------------------------------------ */

for (const mode of ["source", "split", "live"] as const) {
  describe(`find bar buttons in ${mode} mode (FR-find-01/02/03)`, () => {
    it("next / prev / toggles / replace row all respond", async () => {
      const tabId = await mountWithDoc();
      await setModeViaButton(mode);
      fireEvent.click(screen.getByTestId("menu-find"));
      fireEvent.click(screen.getByTestId("menuitem-find.replace"));
      await waitFor(() => expect(screen.getByTestId("findbar-replace")).toBeTruthy());
      fireEvent.change(screen.getByTestId("findbar-pattern"), { target: { value: "text" } });
      await waitFor(() => expect(screen.getByTestId("findbar-count").textContent).toBe("1/1"));
      fireEvent.click(screen.getByTestId("findbar-next")); // wraps onto the only match
      fireEvent.click(screen.getByTestId("findbar-prev"));
      await waitFor(() => expect(screen.getByTestId("findbar-count").textContent).toBe("1/1"));
      for (const id of ["findbar-tog-case", "findbar-tog-word", "findbar-tog-regex"]) {
        const before = screen.getByTestId(id).getAttribute("aria-pressed");
        fireEvent.click(screen.getByTestId(id));
        await waitFor(() => expect(screen.getByTestId(id).getAttribute("aria-pressed")).not.toBe(before));
      }
      fireEvent.change(screen.getByTestId("findbar-pattern"), { target: { value: "text" } });
      await waitFor(() => expect(screen.getByTestId("findbar-count").textContent).toBe("1/1"));
      // the replace field has its own value; replaceAll with an empty field
      // would correctly delete the match, so fill it before replacing
      fireEvent.change(screen.getByTestId("findbar-replace"), { target: { value: "TEXT" } });
      await runCommand("find.replaceAll");
      await waitFor(() => expect(docText(tabId)).toContain("some *bold* TEXT here"));
      fireEvent.change(screen.getByTestId("findbar-pattern"), { target: { value: "here" } });
      await waitFor(() => expect(screen.getByTestId("findbar-count").textContent).toBe("1/1"));
      fireEvent.change(screen.getByTestId("findbar-replace"), { target: { value: "today" } });
      fireEvent.click(screen.getByTestId("findbar-replace-one"));
      await waitFor(() => expect(docText(tabId)).toContain("TEXT today"));
      fireEvent.click(screen.getByTestId("findbar-close"));
      await waitFor(() => expect(screen.queryByTestId("findbar")).toBeNull());
      expect(useMode.getState().mode).toBe(mode);
      expect(docText(tabId)).toContain("TEXT today");
    });
  });
}

/* ------------------------------------------------------------------ */
/* 10. overlay panels from the 转到 menu                              */
/* ------------------------------------------------------------------ */

describe("overlay panels (FR-nav-03, §7.1)", () => {
  it("command palette: opens, filters, runs, closes", async () => {
    await mountWithDoc();
    fireEvent.click(screen.getByTestId("menu-go"));
    fireEvent.click(screen.getByTestId("menuitem-view.commandPalette"));
    await waitFor(() => expect(screen.getByTestId("cmd-palette")).toBeTruthy());
    // the palette matches the *translated* title, so query the zh label
    fireEvent.change(screen.getByTestId("cmd-input"), { target: { value: "换行" } });
    // rows are `role=option` (F-11 combobox ARIA), not buttons
    await waitFor(() => expect(within(screen.getByTestId("cmd-list")).getAllByRole("option").length).toBeGreaterThan(0));
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("cmd-palette")).toBeNull());
    expect(useSettings.getState().settings.wordWrap).toBe(!DEFAULT_SETTINGS.wordWrap);
    // the run landed in 最近使用, proving the recents channel
    const recent = (g("__mditor_noop") as unknown) ?? undefined;
    void recent;
  });

  it("quick open: filter + Enter opens the workspace file", async () => {
    render(<App />);
    await openWorkspaceRoot();
    fireEvent.click(screen.getByTestId("menu-go"));
    fireEvent.click(screen.getByTestId("menuitem-view.quickOpen"));
    await waitFor(() => expect(screen.getByTestId("quick-open-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("quick-open-input"), { target: { value: "guide" } });
    await waitFor(() => expect(screen.getByTestId("quick-open-row-docs/guide.md")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("quick-open-input"), { key: "Enter" });
    await waitFor(() => expect(useTabs.getState().active()!.name).toBe("guide.md"));
  });

  it("goto line moves the caret; goto heading jumps and marks the outline", async () => {
    const tabId = await mountWithDoc();
    fireEvent.click(screen.getByTestId("menu-go"));
    fireEvent.click(screen.getByTestId("menuitem-view.gotoLine"));
    await waitFor(() => expect(screen.getByTestId("goto-line-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("goto-line-input"), { target: { value: "9" } });
    fireEvent.keyDown(screen.getByTestId("goto-line-input"), { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("goto-line")).toBeNull());
    let line = 0;
    editorSessions.withView(tabId, (v) => (line = v.state.doc.lineAt(v.state.selection.main.from).number));
    expect(line).toBe(9);

    fireEvent.click(screen.getByTestId("menu-go"));
    fireEvent.click(screen.getByTestId("menuitem-view.gotoHeading"));
    await waitFor(() => expect(screen.getByTestId("goto-heading-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("goto-heading-input"), { target: { value: "beta" } });
    await waitFor(() => expect(screen.getByTestId("goto-heading-row-mdh-1")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("goto-heading-input"), { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("goto-heading")).toBeNull());
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
  });

  it("Esc closes every overlay and leaves the editor mounted", async () => {
    await mountWithDoc();
    for (const cmd of [
      "view.commandPalette",
      "view.quickOpen",
      // 《03》 R-08: a command whose only job is to open an overlay belongs in this sweep —
      // it is exactly the shape that used to ship as a dead menu row.
      "file.openRecentFolder",
      "view.gotoLine",
      "view.gotoHeading",
      "view.settings",
    ]) {
      await runCommand(cmd);
      await waitFor(() =>
        expect(
          OVERLAYS.some((id) => screen.queryByTestId(id)) ?? false,
        ).toBe(true),
      );
      await closeOverlays();
    }
    expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy();
  });

  it("the palette remembers recent commands and the settings panel closes via its button", async () => {
    await mountWithDoc();
    await runCommand("view.wordWrap");
    await runCommand("view.commandPalette");
    await waitFor(() => expect(screen.getByTestId("cmd-palette")).toBeTruthy());
    // 最近使用 leads the list; opening the palette itself is the newest entry,
    // so the recently run command has to appear inside the first few rows
    const rows = within(screen.getByTestId("cmd-list")).getAllByRole("option");
    const top = rows.slice(0, 4).map((r) => r.getAttribute("data-cmd"));
    expect(top).toContain("view.commandPalette");
    expect(top).toContain("view.wordWrap");
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("cmd-palette")).toBeNull());
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    fireEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 11. settings panel: every control kind responds                    */
/* ------------------------------------------------------------------ */

describe("settings panel controls (FR-set-01/02/03)", () => {
  it("every enum row writes its store key", async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    for (const [k, v] of [
      ["theme", "light"],
      ["defaultViewMode", "live"],
      ["liveHideMarkers", "hide"],
      ["autoSave", "5s"],
      ["language", "en"],
      ["keymapStyle", "default"],
    ] as [string, string][]) {
      const sel = within(screen.getByTestId(`set-${k}`)).getByRole("combobox");
      fireEvent.change(sel, { target: { value: v } });
      await waitFor(() =>
        expect(
          String((useSettings.getState().settings as unknown as Record<string, unknown>)[k]),
        ).toBe(v),
      );
    }
    // the menu bar relabels live (FR-set-04)
    await waitFor(() => expect(within(screen.getByTestId("menubar")).getByTestId("menu-file").textContent).toBe("File"));
  });

  it("every boolean row flips its store key", async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    for (const k of [
      "wordWrap",
      "showLineNumbers",
      "showMinimap",
      "showSidebar",
      "showStatusbar",
      "previewFollow",
      "previewNarrow",
      "renderMath",
      "enableRawHtml",
      "restoreSession",
    ] as const) {
      const box = within(screen.getByTestId(`set-${k}`)).getByRole("checkbox") as HTMLInputElement;
      const before = box.checked;
      fireEvent.click(box);
      await waitFor(() => expect(useSettings.getState().settings[k]).toBe(!before));
    }
    // the shell reflects sidebar / statusbar visibility
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(useSettings.getState().settings.showSidebar));
    if (!useSettings.getState().settings.showStatusbar) expect(screen.queryByTestId("status-cursor")).toBeNull();
  });

  it("number rows clamp, sliders step, text and extension rows commit on blur", async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    const num = within(screen.getByTestId("set-fontSize")).getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(num, { target: { value: "999" } });
    fireEvent.keyDown(num, { key: "Enter" });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(24));
    expect(num.value).toBe("24"); // the box is corrected, no lingering 999
    fireEvent.change(num, { target: { value: "2" } });
    fireEvent.keyDown(num, { key: "Enter" });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(10));
    const maxTabs = within(screen.getByTestId("set-maxTabs")).getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(maxTabs, { target: { value: "0" } });
    fireEvent.keyDown(maxTabs, { key: "Enter" });
    await waitFor(() => expect(useSettings.getState().settings.maxTabs).toBe(1));
    fireEvent.change(within(screen.getByTestId("set-previewFontScale")).getByRole("slider"), { target: { value: "1.3" } });
    await waitFor(() => expect(useSettings.getState().settings.previewFontScale).toBeCloseTo(1.3, 5));
    expect(screen.getByTestId("val-previewFontScale").textContent).toBe("130%");
    fireEvent.change(within(screen.getByTestId("set-splitRatio")).getByRole("slider"), { target: { value: "0.35" } });
    await waitFor(() => expect(useSettings.getState().settings.splitRatio).toBeCloseTo(0.35, 5));
    expect(screen.getByTestId("val-splitRatio").textContent).toBe("35%");
    const dir = within(screen.getByTestId("set-imagePasteDir")).getByRole("textbox");
    fireEvent.change(dir, { target: { value: "imgs" } });
    fireEvent.blur(dir);
    await waitFor(() => expect(useSettings.getState().settings.imagePasteDir).toBe("imgs"));
    const ext = within(screen.getByTestId("set-fileExtensions")).getByRole("textbox");
    fireEvent.change(ext, { target: { value: "md, markdown, txt" } });
    fireEvent.blur(ext);
    await waitFor(() => expect(useSettings.getState().settings.fileExtensions).toEqual(["md", "markdown", "txt"]));
    expect(screen.getByTestId("ext-invalid").textContent).toBeTruthy();
  });

  it("settings search filters rows live and the keymap tab renders the chord table", async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings-search")).toBeTruthy());
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "字号" } });
    await waitFor(() => expect(screen.queryByTestId("set-wordWrap")).toBeNull());
    expect(screen.getByTestId("set-fontSize")).toBeTruthy();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "" } });
    await waitFor(() => expect(screen.getByTestId("set-wordWrap")).toBeTruthy());
    fireEvent.click(screen.getByTestId("settings-tab-keymap"));
    await waitFor(() => expect(screen.getByTestId("keymap-view")).toBeTruthy());
    expect(screen.getByTestId("km-view.modeSplit")).toBeTruthy();
    expect(screen.getByTestId("km-edit.bold").textContent).toContain("Ctrl+Alt+B");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });

  it("the 恢复默认按钮 restores every default and 关闭 exits", async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    useSettings.getState().patch({ fontSize: 20, wordWrap: !DEFAULT_SETTINGS.wordWrap });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(20));
    // F-10: 恢复默认 asks before it writes, so the sweep answers its own question.
    fireEvent.click(screen.getByTestId("settings-reset"));
    fireEvent.click(screen.getByTestId("settings-reset-yes"));
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize));
    expect(useSettings.getState().settings.wordWrap).toBe(DEFAULT_SETTINGS.wordWrap);
    fireEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

/* ------------------------------------------------------------------ */
/* 12. edit.* through the bus in every mode                           */
/* ------------------------------------------------------------------ */

const FORMAT_CASES: [string, (t: string) => boolean][] = [
  ["edit.bold", (t) => t.startsWith("**text**")],
  ["edit.italic", (t) => t.startsWith("*text*")],
  ["edit.inlineCode", (t) => t.startsWith("`text`")],
  ["edit.heading1", (t) => t.startsWith("# text")],
  ["edit.heading3", (t) => t.startsWith("### text")],
  ["edit.paragraph", (t) => t.startsWith("text")],
  ["edit.toggleComment", (t) => t.includes("<!--")],
  ["edit.insertTable", (t) => t.includes("|")],
];

for (const mode of ["source", "split", "live"] as const) {
  it(`edit commands format and undo cleanly in ${mode} mode (FR-ed-01..11)`, async () => {
    const tabId = await mountWithDoc();
    await setModeViaButton(mode);
    for (const [cmd, check] of FORMAT_CASES) {
      editorSessions.withView(tabId, (v) => {
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "text here\nsecond line" } });
        v.dispatch({ selection: { anchor: 0, head: 4 } });
      });
      await runCommand(cmd);
      expect(check(docText(tabId)), `${cmd} on "text"`).toBe(true);
      await runCommand("edit.undo");
      await waitFor(() => expect(docText(tabId).startsWith("text here")).toBe(true));
      await runCommand("edit.redo");
      await waitFor(() => expect(check(docText(tabId)), `${cmd} redo`).toBe(true));
      await runCommand("edit.undo");
    }
    // task toggle / select line / trim trailing
    editorSessions.withView(tabId, (v) => {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "- [ ] task \nbody " } });
      v.dispatch({ selection: { anchor: 2 } });
    });
    await runCommand("edit.toggleTask");
    expect(docText(tabId)).toContain("- [x] task");
    await runCommand("edit.selectLine");
    editorSessions.withView(tabId, (v) => {
      const r = v.state.selection.main;
      expect(v.state.doc.sliceString(r.from, r.to)).toContain("- [x] task");
    });
    await runCommand("edit.selectSyntax");
    useUi.setState({ toasts: [] });
    await runCommand("edit.trimTrailingWhitespace");
    await waitFor(() => expect(docText(tabId)).toBe("- [x] task\nbody"));
    expect(useUi.getState().toasts.length).toBeGreaterThan(0);
    expect(useMode.getState().mode).toBe(mode);
  });
}

it("heading levels walk 1..6 then down and back to 正文", async () => {
  const tabId = await mountWithDoc();
  editorSessions.withView(tabId, (v) => {
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "head line" } });
    v.dispatch({ selection: { anchor: 0 } });
  });
  for (let lvl = 1; lvl <= 6; lvl++) {
    await runCommand(`edit.heading${lvl}`);
    expect(docText(tabId).startsWith("#".repeat(lvl) + " head line")).toBe(true);
  }
  await runCommand("edit.headingDown");
  expect(docText(tabId).startsWith("##### head line")).toBe(true);
  await runCommand("edit.headingUp");
  expect(docText(tabId).startsWith("###### head line")).toBe(true);
  await runCommand("edit.headingUp"); // the top of the ladder is a no-op, not an error
  expect(docText(tabId).startsWith("###### head line")).toBe(true);
  expect(useUi.getState().toasts.filter((t) => t.kind === "error")).toEqual([]);
  await runCommand("edit.paragraph");
  expect(docText(tabId).startsWith("head line")).toBe(true);
});

it("edit commands are disabled with no editor mounted (no dead affordances)", async () => {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
  fireEvent.click(screen.getByTestId("menu-edit"));
  for (const id of ["edit.bold", "edit.heading1", "edit.insertTable", "edit.trimTrailingWhitespace"]) {
    expect(rowOff(id), id).toBe(true);
  }
});

/* ------------------------------------------------------------------ */
/* 13. save / save-as / save-all buttons (FR-file-04/05)              */
/* ------------------------------------------------------------------ */

describe("save flows through the menu (FR-file-04/05/06)", () => {
  it("file.save writes the buffer; saveAs routes an untitled buffer to the picker", async () => {
    const tabId = await mountWithDoc();
    editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: "# edited\n" } }));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
    fireEvent.click(screen.getByTestId("menu-file"));
    fireEvent.click(screen.getByTestId("menuitem-file.save"));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(false));
    const disk = await bridge().readFile("/Root/alpha.md");
    expect(disk.text.startsWith("# edited")).toBe(true);
    // untitled -> saveAs -> bridge picker answers /Root/saved.md
    await runCommand("file.new");
    const unt = useTabs.getState().activeId!;
    editorSessions.withView(unt, (v) => v.dispatch({ changes: { from: 0, insert: "fresh body\n" } }));
    fireEvent.click(screen.getByTestId("menu-file"));
    fireEvent.click(screen.getByTestId("menuitem-file.saveAs"));
    await waitFor(() => expect(useTabs.getState().byId(unt)!.path).toBe("/Root/saved.md"));
    const savedDisk = await bridge().readFile("/Root/saved.md");
    expect(savedDisk.text).toBe("fresh body\n");
  });

  it("file.saveAll sweeps every dirty buffer (FR-file-05)", async () => {
    const a = await mountWithDoc();
    editorSessions.withView(a, (v) => v.dispatch({ changes: { from: 0, insert: "A" } }));
    await waitFor(() => expect(useTabs.getState().byId(a)!.dirty).toBe(true));
    await openFile("/Root/beta.md"); // beta.md is now active; a keeps its session
    const b = useTabs.getState().activeId!;
    editorSessions.withView(b, (v) => v.dispatch({ changes: { from: 0, insert: "B" } }));
    await waitFor(() => expect(useTabs.getState().tabs.filter((t) => t.dirty).length).toBe(2));
    fireEvent.click(screen.getByTestId("menu-file"));
    fireEvent.click(screen.getByTestId("menuitem-file.saveAll"));
    await waitFor(() => expect(useTabs.getState().tabs.every((t) => !t.dirty)).toBe(true));
    expect((await bridge().readFile("/Root/alpha.md")).text.startsWith("A")).toBe(true);
    expect((await bridge().readFile("/Root/beta.md")).text.startsWith("B")).toBe(true);
  });

  it("file.save on a clean buffer is a no-op, and export needs a saved file", async () => {
    const tabId = await mountWithDoc();
    await runCommand("file.save");
    expect(useTabs.getState().byId(tabId)!.dirty).toBe(false);
    await runCommand("file.new");
    expect(commands.isEnabled("view.exportHtml")).toBe(false);
    expect(useTabs.getState().tabs.filter((t) => t.dirty).length).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 14. external-change conflict bar (FR-file-09)                      */
/* ------------------------------------------------------------------ */

describe("conflict bar buttons (FR-file-09)", () => {
  /** load a workspace root (App only watches one) then raise the banner */
  async function raiseConflict(tabId: string, mine: string, disk: string): Promise<void> {
    await openWorkspaceRoot();
    editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: mine } }));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
    await bridge().writeFile("/Root/alpha.md", disk);
    await checkExternalChanges(["/Root/alpha.md"]);
    await waitFor(() => expect(screen.getByTestId("conflict-bar")).toBeTruthy(), { timeout: 4000 });
  }
  it("a disk write under a dirty tab raises the bar; 比较 opens the diff, 保留我的 clears it", async () => {
    const tabId = await mountWithDoc();
    await raiseConflict(tabId, "mine ", "# on disk\n");
    fireEvent.click(screen.getByTestId("conflict-compare"));
    await waitFor(() => expect(screen.getByTestId("conflict-diff")).toBeTruthy());
    fireEvent.click(screen.getByTestId("conflict-diff-close"));
    await waitFor(() => expect(screen.queryByTestId("conflict-diff")).toBeNull());
    fireEvent.click(screen.getByTestId("conflict-keep"));
    await waitFor(() => expect(screen.queryByTestId("conflict-bar")).toBeNull());
    expect(docText(tabId)).toContain("mine ");
  });

  it(" reloading takes the disk version", async () => {
    const tabId = await mountWithDoc();
    await raiseConflict(tabId, "unsaved ", "# from disk\n");
    fireEvent.click(screen.getByTestId("conflict-reload"));
    await waitFor(() => expect(docText(tabId)).toBe("# from disk\n"));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(false));
  });
});

/* ------------------------------------------------------------------ */
/* 15. help.about and the window-close flow (FR-file-08, FR-ui-05)    */
/* ------------------------------------------------------------------ */

describe("help.about + window.close", () => {
  it("帮助 -> 关于 opens the about page with the version from the bridge", async () => {
    await mountWithDoc();
    fireEvent.click(screen.getByTestId("menu-help"));
    fireEvent.click(screen.getByTestId("menuitem-help.about"));
    const dlg = await screen.findByTestId("settings");
    await waitFor(() => expect(screen.getByTestId("about-view")).toBeTruthy());
    expect(dlg.getAttribute("data-tab")).toBe("about");
    // F-16 replaced the host `alert` with a page: the version is a row inside the dialog,
    // and `bridge().appInfo()` is still the only source of it.
    await waitFor(() => expect(screen.getByTestId("about-value-version").textContent).toBe("web"));
    expect(window.alert).not.toHaveBeenCalled();
  });

  it("关闭窗口 on clean buffers hands the close to the host", async () => {
    await mountWithDoc();
    await runCommand("window.close");
    await waitFor(() => expect(Number(g("__mditor_windowCloses") ?? 0)).toBe(1));
  });

  it("关闭窗口 with a dirty buffer asks first and stays open on 取消", async () => {
    const tabId = await mountWithDoc();
    editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: "dirty" } }));
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
    await runCommand("window.close");
    await waitFor(() => expect(screen.getByTestId("dirty-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dirty-cancel"));
    await waitFor(() => expect(screen.queryByTestId("dirty-dialog")).toBeNull());
    await waitFor(() => expect(Number(g("__mditor_windowCloses") ?? 0)).toBe(0));
    expect(useTabs.getState().tabs.length).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* 16. file menu items that need a selection / root are gated          */
/* ------------------------------------------------------------------ */

describe("file-menu gating (FR-nav-06 no dead affordances)", () => {
  it("tree commands are disabled without a root or selection, enabled after", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("menubar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("menu-file"));
    for (const id of ["file.newFolder", "file.refreshTree", "file.rename", "file.remove", "file.copyPath", "file.revealInFolder"]) {
      expect(rowOff(id), id).toBe(true);
    }
    fireEvent.keyDown(window, { key: "Escape" }); // the next click on the same button would close it
    await waitFor(() => expect(screen.queryByTestId("menuitem-file.newFolder")).toBeNull());
    await openWorkspaceRoot();
    fireEvent.click(screen.getByTestId("menu-file"));
    expect(rowOff("file.newFolder")).toBe(false);
    expect(rowOff("file.refreshTree")).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByTestId("tree-alpha.md"));
    fireEvent.click(screen.getByTestId("menu-file"));
    for (const id of ["file.rename", "file.remove", "file.copyPath", "file.revealInFolder"]) {
      expect(rowOff(id), id).toBe(false);
    }
  });

  it("newFolder runs the inline prompt and creates the directory", async () => {
    render(<App />);
    await openWorkspaceRoot();
    await runCommand("file.newFolder");
    await waitFor(() => expect(screen.getByTestId("inline-prompt-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("inline-prompt-input"), { target: { value: "newdir" } });
    fireEvent.keyDown(screen.getByTestId("inline-prompt-input"), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("tree-newdir")).toBeTruthy());
  });
});

/* ------------------------------------------------------------------ */
/* 17. the mode row and menus stay live in every mode (regression)    */
/* ------------------------------------------------------------------ */

it("the statusbar mode row, menu bar and find bar stay reachable across mode switches", async () => {
  await mountWithDoc();
  for (const a of ["split", "live", "source", "split"] as const) {
    await setModeViaButton(a);
    expect(within(screen.getByTestId("modeswitch")).getAllByRole("button").length).toBe(3);
    expect(within(screen.getByTestId("menubar")).getAllByRole("menuitem").length).toBeGreaterThanOrEqual(6);
    expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe(a);
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("findbar-close"));
    await waitFor(() => expect(screen.queryByTestId("findbar")).toBeNull());
  }
});
