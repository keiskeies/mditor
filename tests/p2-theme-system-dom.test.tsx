/**
 * F-16 主题预设 — 「跟随系统」的渲染半边（《01》 §6.3, §7 验收 「主题支持"跟随系统"」）；
 * 纯模型半边在 `p2-theme-system-contract.test.ts`。
 *
 * The contract test proves the resolver answers correctly. That is not the user-visible
 * promise: the promise is that a mounted app *paints* the answer and keeps painting it when the
 * OS changes underneath. So every assertion here goes through the real shell: `<App/>` booted
 * behind a fake `matchMedia`, then `data-theme` / `data-theme-id` / the export stylesheet read
 * back from what the mount actually produced.
 *
 * The failure this catches is the split-brain kind: a resolver that is correct in isolation but
 * wired to nothing, or wired to `settings.theme` (a preference) instead of the resolved value.
 * An OS flip under 跟随系统 does not touch `settings.json`, so a component subscribed to the
 * settings store keeps the old palette forever — with no error anywhere.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { runCommand } from "../src/app/commands";
import { useTabs, useUi, useMode, nextTabId } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useWorkspace } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, type MBridge } from "../src/bridge/index";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings";
import { useTheme } from "../src/app/themeMode";
import { editorSessions } from "../src/editor/sessions";
import { exportActiveHtml } from "../src/fs/exportHtml";
import { installFakeOs, type FakeOs } from "./fakeOsTheme";

let os: FakeOs | null = null;
let b: MBridge;
let lastRender: { unmount: () => void } | null = null;

beforeEach(() => {
  __resetSessionGate();
  b = createWebBridge({ seed: { "/Root/a.md": "# Title\n\nhello **world**\n" } });
  setBridge(b);
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files" });
  document.documentElement.removeAttribute("data-theme");
  useTheme.setState({ resolved: "dark" });
});

afterEach(() => {
  lastRender?.unmount();
  lastRender = null;
  for (const t of useTabs.getState().tabs) editorSessions.detach(t.id);
  useTabs.setState({ tabs: [], activeId: null });
  os?.restore();
  os = null;
});

/** Boot the shell with a persisted preference, the way a real launch reads it from disk. */
async function bootWith(theme: string, dark: boolean) {
  os = installFakeOs({ dark });
  // The store reads `settings.json` on mount, so the preference has to be on disk before boot —
  // a `setState` here would be overwritten by the async load and the test would silently check
  // the default palette instead of the one under test.
  localStorage.setItem("mditor:settings.json", JSON.stringify({ ...DEFAULT_SETTINGS, theme }));
  lastRender = render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await waitFor(() => expect(useSettings.getState().loaded).toBe(true));
  expect(useSettings.getState().settings.theme, "the preference under test survived the load").toBe(theme);
}

function painted() {
  return {
    attr: document.documentElement.getAttribute("data-theme"),
    shell: screen.getByTestId("app-shell").getAttribute("data-theme-id"),
    store: useTheme.getState().resolved,
  };
}

/** Assert the three surfaces agree, which is the whole point of routing them through `applyTheme`. */
function expectPainted(resolved: "dark" | "light") {
  const p = painted();
  expect(p.attr, "data-theme on <html>").toBe(resolved);
  expect(p.shell, "data-theme-id on the shell").toBe(resolved);
  expect(p.store, "useTheme().resolved").toBe(resolved);
  expect(p.attr).not.toBe("system");
}

function openDoc(path: string, text: string): string {
  const id = nextTabId();
  const actual = useTabs.getState().open({ id, path, name: path.split("/").pop()! });
  useTabs.getState().setActive(actual);
  editorSessions.ensure(actual, text, { mode: "source", wordWrap: true, fontSize: 14, lineHeight: 1.6, lineNumbers: true });
  return actual;
}

