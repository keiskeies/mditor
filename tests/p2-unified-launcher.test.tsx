/**
 * F-22 统一启动器 (《01》 §6.3 「统一启动器（Ctrl+P 文件 + Ctrl+Shift+P 命令 + `>` 前缀）」).
 *
 * The two chords stay (《00》 FR-file-14 / FR-nav-03 pin them, 附录 A is frozen by
 * 裁决 41), and each box already behaves as it should — so the unification is the
 * `>` prefix, and everything asserted here is about the *handoff*, which is the only
 * part that can be wrong:
 *
 *  - the prefix must move the line, not a copy of it, and the receiving box must show
 *    it (a hidden mode is an invisible mode: 「I typed > and my filename vanished」),
 *  - the switch must be reversible with one Backspace, because that is the only way
 *    out that a user who typed `>` by accident will find,
 *  - each seed is read exactly once — otherwise a later `Ctrl+Shift+P` resurrects a
 *    dead query, which is the same class of bug as a stale find-bar selection.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { useWorkspace } from "../src/fs/docs";
import { useQuick } from "../src/fs/quickOpen";
import { useTree } from "../src/fs/tree";
import { commands } from "../src/app/commands";
import { App } from "../src/App";
import { t } from "../src/i18n";

const FILE_ROW = "quick-open-row-alpha.md";

function openQuick() {
  fireEvent.keyDown(window, { key: "p", ctrlKey: true });
  return screen.getByTestId("quick-open-input") as HTMLInputElement;
}

function openPalette() {
  fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
  return screen.getByTestId("cmd-input") as HTMLInputElement;
}

function type(el: HTMLInputElement, value: string): void {
  fireEvent.change(el, { target: { value } });
}

function rowCount(): number {
  return document.querySelectorAll(".quick__list .quick__row").length;
}

/** Wait for the box the launcher currently owns, and return its line. */
async function lineOf(testId: string): Promise<HTMLInputElement> {
  await waitFor(() => expect(screen.getByTestId(testId)).toBeTruthy());
  return screen.getByTestId(testId) as HTMLInputElement;
}

beforeEach(async () => {
  const b = createWebBridge({ seed: { "alpha.md": "# Alpha\n\nbody\n", "beta.md": "# Beta\n" } });
  setBridge(b);
  await b.watchRoot("/Root");
  useWorkspace.getState().setRoot("/Root");
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  await useQuick.getState().load("/Root");
  localStorage.clear();
  useTabs.getState().closeAll();
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", sidebarOpen: true });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("menubar")).toBeTruthy());
});

afterEach(() => cleanup());

describe("launcher: the `>` prefix switches the box", () => {
  it("shows what the file box was showing, with the prefix kept on the line", async () => {
    const file = openQuick();
    type(file, ">放大");
    const cmd = await lineOf("cmd-input");
    expect(cmd.value).toBe(">放大");
    expect(useUi.getState().quickPanel).toBe("cmd");
    // the file list is gone, not layered underneath
    expect(screen.queryByTestId("quick-open-input")).toBeNull();
  });

  it("matches what follows the prefix, not the prefix", async () => {
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    const ids = Array.from(document.querySelectorAll<HTMLElement>(".quick__row")).map((r) => r.dataset.cmd);
    expect(ids).toContain("view.zoomIn");
    expect(ids.length).toBeLessThan(20); // filtered, not the whole grouped table
  });

  it("runs the command picked after the prefix", async () => {
    const before = useSettings.getState().settings.fontSize;
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Enter" });
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBeGreaterThan(before));
    expect(useUi.getState().quickPanel).toBeNull();
  });

  it("a bare `>` opens the command list as the grouped table of contents", async () => {
    type(openQuick(), ">");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    expect(screen.getByTestId("cmd-list").getAttribute("data-grouped")).toBe("1");
    expect(document.querySelectorAll(".quick__group").length).toBeGreaterThan(0);
    // the grouped view lists every registered command exactly once (§5.1 row contract)
    expect(rowCount()).toBe(commands.list().length);
    expect(screen.queryByTestId("cmd-no-match-hint")).toBeNull();
  });
});

describe("launcher: the switch reverses", () => {
  it("one Backspace returns the line to the file box", async () => {
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    const cmd = await lineOf("cmd-input");
    expect(cmd.value).toBe(">放大");
    type(cmd, "放大"); // Backspace removes the only character of the prefix
    const file = await lineOf("quick-open-input");
    expect(file.value).toBe("放大");
    expect(useUi.getState().quickPanel).toBe("file");
  });

  it("a command run from a `>` line never puts the prefix back in the file box", async () => {
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Enter" });
    await waitFor(() => expect(useUi.getState().quickPanel).toBeNull());
    expect(useUi.getState().launcherSeed).toBe("");
    type(openQuick(), ""); // reopen with the chord: an empty box, not a stale query
    await waitFor(() => expect((screen.getByTestId("quick-open-input") as HTMLInputElement).value).toBe(""));
  });

  it("a fresh Ctrl+Shift+P is empty even after a `>` handoff", async () => {
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Escape" });
    await waitFor(() => expect(useUi.getState().quickPanel).toBeNull());
    expect((openPalette()).value).toBe("");
  });

  it("a fresh Ctrl+P is empty after the line was handed to the palette", async () => {
    type(openQuick(), ">放大");
    await waitFor(() => expect(screen.getByTestId("cmd-input")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("cmd-input"), { key: "Escape" });
    await waitFor(() => expect(useUi.getState().quickPanel).toBeNull());
    expect(openQuick().value).toBe("");
  });
});

describe("launcher: the file half still works", () => {
  it("typing without the prefix still lists files", async () => {
    const file = openQuick();
    type(file, "alpha");
    await waitFor(() => expect(screen.getByTestId(FILE_ROW)).toBeTruthy());
    expect(screen.queryByTestId("cmd-input")).toBeNull();
    expect(useUi.getState().quickPanel).toBe("file");
  });

  it("says the prefix is there, so the affordance is discoverable", () => {
    const file = openQuick();
    expect(file.getAttribute("placeholder")).toContain(">");
    expect(t("quick.filePlaceholder")).toContain(">");
  });

  it("a literal `>` typed in the palette stays put instead of bouncing back", async () => {
    const cmd = openPalette();
    type(cmd, ">");
    await waitFor(() => expect(useUi.getState().quickPanel).toBe("cmd"));
    expect((screen.getByTestId("cmd-input") as HTMLInputElement).value).toBe(">");
    expect(screen.queryByTestId("quick-open-input")).toBeNull();
  });
});
