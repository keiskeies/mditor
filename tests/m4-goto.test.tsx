/**
 * Dead-affordance guard (§7.1 command bus, FR-nav-03/04/05).
 *
 * Found in the M4 exe smoke: 转到 → 转到行 / 转到标题 were menu items that did
 * *nothing*. The commands were registered, but they set `ui.quickPanel` to
 * `"line"` / `"heading"` and no component rendered those kinds — and
 * `commands.run()` returns silently for anything it cannot run, so the failure
 * was invisible in every layer: no console error, no visual change, and no test
 * (the menu was never clicked, the store kind was never asserted).
 *
 * Two rules are enforced here, because both are invisible to unit tests of the
 * individual pieces:
 *   1. every command id the UI *references* is registered when App is mounted
 *      (a typo or a deleted command must show up as a disabled menu row, never a
 *      live row that silently no-ops);
 *   2. every `QuickPanelKind` the store can hold renders an actual panel.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { MENUS } from "../src/panels/menuBar";
import { SUBLIME_BINDINGS } from "../src/app/keymap";
import { commands } from "../src/app/commands";
import { useUi, useTabs, useMode, type QuickPanelKind } from "../src/app/stores";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { useSettings } from "../src/app/settings";
import { useWorkspace } from "../src/fs/docs";
import { useOutline } from "../src/app/stores";

const DOC = "# Alpha\n\nbody\n\n## Beta Section\n\nlast\n";

beforeEach(async () => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [] });
  useOutline.getState().clear();
});

function referencedIds(): string[] {
  const menuIds = MENUS.flatMap((m) => m.items.map((i) => i.command).filter((c): c is string => !!c));
  const keyIds = SUBLIME_BINDINGS.map((k) => k.command);
  return Array.from(new Set([...menuIds, ...keyIds]));
}

describe("every referenced command exists (§7.1)", () => {
  it("menu bar and keymap ids are all registered once App is mounted", () => {
    render(<App />);
    const missing = referencedIds().filter((id) => !commands.get(id));
    // an unregistered id makes commands.title() fall back to the raw id and
    // commands.run() do nothing: a live-looking menu row that is inert
    expect(missing, "unregistered command ids: " + missing.join(", ")).toEqual([]);
  });

  it("the menu bar never references a duplicate id", () => {
    const seen = new Set<string>();
    const dup: string[] = [];
    for (const m of MENUS) {
      for (const i of m.items) {
        if (!i.command) continue;
        if (seen.has(i.command)) dup.push(`${m.id}:${i.command}`);
        seen.add(i.command);
      }
    }
    expect(dup).toEqual([]);
  });

  it("a registered-but-unimplemented command is disabled, not runnable", () => {
    render(<App />);
    // placeholders for LATER milestones must be visibly greyed rather than
    // clickable no-ops (M6 landed find.*; M8 landed view.settings; B59 landed
    // view.toggleMinimap, so only the M9 export stays greyed)
    for (const id of ["view.exportHtml"]) {
      expect(commands.get(id), `${id} missing`).toBeTruthy();
      expect(commands.isEnabled(id), `${id} must be disabled until its milestone`).toBe(false);
    }
    // FR-ed-08 (B59): the minimap toggle is a real command now — it patches a
    // setting, so it is allowed with no document open, exactly like view.wordWrap
    expect(commands.isEnabled("view.toggleMinimap"), "view.toggleMinimap landed in B59").toBe(true);
    // FR-set-01 (B56): the settings panel is real now — enabled with no doc open
    expect(commands.isEnabled("view.settings"), "view.settings landed in M8").toBe(true);
    // find.* are real commands now (M6): registered; the doc-less state keeps
    // the in-doc ones disabled by design, while find.inFiles is always allowed
    for (const id of ["find.inDoc", "find.replace", "find.inFiles"]) {
      expect(commands.get(id), `${id} missing (M6)`).toBeTruthy();
    }
    expect(commands.isEnabled("find.inDoc"), "no doc open -> find.inDoc disabled").toBe(false);
    expect(commands.isEnabled("find.inFiles"), "global search opens the panel anytime").toBe(true);
  });

  it("the file/edit commands that should work are enabled with a doc open", async () => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(useTabs.getState().activeId).toBeTruthy());
    for (const id of ["file.save", "edit.undo", "edit.bold", "edit.heading2"]) {
      expect(commands.isEnabled(id), `${id} should be enabled`).toBe(true);
    }
  });
});

describe("every quick panel kind renders a panel", () => {
  const PANELS: [QuickPanelKind, string][] = [
    ["cmd", "cmd-palette"],
    ["file", "quick-open"],
    ["folder", "quick-folder"],
    ["line", "goto-line"],
    ["heading", "goto-heading"],
    ["settings", "settings"], // M8 FR-set-01
    ["about", "settings"], // F-16 关于页: the same dialog, opened on its third tab
  ];

  it("each kind set on the store produces a visible overlay", async () => {
    render(<App />);
    for (const [kind, testId] of PANELS) {
      // the store write comes from outside React, so the subscribed component
      // re-renders on the next tick — waitFor is the act boundary here
      useUi.getState().setQuickPanel(kind);
      await waitFor(() =>
        expect(screen.queryByTestId(testId), `quickPanel="${kind}" renders nothing (testid ${testId})`).toBeTruthy(),
      );
    }
    useUi.getState().setQuickPanel(null);
    await waitFor(() => {
      for (const [, testId] of PANELS) expect(screen.queryByTestId(testId)).toBeNull();
    });
  });

  it("the store kind union and the rendered kinds stay in sync", async () => {
    // guards against adding a kind to QuickPanelKind without building its panel
    const storesSrc = (await import("../src/app/stores.ts?raw")).default as string;
    const decl = /export type QuickPanelKind =([^;]*);/.exec(storesSrc);
    expect(decl, "QuickPanelKind declaration not found").toBeTruthy();
    const kinds = Array.from(decl![1]!.matchAll(/"([^"]+)"/g)).map((m) => m[1]!);
    expect(kinds.length).toBeGreaterThan(0);
    const rendered = PANELS.map(([k]) => k!);
    expect(rendered.slice().sort()).toEqual(kinds.slice().sort());
  });
});

describe("FR-nav-04 goto line (Ctrl+G)", () => {
  const open = async (): Promise<void> => {
    fireEvent.keyDown(window, { key: "g", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("goto-line")).toBeTruthy());
  };

  it("opens through the command bus and shows the line count", async () => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await open();
    expect(screen.getByTestId("goto-line-input")).toBeTruthy();
    expect(screen.getByTestId("goto-line-hint").textContent).toContain(String(DOC.split("\n").length));
  });

  it("typing a number moves the caret to that line and closes the panel", async () => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await open();
    const input = screen.getByTestId("goto-line-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("goto-line")).toBeNull();

    const { editorSessions } = await import("../src/editor/sessions");
    const id = useTabs.getState().activeId!;
    let line = 0;
    editorSessions.withView(id, (v) => (line = v.state.doc.lineAt(v.state.selection.main.head).number));
    expect(line).toBe(5);
  });

  it("clamps out-of-range and negative input instead of throwing", async () => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    const lines = DOC.split("\n").length;
    const { editorSessions } = await import("../src/editor/sessions");
    for (const raw of ["99999", "-3", "2:4", "abc"]) {
      await open();
      const input = screen.getByTestId("goto-line-input") as HTMLInputElement;
      fireEvent.change(input, { target: { value: raw } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(screen.queryByTestId("goto-line")).toBeNull());
      const id = useTabs.getState().activeId!;
      let line = 0;
      editorSessions.withView(id, (v) => (line = v.state.doc.lineAt(v.state.selection.main.head).number));
      expect(line).toBeGreaterThanOrEqual(1);
      expect(line).toBeLessThanOrEqual(lines);
    }
  });

  it("Escape closes without moving the caret", async () => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await open();
    fireEvent.keyDown(screen.getByTestId("goto-line-input"), { key: "Escape" });
    expect(screen.queryByTestId("goto-line")).toBeNull();
  });

  it("Mod+G still fires while the editor holds focus (INPUT_SAFE)", async () => {
    // the caret is in the CodeMirror contenteditable exactly when goto is wanted;
    // the keymap drops non-INPUT_SAFE bindings over inputs, which silently
    // disabled the shortcut for the one situation it exists for.
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
    const cm = screen.getByTestId("editor-input").querySelector(".cm-content") as HTMLElement;
    cm.focus();
    fireEvent.keyDown(cm, { key: "g", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("goto-line")).toBeTruthy());
    fireEvent.keyDown(cm, { key: "r", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("goto-heading")).toBeTruthy());
  });
});

describe("FR-nav-05 goto heading (Ctrl+R)", () => {
  const openDoc = async (): Promise<void> => {
    const { openFile } = await import("../src/fs/docs");
    render(<App />);
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(useOutline.getState().items.length).toBe(2));
  };

  it("opens through the command bus and lists the outline headings", async () => {
    await openDoc();
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("goto-heading")).toBeTruthy());
    expect(screen.getByTestId("goto-heading-row-mdh-0").textContent).toContain("Alpha");
    expect(screen.getByTestId("goto-heading-row-mdh-1").textContent).toContain("Beta Section");
  });

  it("filters fuzzily and highlights the matched characters", async () => {
    await openDoc();
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    const input = screen.getByTestId("goto-heading-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "bts" } });
    await waitFor(() => expect(screen.queryByTestId("goto-heading-row-mdh-0")).toBeNull());
    expect(screen.getByTestId("goto-heading-row-mdh-1")).toBeTruthy();
    expect(screen.getByTestId("goto-heading").querySelectorAll("b.quick__hit").length).toBeGreaterThan(0);
  });

  it("Enter jumps the caret to the heading line and marks it active", async () => {
    await openDoc();
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    const input = screen.getByTestId("goto-heading-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "beta" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("goto-heading")).toBeNull());
    expect(useOutline.getState().activeAnchorId).toBe("mdh-1");

    const { editorSessions } = await import("../src/editor/sessions");
    const id = useTabs.getState().activeId!;
    let line = 0;
    editorSessions.withView(id, (v) => (line = v.state.doc.lineAt(v.state.selection.main.head).number));
    expect(line).toBe(useOutline.getState().items[1]!.line);
  });

  it("arrow keys move the selection and Escape closes it", async () => {
    await openDoc();
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    const input = screen.getByTestId("goto-heading-input") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const rows = screen.getAllByTestId(/^goto-heading-row-/);
    expect(rows[1]!.className).toContain("quick__row--on");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("goto-heading")).toBeNull();
  });

  it("the menu item opens the same panel (the original dead path)", async () => {
    await openDoc();
    fireEvent.click(screen.getByTestId("menu-go"));
    await waitFor(() => expect(screen.getByTestId("menuitem-view.gotoHeading")).toBeTruthy());
    fireEvent.click(screen.getByTestId("menuitem-view.gotoHeading"));
    await waitFor(() => expect(screen.getByTestId("goto-heading")).toBeTruthy());
    expect(screen.getByTestId("goto-heading-row-mdh-0").textContent).toContain("Alpha");
  });

  it("a document with no headings says so instead of showing an empty list", async () => {
    render(<App />);
    useTabs.getState().openUntitled();
    await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
    expect(useOutline.getState().items).toHaveLength(0);
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("goto-heading")).toBeTruthy());
    expect(screen.getByTestId("goto-heading-empty").textContent).toContain("没有标题");
  });
});

describe("every overlay panel consumes the keys it handles", () => {
  /**
   * jsdom never runs a keypress's *default action*, so the corruption this guards
   * against is invisible to behaviour tests. In the exe, Enter in goto-line closed
   * the panel, focused the editor, and the still-unconsumed Enter then typed a
   * newline at the caret — a silent extra blank line that reached the user's saved
   * file (proved by Ctrl+S + diffing the on-disk sha1 against the baseline).
   *
   * `dispatchEvent()` returns false once preventDefault() has been called, so this
   * asserts the contract directly for every panel input. The four list panels share
   * `panels/quickPicker.tsx`, so their four keys are one implementation — but they are
   * still enumerated per panel, because a panel that later drops out of the shared
   * component must fail here rather than lose its coverage silently.
   */
  const PANELS: Array<[QuickPanelKind, string, string[]]> = [
    ["cmd", "cmd-input", ["Enter", "Escape", "ArrowUp", "ArrowDown"]],
    ["file", "quick-open-input", ["Enter", "Escape", "ArrowUp", "ArrowDown"]],
    ["folder", "quick-folder-input", ["Enter", "Escape", "ArrowUp", "ArrowDown"]],
    ["line", "goto-line-input", ["Enter", "Escape"]],
    ["heading", "goto-heading-input", ["Enter", "Escape", "ArrowUp", "ArrowDown"]],
  ];

  for (const [kind, inputTestid, keys] of PANELS) {
    for (const key of keys) {
      // one mount per key: Enter/Escape close the panel, and React's delegated
      // listener cannot see an event on an element it already unmounted
      it(`quickPanel="${kind}" preventDefaults "${key}"`, async () => {
        render(<App />);
        useUi.getState().setQuickPanel(kind);
        const input = await screen.findByTestId(inputTestid);
        const consumed = fireEvent.keyDown(input, { key });
        expect(consumed, `${inputTestid}: "${key}" left its default action to run`).toBe(false);
      });
    }
  }
});
