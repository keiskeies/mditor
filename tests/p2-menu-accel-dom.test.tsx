/**
 * F-19 (《01》 §3.3 「菜单快捷键标签硬编码 `Ctrl+…`」 → 「按平台渲染 `Ctrl` / `⌘`，与 `Mod`
 * 实际行为一致」; 《02》 §5 「每一行右侧展示快捷键，来源与 keymap 同源，按平台渲染 `⌘` / `Ctrl`」).
 *
 * `tests/m8-keymap.test.tsx` checks the *data* half — every `accel` in `MENUS` is a chord some
 * keymap really binds, on both platforms. This file checks the printed half, which only a mount
 * can show: the row must render the platform form, and the same row must change when the host
 * platform changes. A frozen `Ctrl+S` string satisfies the data check and still lies to a mac
 * user, so both halves are needed.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { primeChordPlatform } from "../src/app/chordPlatform";
import { App } from "../src/App";
import { MENUS } from "../src/panels/menuBar";

/** `app.css` is not imported: vitest runs with `css:false`, so `?raw` would be empty (see p0-theme-tokens). */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const menuBarSrc = read("../src/panels/menuBar.tsx");

function resetStores() {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
}

/**
 * Mount the shell with the platform pinned, then open one top-level menu. Calling it again
 * unmounts the previous shell first: `cleanup()` only runs between tests, and two live menus
 * in one document would make every query ambiguous.
 */
let lastRender: { unmount: () => void } | null = null;

function openMenu(menuId: string, platform: "windows" | "macos") {
  lastRender?.unmount();
  primeChordPlatform(platform);
  resetStores();
  setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
  lastRender = render(<App />);
  fireEvent.click(screen.getByTestId(`menu-${menuId}`));
  return screen.getByRole("menu");
}

/** The printed accelerator column of one menu row (empty string when the row promises no chord). */
function accelOf(scope: HTMLElement, command: string): string {
  const row = scope.querySelector<HTMLElement>(`[data-testid="menuitem-${command}"]`);
  expect(row, `menu row for ${command}`).toBeTruthy();
  return row!.querySelector(".menu__accel")?.textContent ?? "";
}

function platformOf(scope: HTMLElement, command: string): string | null {
  return scope.querySelector(`[data-testid="menuitem-${command}"] .menu__accel`)?.getAttribute("data-platform") ?? null;
}

beforeEach(() => {
  cleanup();
  primeChordPlatform(null);
});

afterEach(() => {
  cleanup();
  primeChordPlatform(null); // module-level cache: never leak the pinned platform
});

