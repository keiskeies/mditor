/**
 * 《03》 R-03 导出/打印/主题的三个缺失入口（规格遗漏）.
 *
 * `view.exportHtml` and `view.printDoc` were implemented in M9 and reachable from exactly one
 * place: the preview toolbar's `⋯` menu — a control that does not exist in the default 源码
 * mode. So the app's two shipping output commands were unreachable in the mode the app opens
 * in, discoverable only by someone who already knew the command palette existed. 《01》 §5.5
 * lists 打印 and 切换主题 among the mobile `⋯` entries too, and both were missing there.
 *
 * This is the "dead affordance in reverse" case: the feature was live, and the *entry points*
 * were the missing half. Both directions are the same FR-nav-06 failure, so the assertions
 * cover the row *and* its `enabled` gate — a menu row that can only fail is the bug this repo
 * already has a name for.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { MENUS } from "../src/panels/menuBar";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { commands } from "../src/app/commands";
import { t } from "../src/i18n";

const fileMenu = MENUS.find((m) => m.id === "file")!;
const rowFor = (cmd: string) => fileMenu.items.find((i) => i.command === cmd);

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": "# Alpha\n" } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true });
});

/* ------------------------------------------------------------------ */
/* 桌面：文件菜单                                                       */
/* ------------------------------------------------------------------ */

describe("文件菜单 carries 导出 HTML 与 打印", () => {
  it("has a row for each, with no accelerator", () => {
    // 裁决 41 freezes 附录 A: an entry point is not a chord. `m8-keymap` separately proves
    // every accel printed in this file is a real binding, which is why an invented one here
    // would fail a second test rather than silently promise a dead shortcut.
    for (const id of ["view.exportHtml", "view.printDoc"]) {
      expect(rowFor(id), `${id} missing from 文件`).toBeTruthy();
      expect(rowFor(id)!.accel, `${id} must not print a chord 附录 A never assigned`).toBeUndefined();
    }
  });

  it("sits with the output commands, after 「全部保存」 and behind a separator", () => {
    const ids = fileMenu.items.map((i) => (i.sep ? "|" : i.command));
    const saveAll = ids.indexOf("file.saveAll");
    const exportAt = ids.indexOf("view.exportHtml");
    expect(saveAll).toBeGreaterThan(-1);
    expect(exportAt).toBeGreaterThan(saveAll);
    expect(ids[exportAt - 1]).toBe("|");
    expect(ids[exportAt + 1]).toBe("view.printDoc");
  });

  it("greys both rows when nothing is open, and lights them with a saved tab (FR-nav-06)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    // 裁决 18: unavailable rows are `aria-disabled`, never the HTML `disabled` attribute —
    // a disabled element is not focusable, so the keyboard user could not even read the row.
    fireEvent.click(screen.getByTestId("menu-file"));
    for (const id of ["menuitem-view.exportHtml", "menuitem-view.printDoc"]) {
      expect(screen.getByTestId(id).getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId(id).hasAttribute("disabled")).toBe(false);
    }
    expect(screen.getByTestId("menuitem-view.exportHtml").textContent).toContain(t("cmd.exportHtml"));
    expect(screen.getByTestId("menuitem-view.printDoc").textContent).toContain(t("cmd.print"));
    fireEvent.keyDown(window, { key: "Escape" });

    await openFile("/Root/alpha.md");
    await waitFor(() => expect(useTabs.getState().activeId).toBeTruthy());
    fireEvent.click(screen.getByTestId("menu-file"));
    for (const id of ["menuitem-view.exportHtml", "menuitem-view.printDoc"]) {
      expect(screen.getByTestId(id).getAttribute("aria-disabled")).toBe("false");
    }
  });

  it("runs the export from the menu without ever opening the preview", async () => {
    // The whole point of the finding: 源码 mode has no preview toolbar, so the menu has to be
    // a complete path on its own. Nothing here touches 视图 ▸ 模式.
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(useTabs.getState().activeId).toBeTruthy());
    expect(useMode.getState().mode).toBe("source");
    fireEvent.click(screen.getByTestId("menu-file"));
    fireEvent.click(screen.getByTestId("menuitem-view.exportHtml"));
    await waitFor(() =>
      expect(useUi.getState().toasts.some((x) => x.msg.includes("alpha.html"))).toBe(true),
    );
    expect(useMode.getState().mode).toBe("source");
  });
});

/* ------------------------------------------------------------------ */
/* 移动壳：`⋯`                                                          */
/* ------------------------------------------------------------------ */

describe("移动 `⋯` covers 《01》§5.5's five entries", () => {
  it("has 打印 and 切换主题, and keeps the three it already had", async () => {
    // The rendered order, the `aria-disabled` states and the chord chips are asserted in a
    // real mobile mount by `p1-mobile-sheet-dom.test.tsx`; that needs `vi.resetModules()` and
    // a bridge reporting `uiMode: "mobile"`. What belongs here is the *set*, so that a
    // re-order following the doc stays green while a dropped entry does not.
    const src = (await import("../src/panels/mobileToolbar.tsx?raw")).default as string;
    const list = /const OVERFLOW_CMDS = \[([^\]]*)\]/.exec(src);
    expect(list, "mobileToolbar.ts no longer has an OVERFLOW_CMDS list").toBeTruthy();
    const ids = Array.from(list![1]!.matchAll(/"([^"]+)"/g)).map((m) => m[1]!);
    expect(ids.sort()).toEqual(
      ["find.inDoc", "view.exportHtml", "view.printDoc", "view.settings", "view.themeToggle"].sort(),
    );
  });

  it("names all five in the dictionaries the rows print from", () => {
    // A row whose command exists but whose title key is missing renders the raw id — which is
    // what `m4-i18n-parity` catches for lookups. This is the menu-shaped half of the same
    // claim: every entry the mobile bar advertises has a title to advertise it with.
    for (const id of ["view.settings", "view.exportHtml", "find.inDoc", "view.themeToggle", "view.printDoc"]) {
      expect(commands.get(id), `${id} must be registered to appear in \`⋯\``).toBeTruthy();
      expect(commands.title(id)).not.toBe(id);
    }
  });
});
