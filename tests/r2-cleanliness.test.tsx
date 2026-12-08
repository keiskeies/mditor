/**
 * 《03》 R-15 / R-16 —— the two cleanliness findings.
 *
 * Both are the kind of defect a behaviour test cannot see:
 *
 *  - R-15 was an i18n key with no command behind it. Nothing failed, because
 *    nothing ever asked for the key. So the guard here is *static*: every `cmd.*`
 *    key in the dictionary must be the `titleKey` of a registered command, and
 *    every command must have a reachable entry point. `cmd.exportPng` was deleted
 *    rather than registered (no PNG encoder exists, and a greyed 「导出为图片」
 *    promises a feature the roadmap does not contain); `cmd.reloadFromDisk` was
 *    registered because the logic already existed in the conflict banner.
 *  - R-16 was a badge that printed `vweb`. The web host's version is the *host
 *    name*, and the badge renders `v{version}` — a string shaped like a release
 *    number that is not one. The predicate lives in `aboutModel` (the module that
 *    already owns "what the page may say about what it is running"), and the 关于
 *    page keeps printing `web` because there the value is a labelled data row.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useWorkspace } from "../src/fs/docs";
import { openFile } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import { isVersionBadge } from "../src/app/aboutModel";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { t } from "../src/i18n";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/** Every distinct `cmd.*` key declared in either dictionary (both spell the same set —
 *  `m4-i18n-parity` proves that; scanning both objects costs nothing and needs no split). */
function dictionaryCmdKeys(): string[] {
  const src = read("../src/i18n/index.ts");
  const out = new Set<string>();
  for (const m of src.matchAll(/^\s{2}"(cmd\.[a-zA-Z0-9]+)":/gm)) out.add(m[1]!);
  return [...out].sort();
}

async function mk(path: string): Promise<string> {
  const r = await openFile(path);
  expect(r.ok, `open ${path}: ${r.ok ? "" : r.error}`).toBe(true);
  return r.ok ? r.doc.tabId : "";
}

function toasts(kind: "info" | "success" | "error" | "warn"): string[] {
  return useUi.getState().toasts.filter((x) => x.kind === kind).map((x) => x.msg);
}

beforeEach(() => {
  __resetSessionGate();
  cleanup();
  localStorage.clear();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1, closed: [] });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", sidebarOpen: true });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useWorkspace.getState().setRoot("/Root");
  editorSessions.disposeAll();
  setBridge(createWebBridge({ seed: { "a.md": "# A\n", "b.md": "# B\n" } }));
});

afterEach(() => cleanup());