describe("F-19: the menu accelerator column is rendered per platform", () => {
  it("prints Ctrl… on a Windows host", () => {
    const menu = openMenu("file", "windows");
    expect(accelOf(menu, "file.save")).toBe("Ctrl+S");
    expect(accelOf(menu, "file.saveAs")).toBe("Ctrl+Shift+S");
    expect(accelOf(menu, "file.openFolder")).toBe("Ctrl+Shift+O");
    expect(platformOf(menu, "file.save")).toBe("windows");
  });

  it("prints ⌘… for the same rows on a macOS host", () => {
    const menu = openMenu("file", "macos");
    expect(accelOf(menu, "file.save")).toBe("⌘S");
    expect(accelOf(menu, "file.saveAs")).toBe("⌘⇧S");
    expect(accelOf(menu, "file.openFolder")).toBe("⌘⇧O");
    expect(platformOf(menu, "file.save")).toBe("macos");
  });

  it("prints the editor chords the editor actually binds, not a dead Ctrl… promise", () => {
    // `edit.*` has no global binding — CodeMirror owns them (`src/editor/mdKeys.ts`), each with
    // a real `mac:` alias. The row therefore declares the raw chord and prints it per platform:
    // `Ctrl+Alt+B` here, `⌥⌘B` on mac, matching the `{ key: "Mod-Alt-b", mac: "Cmd-Alt-b" }`
    // binding. A lookup against the global table would have emptied this whole block instead.
    const win = openMenu("edit", "windows");
    expect(accelOf(win, "edit.bold")).toBe("Ctrl+Alt+B");
    expect(accelOf(win, "edit.link")).toBe("Ctrl+K");
    expect(accelOf(win, "edit.heading1")).toBe("Ctrl+1");
    expect(accelOf(win, "edit.paragraph")).toBe("Ctrl+0");
    expect(accelOf(win, "edit.redo")).toBe("Ctrl+Shift+Z");

    const mac = openMenu("edit", "macos");
    expect(accelOf(mac, "edit.bold")).toBe("⌥⌘B");
    expect(accelOf(mac, "edit.link")).toBe("⌘K");
    expect(accelOf(mac, "edit.heading1")).toBe("⌘1");
    expect(accelOf(mac, "edit.paragraph")).toBe("⌘0");
    expect(accelOf(mac, "edit.redo")).toBe("⌘⇧Z");
  });

  it("keeps 重置字号 distinguishable from 转正文 on both platforms", () => {
    // The regression this pins: the old in-file formatter dropped the `Numpad` qualifier, so the
    // menu/palette printed `Ctrl+0` for zoom reset — the same string as 转正文, for a different key.
    const win = openMenu("view", "windows");
    expect(accelOf(win, "view.zoomReset")).toBe("Ctrl+Alt+0");
    expect(accelOf(win, "view.toggleSidebar")).toBe("Ctrl+B");
    expect(accelOf(win, "view.wordWrap")).toBe("Alt+Z");
    const mac = openMenu("view", "macos");
    expect(accelOf(mac, "view.zoomReset")).toBe("⌥⌘0");
    expect(accelOf(mac, "view.toggleSidebar")).toBe("⌘B");
    expect(accelOf(mac, "view.wordWrap")).toBe("⌥Z");
  });

  it("leaves no modifier word anywhere in the mac render", () => {
    // The whole point of F-19: on mac the column is glyphs only. Iterating every menu (not just
    // sampling) is what makes a future `accel: "Ctrl+J"` sneaking back in fail here.
    const offenders: string[] = [];
    for (const menu of MENUS) {
      const scope = openMenu(menu.id, "macos");
      for (const cell of Array.from(scope.querySelectorAll<HTMLElement>(".menu__accel"))) {
        if (/Ctrl|Cmd|Mod|Shift|Alt/.test(cell.textContent ?? "")) {
          offenders.push(`${menu.id}: ${cell.textContent}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("renders no cell at all for a row with no frozen chord", () => {
    // FR-ed-11 / `view.toggleMinimap`: appendix A assigns them no chord, so the column stays
    // empty rather than inventing one — an empty cell is honest, a printed one is a lie.
    const cells = (scope: HTMLElement) => scope.querySelectorAll(".menu__accel").length;
    const declared = (id: string) =>
      MENUS.find((m) => m.id === id)!.items.filter((it) => it.accel).length;

    const edit = openMenu("edit", "windows");
    expect(edit.querySelector('[data-testid="menuitem-edit.trimTrailingWhitespace"] .menu__accel')).toBeNull();
    expect(cells(edit)).toBe(declared("edit"));

    const view = openMenu("view", "windows");
    expect(view.querySelector('[data-testid="menuitem-view.toggleMinimap"] .menu__accel')).toBeNull();
    expect(cells(view)).toBe(declared("view"));
  });

  it("stores the keymap spelling in the source, never a printed string", () => {
    // `Mod` is what the dispatcher matches (`ctrlKey || metaKey`), so the declaration and the
    // binding cannot drift; a literal `Ctrl+` here would be Windows-only by construction.
    expect(menuBarSrc).not.toMatch(/accel:\s*"Ctrl/);
    expect(menuBarSrc).not.toMatch(/accel:\s*"[^"]*⌘/);
    expect(menuBarSrc).toMatch(/<MenuAccel accel=\{it\.accel\} \/>/);
    // The non-`Mod` spellings that legitimately survive: bare function keys (F3 查找, F11 专注
    // 模式 — 《00》 FR-ui-05 names the chord itself) and a lone Alt chord. Any `F\d+` is
    // platform-neutral, so it cannot drift the way a printed `Ctrl+` would.
    const accels = MENUS.flatMap((m) => m.items).map((it) => it.accel).filter((a): a is string => Boolean(a));
    expect(accels.filter((a) => !/^(Mod\+|Shift\+F\d+$|F\d+$|Alt\+)/.test(a))).toEqual([]);
  });
});