describe("F-16: the mounted shell paints the resolved palette", () => {
  it("跟随系统 on a light machine boots light, not the dark tokens", async () => {
    await bootWith("system", false);
    expectPainted("light");
  });

  it("跟随系统 on a dark machine boots dark", async () => {
    await bootWith("system", true);
    expectPainted("dark");
  });

  it("跟随系统 on a host that cannot answer boots dark, the palette tokens.css carries", async () => {
    os = installFakeOs({ unsupported: "none" });
    localStorage.setItem("mditor:settings.json", JSON.stringify({ ...DEFAULT_SETTINGS, theme: "system" }));
    lastRender = render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await waitFor(() => expect(useSettings.getState().settings.theme).toBe("system"));
    // Without the `systemPreference() === null -> dark` rule this is the mismatch that reads
    // like a CSS bug: `data-theme="light"` on a page whose tokens are still the dark set.
    expectPainted("dark");
  });

  it("an explicit light stays light even when the OS says dark", async () => {
    await bootWith("light", true);
    expectPainted("light");
  });
});

describe("F-16: the shell follows the OS while 跟随系统 is selected", () => {
  it("flipping the OS repaints the live app without touching settings.json", async () => {
    await bootWith("system", true);
    expectPainted("dark");

    os!.set(false);
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
    expectPainted("light");
    // The OS is not a setting: 「跟随系统」 must stay the persisted answer.
    expect(JSON.parse(localStorage.getItem("mditor:settings.json")!).theme).toBe("system");

    os!.set(true);
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("dark"));
    expectPainted("dark");
  });

  it("an OS flip under an explicit theme leaves the paint alone", async () => {
    await bootWith("dark", true);
    os!.set(false);
    // No re-render is scheduled by an ignored change, so read the surfaces directly.
    expectPainted("dark");
  });
});

describe("F-16: the toggle switches appearance and leaves 跟随系统", () => {
  it("one press from 跟随系统 writes a concrete preset and repaints", async () => {
    await bootWith("system", false);
    expectPainted("light");

    await runCommand("view.themeToggle");
    await waitFor(() => expect(useSettings.getState().settings.theme).toBe("dark"));
    expectPainted("dark");
    expect(useSettings.getState().settings.theme).not.toBe("system");
  });

  it("a press while 跟随系统 is on a dark OS goes light, i.e. to the opposite of the screen", async () => {
    await bootWith("system", true);
    await runCommand("view.themeToggle");
    await waitFor(() => expect(useSettings.getState().settings.theme).toBe("light"));
    expectPainted("light");
  });
});

describe("F-16: the export stylesheet comes from the same answer", () => {
  it("跟随系统 on a light OS exports the light sheet", async () => {
    await bootWith("system", false);
    openDoc("/Root/a.md", "# Title\n\nhello\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    const written = await b.readFile("/Root/a.html");
    expect(written.text).toContain("color-scheme:light");
    expect(written.text).not.toContain("color-scheme:dark");
  });

  it("跟随系统 on a dark OS exports the dark sheet", async () => {
    await bootWith("system", true);
    openDoc("/Root/a.md", "# Title\n\nhello\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    const written = await b.readFile("/Root/a.html");
    expect(written.text).toContain("color-scheme:dark");
  });
});

describe("F-16: the settings panel offers 跟随系统 and honours it", () => {
  it("choosing 跟随系统 from the dropdown repaints through the resolver", async () => {
    await bootWith("dark", false);
    expectPainted("dark");

    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    const select = within(screen.getByTestId("set-theme")).getByRole("combobox") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["dark", "light", "system"]);
    expect(select.value).toBe("dark");

    fireEvent.change(select, { target: { value: "system" } });
    await waitFor(() => expect(useSettings.getState().settings.theme).toBe("system"));
    // The OS in this case is light, so selecting 跟随系统 visibly changes the app.
    expectPainted("light");
    await waitFor(() => expect(within(screen.getByTestId("set-theme")).getByRole("combobox")).toHaveValue("system"));
  });
});
