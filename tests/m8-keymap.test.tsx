/**
 * M8 FR-set-02 — the Settings→Keymap view (「所有键位可在 Settings→Keymap 查看」,
 * design doc 附录 A + the 冲突处理总则).
 *
 * Two kinds of assertion, and the contract half is the load-bearing one:
 *
 *  CONTRACT (why the view cannot drift into a lie):
 *   - the 全局 group is generated from the table the global keymap *dispatches
 *     from*, so every row here is a chord that actually fires, and every command
 *     in that table has a row here — a new binding with no documented row is a
 *     test failure, exactly like a dead menu row (FR-nav-06);
 *   - the editor/table rows' raw chord spellings are pinned against the two
 *     CodeMirror tables the kernel installs, so the view cannot promise a chord
 *     the editor does not bind (or hide one it does);
 *   - the menu bar's printed accelerators must be reproducible from the model,
 *     because the menu is where users *compare* a chord against this list;
 *   - every label/caveat key the view prints exists in both dictionaries.
 *
 *  BEHAVIOUR: the tab opens inside the same dialog (search, Escape, 关闭 are the
 *  same surface), rows render per platform, the search box matches commands *and*
 *  chords, and switching `keymapStyle` re-points both the view and the live
 *  global keymap at the selected table.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { historyKeymap } from "@codemirror/commands";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useUi } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { DEFAULT_BINDINGS, INPUT_SAFE, SUBLIME_BINDINGS, type KeyBinding } from "../src/app/keymap";
import { commonEditorKeymap, mdFormattingKeymap, sublimeLineKeymap } from "../src/editor/mdKeys";
import {
  bindingsForStyle,
  displayAccelerator,
  displayAcceleratorMac,
  documentedEditorCmKeys,
  documentedInputSafeAccels,
  editorKeymapEntries,
  globalKeymapEntries,
  historyCmKeys,
  keymapGroups,
  renderChords,
  tableKeymapEntries,
} from "../src/app/keymapModel";
import { MENUS } from "../src/panels/menuBar";
import { dictKeys, t } from "../src/i18n";

/* ---------------- behaviour: the tab inside the settings dialog ---------------- */