describe("R-15 no dangling command label", () => {
  it("every cmd.* dictionary key belongs to a registered command", async () => {
    // Mounting is what registers them (App's useMemo runs every register* helper).
    render(<App />);
    await screen.findByTestId("app-shell");
    const declared = new Set(dictionaryCmdKeys());
    expect(declared.size, "the scan found no keys — the regex no longer matches the dictionary").toBeGreaterThan(30);

    const used = new Set<string>();
    for (const c of commands.list()) used.add(c.titleKey);
    const dangling = [...declared].filter((k) => !used.has(k));
    // A key that no command carries is either a feature that was never built (delete
    // it) or a command that was never registered (register it). Both are a lie on the
    // palette and the menus, so this list must stay empty rather than be curated.
    expect(dangling).toEqual([]);
  });

  it("the dead export label is gone, and the reload label has a command", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(dictionaryCmdKeys()).not.toContain("cmd.exportPng");
    const cmd = commands.get("file.reloadFromDisk");
    expect(cmd).toBeDefined();
    expect(cmd!.titleKey).toBe("cmd.reloadFromDisk");
  });

  it("reload reads the disk again and clears the conflict banner", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const tabId = await mk("/Root/a.md");
    await waitFor(() => expect(editorSessions.has(tabId)).toBe(true));
    // the buffer is changed *and saved* behind the app's back: the tab itself is clean,
    // which is the only state in which a reload can never lose a stroke
    await bridge().writeFile("/Root/a.md", "# A edited on disk\n");
    useUi.setState({ toasts: [] });
    expect(commands.isEnabled("file.reloadFromDisk")).toBe(true);
    await runCommand("file.reloadFromDisk");
    await waitFor(() => expect(editorSessions.getText(tabId)).toBe("# A edited on disk\n"));
    expect(useTabs.getState().byId(tabId)!.dirty).toBe(false);
    expect(toasts("success").join("\n")).toContain("a.md");
  });

  it("reload is greyed for a dirty or unsaved buffer — it discards without asking", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    // no document at all
    expect(commands.isEnabled("file.reloadFromDisk")).toBe(false);
    // untitled: nothing on disk to reload from
    await runCommand("file.new");
    expect(commands.isEnabled("file.reloadFromDisk")).toBe(false);
    const tabId = await mk("/Root/a.md");
    await waitFor(() => expect(commands.isEnabled("file.reloadFromDisk")).toBe(true));
    // now dirty, typed through the mounted editor so the flag comes from the real
    // derivation rather than from a store poke
    expect(
      editorSessions.withView(tabId, (v) => v.dispatch({ changes: { from: 0, insert: "mine" } })),
    ).toBe(true);
    await waitFor(() => expect(useTabs.getState().byId(tabId)!.dirty).toBe(true));
    await waitFor(() => expect(commands.isEnabled("file.reloadFromDisk")).toBe(false));
    fireEvent.click(screen.getByTestId("menu-file"));
    expect(screen.getByTestId("menuitem-file.reloadFromDisk").getAttribute("aria-disabled")).toBe("true");
    // and the text survived the refusal
    expect(editorSessions.getText(tabId)).toContain("mine");
  });
});

describe("R-16 the version badge only prints a version", () => {
  it("the predicate accepts a release number and rejects a host name", () => {
    expect(isVersionBadge("1.0.41")).toBe(true);
    expect(isVersionBadge("0.1.0")).toBe(true);
    expect(isVersionBadge("2.10.3-rc1")).toBe(true);
    expect(isVersionBadge("web")).toBe(false);
    expect(isVersionBadge("dev")).toBe(false);
    expect(isVersionBadge("1")).toBe(false); // no minor: not the shape a release has
    expect(isVersionBadge("")).toBe(false);
    expect(isVersionBadge(null)).toBe(false);
    expect(isVersionBadge(undefined)).toBe(false);
  });

  it("the web host shows no badge instead of 「vweb」", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "# A\n" } })); // appInfo().version === "web"
    render(<App />);
    await screen.findByTestId("welcome");
    // give the appInfo promise a chance to land, then look
    await waitFor(() => expect(screen.queryByTestId("welcome-version")).toBeNull());
    expect(screen.getByTestId("welcome-brand").textContent).not.toContain("vweb");
  });

  it("a host that reports a release number still shows the badge", async () => {
    const base = createWebBridge({ seed: { "a.md": "# A\n" } });
    setBridge({ ...base, appInfo: async () => ({ ...(await base.appInfo()), version: "1.0.41" }) });
    render(<App />);
    await screen.findByTestId("welcome");
    await waitFor(() => expect(screen.getByTestId("welcome-version").textContent).toBe("v1.0.41"));
  });

  it("关于 keeps printing the host: a labelled row states a fact, a badge asserts a release", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("help.about");
    await waitFor(() => expect(screen.getByTestId("about-view")).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByTestId("about-value-version").textContent).toBe("web"),
    );
  });
});

describe("R-15/R-16 source guards", () => {
  it("the welcome badge is gated by the predicate, not by truthiness", () => {
    const src = read("../src/panels/welcome.tsx");
    expect(src).toContain("isVersionBadge(version)");
    expect(src).not.toMatch(/\{version && \(/);
  });

  it("no source still references the deleted export label", () => {
    for (const rel of ["../src/panels/menuBar.tsx", "../src/panels/mobileToolbar.tsx", "../src/App.tsx", "../src/fs/exportHtml.ts"]) {
      expect(read(rel), rel).not.toContain("exportPng");
    }
  });
});
