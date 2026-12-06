/**
 * M2 e2e-ish checks: the edit.* command bus drives the mounted CodeMirror
 * editor (menus/palette/keymap all share these commands), and the three view
 * modes switch on the very same instance without loss.
 */
import { describe, it, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { App } from "../src/App";
import { editorSessions } from "../src/editor/sessions";
import { useTabs, useMode } from "../src/app/stores";
import { commands, runCommand } from "../src/app/commands";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";

describe("edit commands drive the CM editor", () => {
  it("edit.bold wraps the selection; edit.undo reverts it (menu path, FR-ed-01)", async () => {
    setBridge(createWebBridge({ seed: { "d.md": "hello world" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "e1", path: "/Root/d.md", name: "d.md" });
    await waitFor(() => expect(editorSessions.get(id)?.view).toBeTruthy());
    editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 0, head: 5 } }));

    expect(commands.isEnabled("edit.bold")).toBe(true);
    runCommand("edit.bold");
    await waitFor(() => expect(editorSessions.getText(id)).toBe("**hello** world"));
    expect(useTabs.getState().byId(id)!.dirty).toBe(true);

    runCommand("edit.undo");
    await waitFor(() => expect(editorSessions.getText(id)).toBe("hello world"));
  });

  it("edit.heading2 applies to the caret line", async () => {
    setBridge(createWebBridge({ seed: { "h.md": "Title\nbody" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "e2", path: "/Root/h.md", name: "h.md" });
    await waitFor(() => expect(editorSessions.get(id)?.view).toBeTruthy());
    editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 3 } }));
    runCommand("edit.heading2");
    await waitFor(() => expect(editorSessions.getText(id)).toBe("## Title\nbody"));
  });

  it("edit commands are disabled when no tab is open", () => {
    expect(commands.get("edit.bold")).toBeTruthy();
    expect(commands.isEnabled("edit.bold")).toBe(false);
  });

  it("mode switch keeps the same doc and marks the editor area (FR-view-01..04)", async () => {
    setBridge(createWebBridge({ seed: { "m.md": "# one\ntwo" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "e3", path: "/Root/m.md", name: "m.md" });
    await waitFor(() => expect(editorSessions.get(id)?.view).toBeTruthy());
    editorSessions.withView(id, (v) => v.dispatch({ changes: { from: 0, insert: "X" } }));
    expect(editorSessions.getText(id)).toBe("X# one\ntwo");

    for (const m of ["split", "live", "source"] as const) {
      useMode.getState().setMode(m);
      const area = await screen.findByTestId("editor-area");
      expect(area.getAttribute("data-mode")).toBe(m);
    }
    // doc untouched by the round-trip through all three modes
    expect(editorSessions.getText(id)).toBe("X# one\ntwo");
    // and the same single editor instance is still mounted
    expect(document.querySelectorAll(".cm-content")).toHaveLength(1);
  });

  it("typing (dispatched edits) marks dirty, shows the dot, and drives the line:col readout", async () => {
    setBridge(createWebBridge({ seed: { "k.md": "abc" } }));
    render(<App />);
    await screen.findByTestId("app-shell");
    const id = useTabs.getState().open({ id: "e4", path: "/Root/k.md", name: "k.md" });
    await waitFor(() => expect(editorSessions.get(id)?.view).toBeTruthy());
    editorSessions.withView(id, (v) =>
      v.dispatch({ changes: { from: 3, insert: "def" } }),
    );
    await waitFor(() => expect(useTabs.getState().byId(id)!.dirty).toBe(true));
    expect(document.querySelector(".tab__dot--dirty")).toBeTruthy();
    const st = editorSessions.get(id)!.state;
    expect(st.doc.toString()).toBe("abcdef");
    // line/col readout follows the selection in the statusbar
    editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 5 } }));
    await waitFor(() => expect(document.querySelector(".statusbar__info")?.textContent ?? document.body.textContent).toMatch(/1:6/));
  });
});