describe("Settings→键位 tab (FR-set-02)", () => {
  beforeEach(() => {
    __resetSessionGate();
    setBridge(createWebBridge({ seed: { "a.md": "# A\nbody\n" } }));
    localStorage.clear();
    // settings-store leak trap (see tests/m8-settings.test.tsx)
    useSettings.getState().reset();
    useSettings.setState({ loaded: true });
    useUi.setState({ quickPanel: null, menuOpen: null, toasts: [] });
  });

  async function openKeymap() {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    fireEvent.click(screen.getByTestId("settings-tab-keymap"));
    await waitFor(() => expect(screen.getByTestId("keymap-view")).toBeTruthy());
  }

  it("the dialog is tabbed 设置 / 键位, and the form is the default tab", async () => {
    await openKeymap();
    expect(screen.getByTestId("settings-tab-settings").textContent).toBe(t("settings.tab.settings"));
    expect(screen.getByTestId("settings-tab-keymap").textContent).toBe(t("settings.tab.keymap"));
    expect(screen.getByTestId("settings-tab-keymap").className).toContain("settings__tab--on");
    // the settings form is gone, and so is 恢复默认设置 (nothing to reset here)
    expect(screen.queryByTestId("set-theme")).toBeNull();
    expect(screen.queryByTestId("settings-reset")).toBeNull();
    expect(screen.getByTestId("keymap-legend")).toBeTruthy();
  });

  it("switching back shows the form again, without closing the dialog", async () => {
    await openKeymap();
    fireEvent.click(screen.getByTestId("settings-tab-settings"));
    expect(screen.getByTestId("set-theme")).toBeTruthy();
    expect(screen.queryByTestId("keymap-view")).toBeNull();
    expect(screen.getByTestId("settings")).toBeTruthy();
  });

  it("renders the three designed groups in order, with the appendix-A names", async () => {
    await openKeymap();
    expect(screen.getAllByTestId(/^km-group-/).map((el) => el.getAttribute("data-testid"))).toEqual([
      "km-group-global",
      "km-group-editor",
      "km-group-table",
    ]);
  });

  it("no displayed chord uses a glyph the app font cannot draw (B57-2, exe-found)", async () => {
    // The exe smoke showed the mac column of the tab rows as tofu boxes: the
    // unicode page-key arrows (⇞ ⇟) are absent from the bundled mono/UI font
    // stack (Consolas …, see --font-mono), and a keymap list full of boxes is
    // worse than no list at all. Appendix A never froze those two glyphs, so the
    // words PgUp/PgDn are the fix — everything else it *did* freeze (⌘ ⌥ ⇧ ⌃ ↵ ↑)
    // rendered correctly and stays.
    await openKeymap();
    await waitFor(() => expect(screen.getByTestId("keymap-view").getAttribute("data-platform")).toBe("web"));
    const shown = Array.from(document.querySelectorAll(".keymap__kbd, .keymap__other")).map((el) => el.textContent ?? "");
    expect(shown.length, "no chips rendered").toBeGreaterThan(20);
    for (const text of shown)
      for (const ch of text)
        expect("\uFFFD\u21DE\u21DF", `${JSON.stringify(text)} contains an undrawable glyph`).not.toContain(ch);
    // the page-key equivalents are spelled as words on both columns
    expect(screen.getByTestId("km-tab.next").textContent).toContain("Ctrl+PgDn");
    expect(screen.getByTestId("km-tab.next").textContent).toContain("⌘PgDn");
    expect(screen.getByTestId("km-tab.prev").textContent).toContain("⌘PgUp");
    // appendix A's frozen mac forms survive untouched
    expect(screen.getByTestId("km-tab.next").textContent).toContain("⌃Tab");
    expect(screen.getByTestId("km-tab.prev").textContent).toContain("⌃⇧Tab");
    expect(screen.getByTestId("km-edit.redo").textContent).toContain("⌘⇧Z");
  });

  it("every appendix-A command has a row, with the chord shown as a chip", async () => {
    await openKeymap();
    // generated from the live table: these commands are only reachable by chord
    for (const id of ["tab.next", "view.zoomReset", "find.inFiles", "window.close"]) {
      const row = screen.getByTestId(`km-${id}`);
      expect(row.textContent, `${id} row is empty`).toContain("Ctrl");
    }
    // written-out editor rows, incl. the ones with no command-bus entry
    for (const key of ["keymap.cmd.quote", "keymap.cmd.codeBlock", "keymap.cmd.deleteLine", "keymap.cmd.tableTab"]) {
      expect(screen.getByTestId(`km-${key}`).textContent).toBeTruthy();
    }
    // a bus command takes its label from the bus, so the row reads like the menu/palette
    expect(screen.getByTestId("km-view.toggleSidebar").textContent).toContain(commands.title("view.toggleSidebar"));
  });

  it("shows both appendix-A columns, with this machine's chords first", async () => {
    await openKeymap();
    await waitFor(() => expect(screen.getByTestId("keymap-view").getAttribute("data-platform")).toBe("web"));
    const row = screen.getByTestId("km-view.commandPalette");
    const chips = Array.from(row.querySelectorAll(".keymap__kbd")).map((el) => el.textContent);
    expect(chips).toEqual(["Ctrl+Shift+P"]);
    expect(row.textContent).toContain("⌘⇧P"); // the other platform's column
  });

  it("shows the mac column first when the runtime is macOS", async () => {
    setBridge(createWebBridge({ seed: {}, platform: "macos" }));
    await openKeymap();
    await waitFor(() => expect(screen.getByTestId("keymap-view").getAttribute("data-platform")).toBe("macos"));
    const chips = Array.from(screen.getByTestId("km-view.commandPalette").querySelectorAll(".keymap__kbd")).map(
      (el) => el.textContent,
    );
    expect(chips).toEqual(["⌘⇧P"]);
    // appendix A's mac column for the tab chords is ⌃Tab, not ⌘Tab
    expect(screen.getByTestId("km-tab.next").textContent).toContain("⌃Tab");
  });

  it("prints 「同」 once where appendix A freezes every platform (表格跳格)", async () => {
    await openKeymap();
    const row = screen.getByTestId("km-keymap.cmd.tableTab");
    const chips = Array.from(row.querySelectorAll(".keymap__kbd")).map((el) => el.textContent);
    expect(chips).toEqual(["Tab", "Shift+Tab"]);
    expect(row.querySelector(".keymap__other")!.textContent).toBe(t("keymap.sameAsWin"));
    expect(row.textContent, "no duplicated column").not.toContain("Shift+Tab  /  Shift+Tab");
  });

  it("badges the context a chord is live in (the 冲突处理总则 made visible)", async () => {
    await openKeymap();
    // Ctrl+0 is the body-text command, editor-only, while Ctrl+B works with any focus
    expect(screen.getByTestId("km-edit.paragraph").textContent).toContain(t("keymap.scope.editor"));
    expect(screen.getByTestId("km-view.toggleSidebar").textContent).toContain(t("keymap.scope.input"));
    // and Ctrl+B is *global*, i.e. never 加粗 — the row the appendix-A conflict is about
    expect(screen.getByTestId("km-view.toggleSidebar").textContent).toContain(commands.title("view.toggleSidebar"));
    // 0 keeps its Numpad qualifier so the two 0-chords cannot read as the same row
    expect(screen.getByTestId("km-view.zoomReset").textContent).toContain("Ctrl+Numpad0");
    expect(screen.getByTestId("km-edit.paragraph").querySelectorAll(".keymap__kbd")[0]!.textContent).toBe("Ctrl+0");
  });

  it("carries appendix A's caveats under the rows that have one", async () => {
    await openKeymap();
    const note = (id: string) => screen.getByTestId(`km-${id}`).querySelector(".keymap__note")?.textContent ?? "";
    expect(note("keymap.cmd.headingN")).toContain("正文");
    expect(note("view.zoomReset")).toContain("Ctrl+Alt+0");
    expect(note("find.next")).toContain("⌘G"); // the v1.0.13 correction, stated openly
  });

  it("the same search box filters the rows by command *and* by chord", async () => {
    await openKeymap();
    const search = screen.getByTestId("settings-search");
    expect(search.getAttribute("placeholder")).toBe(t("keymap.searchPlaceholder"));

    fireEvent.change(search, { target: { value: "Ctrl+B" } });
    // the appendix-A conflict made visible: Ctrl+B is the sidebar, never 加粗
    expect(screen.getByTestId("km-view.toggleSidebar")).toBeTruthy();
    expect(screen.queryByTestId("km-edit.bold"), "加粗 is Ctrl+Alt+B, not Ctrl+B").toBeNull();
    expect(screen.queryAllByTestId(/^km-group-/)).toHaveLength(1);

    fireEvent.change(search, { target: { value: "Ctrl+Shift+K" } });
    expect(screen.getByTestId("km-keymap.cmd.deleteLine")).toBeTruthy();
    expect(screen.queryByTestId("km-view.toggleSidebar"), "unrelated row must disappear").toBeNull();
    expect(screen.queryAllByTestId(/^km-group-/)).toHaveLength(1);

    fireEvent.change(search, { target: { value: commands.title("edit.insertTable") } });
    expect(screen.getByTestId("km-edit.insertTable")).toBeTruthy();

    fireEvent.change(search, { target: { value: "zzzz-no-such-chord" } });
    expect(screen.getByTestId("keymap-empty").textContent).toBe(t("settings.empty"));
    expect(screen.queryAllByTestId(/^km-/)).toHaveLength(0);
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByTestId("km-view.zoomIn")).toBeTruthy();
  });

  it("Escape / 关闭 / backdrop all leave the tab the same way they leave the form", async () => {
    await openKeymap();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    // reopen: the tab (like the query) starts from 设置
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    expect(screen.getByTestId("settings-tab-settings").className).toContain("settings__tab--on");
    fireEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });

  it("the 键位风格 select is a live control and re-points the view's intro", async () => {
    await openKeymap();
    await waitFor(() => expect(screen.getByTestId("keymap-view").textContent).toContain(t("settings.keymap.sublime")));
    // C-09 (04 §5.5): under the sublime preset (the default) the four sublime-only
    // editor rows are visible; the view is where the two presets' difference shows.
    for (const key of ["keymap.cmd.moveLineAlt", "keymap.cmd.copyLineDown", "keymap.cmd.insertBlankLine"]) {
      expect(screen.getByTestId(`km-${key}`), `sublime row missing under sublime: ${key}`).toBeTruthy();
    }
    // the style select lives on the 设置 tab; switch back to reach it, then read
    // it *after* the switch (the body is remounted per tab, so an element
    // captured before the switch is detached and its events reach nothing)
    fireEvent.click(screen.getByTestId("settings-tab-settings"));
    const sel = within(screen.getByTestId("set-keymapStyle")).getByRole("combobox") as HTMLSelectElement;
    expect(sel.value).toBe(useSettings.getState().settings.keymapStyle);
    fireEvent.change(sel, { target: { value: "default" } });
    expect(useSettings.getState().settings.keymapStyle).toBe("default");
    fireEvent.click(screen.getByTestId("settings-tab-keymap"));
    await waitFor(() => expect(screen.getByTestId("keymap-view").textContent).toContain(t("settings.keymap.default")));
    // the default preset hides exactly those rows (the two other rows stay)
    for (const key of ["keymap.cmd.moveLineAlt", "keymap.cmd.copyLineDown", "keymap.cmd.insertBlankLine"]) {
      expect(screen.queryByTestId(`km-${key}`), `${key} must not be shown under default`).toBeNull();
    }
    expect(screen.getByTestId("km-keymap.cmd.deleteLine"), "shared editor rows stay under default").toBeTruthy();
    expect(screen.getByTestId("km-keymap.cmd.moveLine"), "shared editor rows stay under default").toBeTruthy();
  });

  it("the global keymap resolves its table per keypress, so the style needs no restart", async () => {
    // The table itself is the same today (appendix A froze one chord set), so the
    // only honest live proof is that the *table in effect* is the one the seam
    // selected: a chord added to that table must fire immediately, with no
    // re-attach and no restart.
    let fired = 0;
    commands.register({ id: "test.seam", titleKey: "cmd.new", run: () => void fired++ });
    const extra: KeyBinding = { accelerator: "Mod+Shift+Digit9", command: "test.seam" };
    DEFAULT_BINDINGS.push(extra);
    try {
      expect(bindingsForStyle("sublime")).toBe(bindingsForStyle("default"));
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
      useSettings.getState().patch({ keymapStyle: "default" });
      fireEvent.keyDown(window, { key: ")", code: "Digit9", ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(fired).toBe(1));
      // and the rows the view would show come from that same table (one list,
      // not a second hand-written one): every global row's chord is in it.
      for (const e of globalKeymapEntries("default"))
        for (const c of e.chords)
          expect(bindingsForStyle("default").map((b) => b.accelerator), `${e.id} row chord`).toContain(c.cmKey);
    } finally {
      DEFAULT_BINDINGS.splice(DEFAULT_BINDINGS.indexOf(extra), 1);
      commands.unregister("test.seam");
    }
  });
});

