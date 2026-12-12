/**
 * §4.2 statusbar contract, right end: 行列 / 字数 / 编码 / 语言 / 模式 / 缩放.
 *
 * B55 closed the last two missing cells. Both must be *readouts*, not
 * decoration: they display state the app can already change by keyboard, so a
 * user can confirm a chord landed without reading the settings file. The zoom
 * cell is additionally clickable and performs Ctrl+Alt+0 (reset), which is what
 * keeps it from being a dead affordance (FR-nav-06).
 *
 * 编码 was added by 《03》 R-14 / 裁决 53 for the same reason the zoom cell exists:
 * the app already detects the line ending and the BOM on read, so the reading is
 * free — but FR-file-15 promises to *keep* it, and a promise with no readout is
 * one the user cannot check.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS, DEFAULT_FONT_SIZE } from "../src/app/settings";
import { runCommand } from "../src/app/commands";
import { openFile, useWorkspace } from "../src/fs/docs";

function bar(): HTMLElement {
  return screen.getByTestId("statusbar");
}

function zoomText(): string {
  return within(bar()).getByTestId("status-zoom").textContent ?? "";
}

beforeEach(async () => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  // reset() also clears the module-level patchedSinceLoad buffer, so a cap or a
  // font size patched by the previous test cannot be re-applied over this
  // test's settings when App's async load() resolves mid-test.
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear();
  setBridge(createWebBridge({ seed: { "a.md": "# hi\n", "notes.txt": "plain\n" } }));
  useWorkspace.getState().setRoot("/Root");
});

describe("§4.2 statusbar readouts", () => {
  it("shows 100% at the default font size and follows Ctrl+= / Ctrl+-", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/a.md");
    expect(DEFAULT_FONT_SIZE).toBe(14);
    expect(zoomText()).toBe("100%");
    await runCommand("view.zoomIn");
    await runCommand("view.zoomIn");
    await waitFor(() => expect(zoomText()).toBe(String(Math.round((16 / 14) * 100) + "%")));
    expect(useSettings.getState().settings.fontSize).toBe(16);
    await runCommand("view.zoomOut");
    await waitFor(() => expect(zoomText()).toBe(String(Math.round((15 / 14) * 100) + "%")));
  });

  it("clicking the zoom readout resets it, exactly like Ctrl+Alt+0", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/a.md");
    await runCommand("view.zoomIn");
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(15));
    fireEvent.click(within(bar()).getByTestId("status-zoom"));
    await waitFor(() => expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_FONT_SIZE));
    expect(zoomText()).toBe("100%");
    // the CSS custom property the editor reads is in sync with the readout
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--ed-font-size")).toBe("14px"),
    );
  });

  it("the 语言 cell follows settings.fileExtensions, not a hard-coded extension list", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    // FR-file-15: the default list *includes* txt, so a .txt document is edited as
    // Markdown here — the readout must agree with what the editor actually loaded
    await openFile("/Root/a.md");
    expect(within(bar()).getByTestId("status-lang").textContent).toBe("Markdown");
    await openFile("/Root/notes.txt");
    await waitFor(() => expect(within(bar()).getByTestId("status-lang").textContent).toBe("Markdown"));
    // drop txt from the list and the same open tab reports 纯文本: a live readout
    useSettings.getState().patch({ fileExtensions: ["md"] });
    await waitFor(() => expect(within(bar()).getByTestId("status-lang").textContent).toBe("纯文本"));
    // an untitled buffer is Markdown (FR-file-04), so the cell is never blank
    await runCommand("file.new");
    await waitFor(() => expect(within(bar()).getByTestId("status-lang").textContent).toBe("Markdown"));
  });

  it("the cell order on the right matches the contract (行列 / 字数 / 编码 / 语言 / 模式 / 缩放)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/a.md");
    await screen.findByTestId("status-cursor");
    const ids = Array.from(bar().querySelectorAll(".statusbar__right > *")).map((el) =>
      el.getAttribute("data-testid") ?? el.getAttribute("aria-label"),
    );
    expect(ids).toEqual([
      "status-cursor",
      "status-words",
      "status-reading",
      "status-encoding",
      "status-lang",
      "modeswitch",
      "status-zoom",
    ]);
  });

  it("the document-dependent cells disappear when no tab is open", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(within(bar()).queryByTestId("status-cursor")).not.toBeInTheDocument();
    expect(within(bar()).queryByTestId("status-lang")).not.toBeInTheDocument();
    // 《03》 R-14: a readout about *this file's* bytes has nothing to say about no file
    expect(within(bar()).queryByTestId("status-encoding")).not.toBeInTheDocument();
    // app-level readouts stay: mode switch and zoom describe the shell, not a doc
    expect(within(bar()).getByTestId("modeswitch")).toBeInTheDocument();
    expect(within(bar()).getByTestId("status-zoom")).toBeInTheDocument();
  });
});
