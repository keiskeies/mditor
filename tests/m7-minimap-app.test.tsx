/**
 * FR-ed-08 (B59) — the minimap *in the app*: where it mounts and what turns it off.
 *
 * The pure layer and the component have their own suites; what only an App mount can
 * prove is the wiring:
 *   - the column belongs to the text pane and appears exactly when `settings.showMinimap`
 *     is on (default on, FR-ed-08), and never when there is no tab (the welcome page has
 *     no editor to mirror);
 *   - it sits between the CodeMirror host and the split divider, so the split ratio keeps
 *     its documented meaning — the preview's share of the host, unaffected by B59;
 *   - the palette command 切换缩略图 and the 视图 menu row drive the same setting, and the
 *     setting is what `settings.json` records (no second source of truth).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { MENUS } from "../src/panels/menuBar";
import { commands, runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";

const DOC = "# Alpha\n\nbody text\n\n## Beta\n\nlast\n";

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true });
});

async function openTab(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
}

describe("FR-ed-08 mounting in the editor area", () => {
  it("is on by default and mounted next to the CodeMirror host", async () => {
    expect(DEFAULT_SETTINGS.showMinimap).toBe(true);
    await openTab();
    const mm = screen.getByTestId("minimap");
    expect(mm.getAttribute("data-tab")).toBe(useTabs.getState().activeId);
    // DOM order is the layout: text pane → minimap → divider → preview. Inserting it
    // anywhere else would silently redefine what `splitRatio` divides.
    // F-14 wrapped the CodeMirror host in `.editor-area__pane` (the find bar's anchor), so
    // the split's first child is now that pane rather than the host itself; the host being
    // *inside* it is what keeps the ratio dividing the same box.
    const host = screen.getByTestId("editor-input");
    const pane = screen.getByTestId("editor-pane");
    expect(pane.contains(host)).toBe(true);
    const split = screen.getByTestId("editor-split");
    const kids = Array.from(split.children);
    expect(kids.indexOf(mm)).toBe(kids.indexOf(pane) + 1);
    const divider = screen.queryByTestId("split-divider");
    if (divider) expect(kids.indexOf(mm)).toBeLessThan(kids.indexOf(divider));
  });

  it("disappears when the setting is off, and the editor is untouched", async () => {
    await openTab();
    expect(screen.getByTestId("minimap")).toBeTruthy();
    useSettings.getState().patch({ showMinimap: false });
    await waitFor(() => expect(screen.queryByTestId("minimap")).toBeNull());
    // the text pane survives: this is a pure overlay, not part of the editor
    expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy();
    useSettings.getState().patch({ showMinimap: true });
    await waitFor(() => expect(screen.getByTestId("minimap")).toBeTruthy());
  });

  it("is absent on the welcome page, where there is no document to mirror", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    expect(screen.queryByTestId("minimap")).toBeNull();
  });

  it("follows the active tab, so its picture is the visible document's", async () => {
    await openTab();
    const first = useTabs.getState().activeId!;
    await runCommand("file.new");
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(2));
    await waitFor(() => expect(screen.getByTestId("minimap").getAttribute("data-tab")).not.toBe(first));
    const second = useTabs.getState().activeId!;
    fireEvent.click(screen.getByTestId(`tab-${first}`));
    await waitFor(() => expect(screen.getByTestId("minimap").getAttribute("data-tab")).toBe(first));
    expect(second).not.toBe(first);
  });
});

describe("FR-ed-08 the setting has exactly one control surface", () => {
  it("the command bus toggles it, and the command is registered live", async () => {
    await openTab();
    expect(commands.get("view.toggleMinimap")).toBeTruthy();
    expect(commands.isEnabled("view.toggleMinimap")).toBe(true);
    const before = useSettings.getState().settings.showMinimap;
    await runCommand("view.toggleMinimap");
    expect(useSettings.getState().settings.showMinimap).toBe(!before);
    await runCommand("view.toggleMinimap");
    expect(useSettings.getState().settings.showMinimap).toBe(before);
  });

  it("视图 lists it, right after 自动换行, with no invented accelerator", () => {
    const view = MENUS.find((m) => m.id === "view")!;
    const idx = view.items.findIndex((i) => i.command === "view.toggleMinimap");
    expect(idx).toBeGreaterThan(-1);
    const wrap = view.items.findIndex((i) => i.command === "view.wordWrap");
    expect(idx).toBe(wrap + 1);
    // appendix A assigns no chord to it: a menu row with a made-up accelerator would
    // contradict the keymap contract (ruling: displayed chords must exist in the table)
    expect(view.items[idx]!.accel ?? null).toBeNull();
  });

  it("clicking 视图 → 切换缩略图 hides the column and persists to settings.json", async () => {
    await openTab();
    fireEvent.click(screen.getByTestId("menu-view"));
    await waitFor(() => expect(screen.getByTestId("menuitem-view.toggleMinimap")).toBeTruthy());
    fireEvent.click(screen.getByTestId("menuitem-view.toggleMinimap"));
    await waitFor(() => expect(screen.queryByTestId("minimap")).toBeNull());
    await waitFor(
      () => expect(localStorage.getItem("mditor:settings.json")).toContain('"showMinimap": false'),
      { timeout: 3000 },
    );
  });

  it("the settings panel's 编辑器 group drives the same value as the command", async () => {
    await openTab();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    const box = within(screen.getByTestId("set-showMinimap")).getByRole("checkbox");
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(useSettings.getState().settings.showMinimap).toBe(false);
    await waitFor(() => expect(screen.queryByTestId("minimap")).toBeNull());
    await waitFor(
      () => expect(localStorage.getItem("mditor:settings.json")).toContain('"showMinimap": false'),
      { timeout: 3000 },
    );
  });
});