/* ---------------- contract: the view cannot drift into a lie ---------------- */

describe("keymap model contract (附录 A / FR-set-02)", () => {
  it("every command the global keymap dispatches has a row, and every row's chord is bound", () => {
    for (const style of ["sublime", "default"] as const) {
      const table = bindingsForStyle(style);
      const rows = globalKeymapEntries(style);
      const rowCommands = rows.flatMap((r) => (r.id ? [r.id] : []));
      expect(new Set(rowCommands).size, "a command got two rows").toBe(rowCommands.length);
      const missing = [...new Set(table.map((b) => b.command))].filter((c) => !rowCommands.includes(c));
      expect(missing, `${style}: bound commands with no documented row`).toEqual([]);
      for (const r of rows) {
        for (const c of r.chords)
          expect(table.some((b) => b.accelerator === c.cmKey && b.command === r.id), `${style}: ${c.cmKey} is not bound to ${r.id}`).toBe(
            true,
          );
      }
    }
  });

  it("every documented editor chord is actually bound in the mounted keymaps, and back", () => {
    const cmKeys = new Set<string>();
    for (const b of historyKeymap) if (typeof b.key === "string") cmKeys.add(b.key);
    const ownKeys = new Set<string>();
    // C-09: `sublimeLineKeymap` is a real mounted keymap (the sublime preset,
    // which is the default keymapStyle), so its chords join the contract —
    // every one of them is documented, and every documented chord is bound.
    // `commonEditorKeymap` (the generic chords that survive a non-Markdown
    // surface) is mounted unconditionally, so it joins the same contract.
    for (const b of [...mdFormattingKeymap, ...sublimeLineKeymap, ...commonEditorKeymap])
      if (typeof b.key === "string") ownKeys.add(b.key);

    const documented = documentedEditorCmKeys("sublime");
    const unbound = documented.filter((k) => !cmKeys.has(k) && !ownKeys.has(k));
    expect(unbound, "the 键位 view promises chords the editor does not bind").toEqual([]);

    // and the reverse for *our* table: every chord mdKeys.ts binds is documented,
    // so a new editor chord cannot ship without a row in the view. (CodeMirror's
    // own defaults — Mod-u / Alt-u undo-selection — are not appendix A commands,
    // so they are deliberately outside this contract.)
    const undocumented = [...ownKeys].filter((k) => !documented.includes(k));
    expect(undocumented, "mdFormattingKeymap binds chords the 键位 view never shows").toEqual([]);

    // historyKeymap's own chords are pinned too (the view's 撤销/重做 rows).
    // Note CodeMirror spells 重做's second chord as a *mac* alias (`Mod-y` with
    // `mac: "Mod-Shift-z"`) plus a linux-only entry, so "bound" means our table
    // or theirs — and the Windows case is pinned explicitly below.
    for (const k of historyCmKeys())
      expect(cmKeys.has(k) || ownKeys.has(k), `${k} is no longer bound by any mounted keymap`).toBe(true);
    // B57-1: appendix A's 重做 alternatives must be bound on Windows, not just mac
    expect(ownKeys.has("Mod-Shift-z"), "Ctrl+Shift+Z is not bound outside macOS").toBe(true);
  });

  it("the menu bar's accelerators are chords the model binds, on both platforms", () => {
    // F-19: `it.accel` is now the *raw* spelling (`Mod+S`), and the menu prints it through
    // the same two formatters as this view. Checking both columns is the point: a mac-only
    // typo (`Mod+S` bound only through `mac:`) used to be invisible, because the menu's
    // frozen `Ctrl+S` matched the Win column while macOS users pressed an inert chord.
    const win = new Set<string>();
    const mac = new Set<string>();
    for (const style of ["sublime", "default"] as const) {
      for (const group of keymapGroups(style))
        for (const e of group.entries)
          for (const c of e.chords) {
            win.add(c.win);
            mac.add(c.mac);
          }
    }
    const accels = MENUS.flatMap((m) => m.items)
      .map((it) => it.accel)
      .filter((a): a is string => Boolean(a));
    expect(accels.length, "the menu bar stopped printing chords").toBeGreaterThan(30);
    const strayWin = accels.filter((a) => !win.has(displayAccelerator(a)));
    expect(strayWin, "menu chords the 键位 view cannot account for").toEqual([]);
    const strayMac = accels.filter((a) => !mac.has(displayAcceleratorMac(a)));
    expect(strayMac, "menu chords no mac keymap binds").toEqual([]);
    // F-19 proper: nothing may print a modifier word, because that is what made the
    // accelerator a Windows-only promise.
    const printed = MENUS.flatMap((m) => m.items).flatMap((it) => (it.accel ? [displayAccelerator(it.accel)] : []));
    expect(printed.filter((p) => /^Ctrl\+/.test(p)).length).toBeGreaterThan(30);
    expect(accels.filter((a) => /Ctrl|⌘/.test(a)), "accel must be the keymap spelling, not a display form").toEqual([]);
  });

  it("the context badges agree with what the keymap guard does", () => {
    // the 「输入框」 badge is the view's claim that a chord survives an input
    // focus; INPUT_SAFE in keymap.ts is the guard that decides it, so the two
    // lists must be one list (a badge that lies here teaches a dead shortcut).
    expect(new Set(documentedInputSafeAccels())).toEqual(new Set(INPUT_SAFE));
    const rows = globalKeymapEntries("sublime");
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("view.gotoHeading")!.scope).toBe("editor");
    expect(byId.get("find.next")!.scope).toBe("editor");
    expect(byId.get("view.wordWrap")!.scope).toBe("input");
    expect(byId.get("tab.next")!.scope).toBe("input");
    for (const e of [...editorKeymapEntries(), ...tableKeymapEntries()]) expect(e.scope, `${e.id ?? e.titleKey}`).toBe("editor");
  });

  it("the 全局 rows never claim a chord the editor owns (m6-keys rule, re-asserted here)", () => {
    // appendix A / 冲突处理总则: Ctrl+0, Ctrl+D, Ctrl+Shift+K, Ctrl+/, Ctrl+L,
    // Ctrl+Shift+M, Ctrl+Alt+T, Ctrl+Shift+↑/↓ are editor-context only. If one of
    // them appeared in the generated global rows, this list would show a chord
    // twice with two different meanings — exactly what the rule forbids.
    const editorOwned = ["Mod-0", "Mod-d", "Mod-Shift-k", "Mod-/", "Mod-l", "Mod-Shift-m", "Mod-Alt-t", "Mod-Shift-ArrowUp", "Mod-Shift-ArrowDown"];
    const win = (cm: string) => displayAccelerator(cm.replace(/-/g, "+"));
    for (const e of globalKeymapEntries("sublime"))
      for (const c of e.chords)
        expect(editorOwned.map(win), `${e.id} row shadows the editor chord ${c.cmKey}`).not.toContain(c.win);
    // the editor side does show them
    const editorRows = [...editorKeymapEntries(), ...tableKeymapEntries()].flatMap((e) => e.chords.map((c) => c.win));
    expect(editorRows).toContain("Ctrl+0");
    expect(editorRows).toContain("Ctrl+Shift+K");
  });

  it("every row label and caveat exists in both dictionaries", () => {
    const dicts = dictKeys();
    const wanted = new Set<string>();
    for (const g of keymapGroups("sublime")) {
      wanted.add(g.titleKey);
      for (const e of g.entries) {
        if (e.titleKey) wanted.add(e.titleKey);
        if (e.noteKey) wanted.add(e.noteKey);
        if (e.scope) wanted.add(e.scope === "editor" ? "keymap.scope.editor" : "keymap.scope.input");
        if (e.chords.every((c) => c.sameElsewhere)) wanted.add("keymap.sameAsWin");
      }
    }
    for (const k of ["settings.tab.settings", "settings.tab.keymap", "keymap.searchPlaceholder", "keymap.legend", "keymap.intro", "settings.empty"])
      wanted.add(k);
    const missing = [...wanted].filter((k) => !dicts.zh.includes(k) || !dicts.en.includes(k));
    expect(missing, "the 键位 view renders keys no dictionary defines").toEqual([]);
    for (const e of [...editorKeymapEntries(), ...tableKeymapEntries()]) {
      if (!e.id) continue;
      expect(commands.get(e.id) ?? e.id, `${e.id} row claims a bus command that is not registered at import time`).not.toBe(e.id);
    }
  });

  it("both keymap styles are the same table today — the seam, not a second preset", () => {
    expect(SUBLIME_BINDINGS).toBe(DEFAULT_BINDINGS);
    expect(bindingsForStyle("sublime")).toBe(SUBLIME_BINDINGS);
    expect(bindingsForStyle("default")).toBe(DEFAULT_BINDINGS);
    // and the display columns the model prints for a real chord
    const row = globalKeymapEntries("sublime").find((r) => r.id === "view.commandPalette")!;
    expect(renderChords(row, "windows")).toEqual({ primary: "Ctrl+Shift+P", secondary: "⌘⇧P", same: false });
    expect(renderChords(row, "macos")).toEqual({ primary: "⌘⇧P", secondary: "Ctrl+Shift+P", same: false });
  });
});
