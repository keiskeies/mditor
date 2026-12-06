/**
 * M6 find bar end-to-end through the real shell (FR-search-01/02/03/05 +
 * Appendix A keys + the B31 preventDefault contract).
 *
 * The app is mounted for real (web bridge + CodeMirror view in jsdom), so the
 * command registry, keymap, find field and React bar all move together — the
 * only way to catch the class of bug where the bar and the field disagree.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { useSettings } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useOutline } from "../src/app/stores";
import { currentFindState, readFindState, restoreFindMemory, setRememberedFind } from "../src/app/findOps";
import { SUBLIME_BINDINGS } from "../src/app/keymap";
import { editorSessions } from "../src/editor/sessions";

const DOC = "alpha beta gamma\nbeta again\nBETA shout\nbeta end\n";
// NOTE the deliberately case-mixed corpus: the default flags are
// case-INsensitive, so "beta" has FOUR matches (including "BETA").

beforeEach(async () => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files" });
  useOutline.getState().clear();
});

async function mountWithDoc() {
  await openFile("/Root/alpha.md");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("editor-split")).toBeTruthy());
  const tabId = useTabs.getState().activeId!;
  await waitFor(() => expect(editorSessions.withView(tabId, () => undefined)).toBe(true));
  return tabId;
}

function contentAttr(tabId: string, name: string): string {
  let v = "";
  editorSessions.withView(tabId, (view) => {
    v = view.contentDOM.getAttribute(name) ?? "";
  });
  return v;
}

function typePattern(text: string) {
  const input = screen.getByTestId("findbar-pattern") as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
}

describe("find bar (FR-search-01)", () => {
  it("Ctrl+F command opens the bar and typing counts matches live", async () => {
    const tabId = await mountWithDoc();
    expect(screen.queryByTestId("findbar")).toBeNull();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4"));
    await waitFor(() => expect((screen.getByTestId("findbar-count").textContent ?? "").includes("4")).toBe(true));
  });

  it("Enter walks matches with wrap; Shift+Enter walks back", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4"));
    const active = () => Number(contentAttr(tabId, "data-find-active"));
    const count = () => screen.getByTestId("findbar-count").textContent ?? "";
    expect(active()).toBe(0); // caret at 0 -> pointer seeds on the first match
    // B42: the count label must follow the pointer through the COMMAND path
    // (F3 / menu), not only the bar's own buttons. stepFind used to call
    // uiBridge.refresh() *inside* withView, where the session state is still
    // the pre-dispatch one, so the exe showed "1/4" forever while F3 moved the
    // selection. Asserting the label here closes that coverage hole.
    await waitFor(() => expect(count()).toBe("1/4"));
    await runCommand("find.next");
    await waitFor(() => expect(active()).toBe(1));
    await waitFor(() => expect(count()).toBe("2/4"));
    await runCommand("find.next");
    await waitFor(() => expect(active()).toBe(2));
    await waitFor(() => expect(count()).toBe("3/4"));
    await runCommand("find.next");
    await waitFor(() => expect(active()).toBe(3));
    await waitFor(() => expect(count()).toBe("4/4"));
    await runCommand("find.next"); // wrap
    await waitFor(() => expect(active()).toBe(0));
    await waitFor(() => expect(count()).toBe("1/4"));
    await runCommand("find.prev"); // wrap back to the end
    await waitFor(() => expect(active()).toBe(3));
    await waitFor(() => expect(count()).toBe("4/4"));
    // the editor selection sits on the active match
    let sel = [0, 0];
    editorSessions.withView(tabId, (v) => {
      const r = v.state.selection.main;
      sel = [r.from, r.to];
    });
    expect(DOC.slice(sel[0], sel[1])).toBe("beta");
  });

  it("case / word / regex toggles change the match set", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("BETA");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4")); // case-insensitive default
    fireEvent.click(screen.getByTestId("findbar-tog-case"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("1"));
    fireEvent.click(screen.getByTestId("findbar-tog-case"));
    typePattern("bet");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4")); // substring of BETA too
    fireEvent.click(screen.getByTestId("findbar-tog-word"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("0"));
    fireEvent.click(screen.getByTestId("findbar-tog-word"));
    typePattern("^beta end$");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("0")); // literal mode
    fireEvent.click(screen.getByTestId("findbar-tog-regex"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("1")); // per-line anchors (gm)
  });

  it("an invalid regex shows an error state instead of crashing", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.inDoc");
    fireEvent.click(screen.getByTestId("findbar-tog-regex"));
    typePattern("(unclosed");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("0"));
    expect(currentFindState().error).toContain("Invalid regular expression");
  });

  it("Escape closes the bar but the query is remembered for the next open (FR-search-05)", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("gamma");
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("1"));
    fireEvent.keyDown(screen.getByTestId("findbar-pattern"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("findbar")).toBeNull());
    // closed bar paints nothing (FR-search-05: query kept, spans dropped)
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("0"));
    await runCommand("find.inDoc");
    await waitFor(() => expect((screen.getByTestId("findbar-pattern") as HTMLInputElement).value).toBe("gamma"));
  });

  it("memory restored from settings seeds the bar and its flags (FR-search-05)", async () => {
    const tabId = await mountWithDoc();
    // the write path: remembering is persisted through settings
    setRememberedFind({ pattern: "gamma", replace: "", flags: { caseSensitive: true, wholeWord: false, regex: false } });
    await waitFor(() => expect(useSettings.getState().settings.findMemory.pattern).toBe("gamma"));
    // a restart would replay restoreFindMemory() after load(); emulate it by
    // patching settings the way an on-disk file would and re-reading
    useSettings.getState().patch({
      findMemory: { pattern: "beta end", replace: "Z", flags: { caseSensitive: false, wholeWord: true, regex: false } },
    });
    restoreFindMemory();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    expect((screen.getByTestId("findbar-pattern") as HTMLInputElement).value).toBe("beta end");
    // whole-word flag came back with it: "beta end" is one whole-word line
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("1"));
  });

  it("prefills from the selection when opening (FR-search-03)", async () => {
    const tabId = await mountWithDoc();
    editorSessions.withView(tabId, (v) => {
      const at = DOC.indexOf("again");
      v.dispatch({ selection: { anchor: at, head: at + 5 } });
    });
    await runCommand("find.inDoc");
    await waitFor(() => expect((screen.getByTestId("findbar-pattern") as HTMLInputElement).value).toBe("again"));
  });
});

describe("replace (FR-search-02)", () => {
  it("replace all is ONE undo step", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.replace");
    await waitFor(() => expect(screen.getByTestId("findbar-replace")).toBeTruthy());
    typePattern("beta");
    const rep = screen.getByTestId("findbar-replace") as HTMLInputElement;
    fireEvent.change(rep, { target: { value: "BET" } });
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4"));
    fireEvent.click(screen.getByTestId("findbar-replace-all"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("0"));
    let text = "";
    editorSessions.withView(tabId, (v) => {
      text = v.state.doc.toString();
    });
    // case-insensitive default: BETA is replaced too (asserted explicitly in
    // the engine suite; here the point is one-transaction + count)
    expect(text).toBe("alpha BET gamma\nBET again\nBET shout\nBET end\n");
    // one undo reverts ALL four replacements
    await runCommand("edit.undo");
    await waitFor(() => {
      let t2 = "";
      editorSessions.withView(tabId, (v) => (t2 = v.state.doc.toString()));
      expect(t2).toBe(DOC);
    });
  });

  it("replace one advances to the next match (no skipping)", async () => {
    const tabId = await mountWithDoc();
    await runCommand("find.replace");
    await waitFor(() => expect(screen.getByTestId("findbar-replace-one")).toBeTruthy());
    typePattern("beta");
    const rep = screen.getByTestId("findbar-replace") as HTMLInputElement;
    fireEvent.change(rep, { target: { value: "X" } });
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("4"));
    fireEvent.click(screen.getByTestId("findbar-replace-one"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("3"));
    fireEvent.click(screen.getByTestId("findbar-replace-one"));
    await waitFor(() => expect(contentAttr(tabId, "data-find-matches")).toBe("2"));
    let text = "";
    editorSessions.withView(tabId, (v) => (text = v.state.doc.toString()));
    // the first two matches (line 1 + line 2) became X; the pointer moved on
    expect(text).toBe("alpha X gamma\nX again\nBETA shout\nbeta end\n");
  });
});

describe("B31 preventDefault contract (keymap + bar)", () => {
  it("every binding's key is preventDefault-ed, and an unbound key is not", async () => {
    await mountWithDoc();
    // The global keymap captures on window and preventDefaults any key it
    // recognises. The exe smoke proved a second, invisible failure mode: the
    // WebView2 host swallows browser accelerator keys (F3, Ctrl+P, ...) BEFORE
    // the page sees them, so preventDefault is never even reached (B43).
    const press = (init: KeyboardEventInit) => {
      const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    // bound keys (appendix A subset incl. the WebView2-swallowed ones)
    for (const init of [
      { key: "F3" },
      { key: "F3", shiftKey: true },
      { key: "p", ctrlKey: true },
      { key: "P", ctrlKey: true, shiftKey: true },
      { key: "w", ctrlKey: true },
      { key: "g", ctrlKey: true },
      { key: "r", ctrlKey: true },
      { key: "s", ctrlKey: true },
      { key: "f", ctrlKey: true },
      { key: "h", ctrlKey: true },
    ] as KeyboardEventInit[]) {
      expect(press(init), `bound ${JSON.stringify(init)}`).toBe(true);
    }
    // keys that are definitely not bound anywhere
    expect(press({ key: "F7" })).toBe(false);
    expect(press({ key: "q", altKey: true })).toBe(false);
  });

  it("F3 / Shift+F3 are consumed while the bar is open, ignored while closed", async () => {
    await mountWithDoc();
    const closedKey = () => {
      const ev = new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(closedKey()).toBe(true); // the global handler preventDefaults the bound key
    expect(commands.isEnabled("find.next"), "closed bar -> find.next disabled").toBe(false);
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(commands.isEnabled("find.next")).toBe(true));
    const tabId = useTabs.getState().activeId!;
    const active = () => Number(contentAttr(tabId, "data-find-active"));
    const first = active();
    const ev = new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true); // B31
    await waitFor(() => expect(active()).toBe(first + 1));
    const ev2 = new KeyboardEvent("keydown", { key: "F3", shiftKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(true);
    await waitFor(() => expect(active()).toBe(first));
  });

  it("Enter inside the bar is consumed (no newline, no palette)", async () => {
    await mountWithDoc();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    screen.getByTestId("findbar-pattern").dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true); // B31
    expect(useUi.getState().quickPanel).toBeNull();
  });
});

describe("browser-accelerator keyset must be app-owned (B43)", () => {
  // The exe showed WebView2 intercepting browser accelerator keys (F3, Ctrl+P,
  // Ctrl+W ...) before the page saw them. Any key that appendix A claims must
  // therefore be present in the keymap, otherwise the host action wins in
  // production while jsdom stays green. This test pins the overlap set.
  const APP_OWNED_BROWSER_KEYS: Array<{ key: string; ctrl?: boolean; shift?: boolean }> = [
    { key: "f", ctrl: true }, // Ctrl+F
    { key: "h", ctrl: true }, // Ctrl+H
    { key: "f", ctrl: true, shift: true }, // Ctrl+Shift+F
    { key: "p", ctrl: true }, // Ctrl+P quick open (Sublime binding)
    { key: "p", ctrl: true, shift: true }, // Ctrl+Shift+P command palette
    { key: "w", ctrl: true }, // Ctrl+W close tab
    { key: "w", ctrl: true, shift: true }, // Ctrl+Shift+W close window (appendix A)
    { key: "n", ctrl: true }, // Ctrl+N new file
    { key: "F3" },
    { key: "F3", shift: true },
  ];

  it("appendix A binds every browser-accelerator key MDitor claims", () => {
    for (const k of APP_OWNED_BROWSER_KEYS) {
      const mods: string[] = [];
      if (k.ctrl) mods.push("Mod");
      if (k.shift) mods.push("Shift");
      const accel = [...mods, k.key.length === 1 ? k.key.toUpperCase() : k.key].join("+");
      const found = SUBLIME_BINDINGS.some((b) => b.accelerator === accel);
      expect(found, `appendix A must bind ${accel} (else WebView2 keeps it)`).toBe(true);
    }
  });
});

describe("host-delivered accelerators (WebView2 F3, B43)", () => {
  // In the Windows exe WebView2 keeps F3/Shift+F3 for its own Find-on-Page: the
  // KEY_DOWN never reaches the page even with AreBrowserAcceleratorKeysEnabled
  // (false) — the host only receives the KEY_UP — so the host calls
  // window.__mditorHostAccel("F3", shift) instead. jsdom exercises that path.
  type HostWindow = Window & { __mditorHostAccel?: (key: string, shift?: boolean) => void };
  const host = () => window as HostWindow;

  it("window.__mditorHostAccel is installed by the shell", async () => {
    await mountWithDoc();
    expect(typeof host().__mditorHostAccel).toBe("function");
  });

  it("host delivery walks matches and honours the command gate", async () => {
    await mountWithDoc();
    const tabId = useTabs.getState().activeId!;
    const active = () => Number(contentAttr(tabId, "data-find-active"));
    // closed bar: the host hook must not conjure a find state (gate inherited)
    host().__mditorHostAccel!("F3", false);
    await new Promise((r) => setTimeout(r, 0));
    expect(contentAttr(tabId, "data-find-matches")).toBe("0");

    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(commands.isEnabled("find.next")).toBe(true));
    const first = active();
    host().__mditorHostAccel!("F3", false);
    await waitFor(() => expect(active()).toBe(first + 1));
    host().__mditorHostAccel!("F3", true);
    await waitFor(() => expect(active()).toBe(first));
  });

  it("page-side Shift tracking resolves the direction when the host says false", async () => {
    // The exe's host observes the press at KEY_UP, where its own Shift reading
    // can already be stale; the keymap tracks Shift itself and must win.
    await mountWithDoc();
    const tabId = useTabs.getState().activeId!;
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(commands.isEnabled("find.prev")).toBe(true));
    const active = () => Number(contentAttr(tabId, "data-find-active"));
    // step forward once so "back" cannot be confused with wrapping
    host().__mditorHostAccel!("F3", false);
    await waitFor(() => expect(active()).toBeGreaterThan(0));
    const here = active();
    // a real Shift press (its own keydown/keyup do reach the page), then a host
    // delivery that claims no Shift: the page-side tracker must win
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    host().__mditorHostAccel!("F3", false);
    await new Promise((r) => setTimeout(r, 30));
    expect(active()).toBe(here - 1);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
    // and with Shift released, the same host call steps forward again
    host().__mditorHostAccel!("F3", false);
    await new Promise((r) => setTimeout(r, 30));
    expect(active()).toBe(here);
  });

  it("a native keydown right after a host delivery does not double-fire", async () => {
    await mountWithDoc();
    const tabId = useTabs.getState().activeId!;
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(commands.isEnabled("find.next")).toBe(true));
    const first = Number(contentAttr(tabId, "data-find-active"));
    // host runs the command, and this (hypothetical) runtime ALSO delivered the
    // matching keydown: the claim window must absorb it.
    host().__mditorHostAccel!("F3", false);
    const ev = new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 30));
    expect(Number(contentAttr(tabId, "data-find-active"))).toBe(first + 1); // exactly once
    // a *different* command is not covered by the claim, so its own keydown is
    // still handled normally after the host delivered Shift+F3
    host().__mditorHostAccel!("F3", true);
    await new Promise((r) => setTimeout(r, 30));
    expect(Number(contentAttr(tabId, "data-find-active"))).toBe(first);
    const ev2 = new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true });
    window.dispatchEvent(ev2);
    await new Promise((r) => setTimeout(r, 30));
    expect(Number(contentAttr(tabId, "data-find-active"))).toBe(first + 1);
  });
});

describe("per-tab find state (FR-search-05)", () => {
  it("the open bar follows the active tab; each document computes its own matches", async () => {
    setBridge(
      createWebBridge({
        seed: { "a.md": "beta beta\n", "b.md": "beta\nbeta beta beta\n" },
      }),
    );
    await openFile("/Root/a.md");
    const tabA = useTabs.getState().activeId!;
    await openFile("/Root/b.md");
    const tabB = useTabs.getState().activeId!;
    render(<App />);
    await waitFor(() => expect(editorSessions.withView(tabB, () => undefined)).toBe(true));
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    typePattern("beta");
    await waitFor(() => expect(contentAttr(tabB, "data-find-matches")).toBe("4"));
    // the bar is a global widget (Sublime/VS Code): switching tabs KEEPS it
    // open and re-applies the query to the new document; each document
    // computes its own match list, and switching back restores b's view
    useTabs.getState().setActive(tabA);
    await waitFor(() => expect(contentAttr(tabA, "data-find-matches")).toBe("2"));
    useTabs.getState().setActive(tabB);
    await waitFor(() => expect(contentAttr(tabB, "data-find-matches")).toBe("4"));
    // closing is global too: no document keeps painted matches. tabA is
    // detached right now (tabB is active), so read both through the field.
    fireEvent.keyDown(screen.getByTestId("findbar-pattern"), { key: "Escape" });
    await waitFor(() => expect(readFindState(tabB).open).toBe(false));
    expect(readFindState(tabA).open).toBe(false);
    expect(readFindState(tabA).spans.length).toBe(0);
    expect(readFindState(tabB).spans.length).toBe(0);
  });
});
