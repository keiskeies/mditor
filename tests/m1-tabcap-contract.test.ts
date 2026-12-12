/**
 * Source-level contract for FR-file-03 (tab cap) and FR-tab-02 (tab menu).
 *
 * The behaviour tests live in `m1-tabcap.test.tsx`. What this file guards is the
 * structural trap B55 found: `useTabs.closeOthers/closeAll` are raw, unprompted
 * reducers, so a future refactor that wires the tab menu (or the cap) straight to
 * them would silently reintroduce a way to lose unsaved work — exactly what
 * FR-file-08 forbids. Reading the sources is how that invariant is pinned.
 *
 * Read via vite's `?raw` suffix (same reason as m4-config-contract): the test
 * project is browser-shaped and deliberately has no @types/node.
 */
import { describe, it, expect } from "vitest";
import docsSrc from "../src/fs/docs.ts?raw";
import tabsSrc from "../src/panels/tabs.tsx?raw";
import menuSrc from "../src/panels/menuBar.tsx?raw";
import statusSrc from "../src/panels/statusbar.tsx?raw";
import settingsSrc from "../src/app/settings.ts?raw";
import appSrc from "../src/App.tsx?raw";
import quickOpenSrc from "../src/fs/quickOpen.ts?raw";
import treeActionsSrc from "../src/fs/treeActions.ts?raw";
import searchOpsSrc from "../src/app/searchOps.ts?raw";
import previewSrc from "../src/preview/PreviewPane.tsx?raw";
import sidebarSrc from "../src/panels/sidebar.tsx?raw";
import popupMenuSrc from "../src/panels/popupMenu.ts?raw";
import mobileToolbarSrc from "../src/panels/mobileToolbar.tsx?raw";

describe("FR-file-03 cap is enforced at every open choke point", () => {
  it("the store's raw closeOthers/closeAll stay off-limits to the tab strip", () => {
    // the tab strip may only close tabs through the guarded flows in docs.ts
    expect(tabsSrc).not.toMatch(/closeOthers\s*\(/);
    expect(tabsSrc).not.toMatch(/useTabs\.getState\(\)\.closeAll\s*\(/);
    for (const fn of ["closeTab(", "closeOtherTabs(", "closeTabsToRight(", "closeAllTabs("])
      expect(tabsSrc, `tab strip must route through ${fn}`).toContain(fn);
  });

  it("docs.ts exports the guarded batch closers and they walk closeTab one tab at a time", () => {
    for (const fn of ["closeOtherTabs", "closeTabsToRight", "closeAllTabs"]) {
      expect(docsSrc, `missing guarded closer ${fn}`).toMatch(
        new RegExp(`export async function ${fn}\\(`),
      );
    }
    // each one aborts the batch on the first non-ok closeTab (a 取消 answer)
    const batchCalls = docsSrc.match(/await closeTab\([^)]*\)/g) ?? [];
    expect(batchCalls.length, "every batch closer must go through closeTab").toBeGreaterThanOrEqual(3);
    expect(docsSrc).toMatch(/if \(!\(await closeTab\(id\)\)\) return;/);
    expect(docsSrc).toMatch(/if \(!\(await closeTab\(tab\.id\)\)\) return;/);
  });

  it("both open paths consult the cap, and the session restore trims to it", () => {
    expect(docsSrc).toMatch(/if \(!makeRoomForTab\(\)\) return \{ ok: false, error: TAB_CAP_ERROR \};/);
    expect(docsSrc).toMatch(/if \(!makeRoomForTab\(\)\) return;[\s\S]{0,40}tabs\.openUntitled\(\);/);
    expect(appSrc).toMatch(/settings\.maxTabs/);
    expect(appSrc).toMatch(/all\.slice\(all\.length - cap\)/);
  });

  it("the cap refuses instead of evicting, and never reuses the openFailed toast", () => {
    expect(docsSrc).toMatch(/export const TAB_CAP_ERROR = "tab-cap";/);
    expect(docsSrc).toMatch(/openFailureIsReported/);
    for (const src of [quickOpenSrc, treeActionsSrc, searchOpsSrc, previewSrc, sidebarSrc])
      expect(src, "open call sites must stay quiet on a cap refusal").toMatch(/openFailureIsReported/);
  });

  it("the setting is clamped on load so no config file can produce a nonsense cap", () => {
    expect(settingsSrc).toMatch(/export const MAX_TABS_LIMIT = 300;/);
    expect(settingsSrc).toMatch(/export const DEFAULT_MAX_TABS = 25;/);
    expect(settingsSrc).toMatch(/Math\.min\(MAX_TABS_LIMIT, Math\.max\(1, Math\.round\(r\.maxTabs\)\)\)/);
  });
});

describe("FR-tab-02 actions are real commands, not dead code", () => {
  it("the three batch actions are registered as commands with enabled() gates", () => {
    for (const id of ["tab.closeOthers", "tab.closeToRight", "tab.closeAll"]) {
      expect(docsSrc, `command ${id} not registered`).toContain(`id: "${id}"`);
    }
    // FR-nav-06: an action that cannot apply is disabled, never a silent no-op
    expect(docsSrc).toMatch(/tab\.closeOthers[\s\S]{0,400}enabled: \(\) => useTabs\.getState\(\)\.tabs\.length > 1/);
    expect(docsSrc).toMatch(/tab\.closeAll[\s\S]{0,200}enabled: \(\) => useTabs\.getState\(\)\.tabs\.length > 0/);
    expect(docsSrc).toMatch(/tab\.closeToRight[\s\S]{0,600}at >= 0 && at < st\.tabs\.length - 1/);
  });

  it("the 文件 menu lists them so the palette and the menu share one code path", () => {
    for (const id of ["tab.closeOthers", "tab.closeToRight", "tab.closeAll"])
      expect(menuSrc, `${id} missing from the menu`).toContain(`command: "${id}"`);
  });

  it("the context menu is anchored to the right-clicked tab, not the active one", () => {
    expect(tabsSrc).toMatch(/onContextMenu/);
    expect(tabsSrc).toMatch(/setCtx\(\{ x: e\.clientX, y: e\.clientY, id: tab\.id \}\)/);
    // closeOtherTabs/closeTabsToRight receive the *anchored* id
    expect(tabsSrc).toMatch(/closeOtherTabs\(ctx\.id\)/);
    expect(tabsSrc).toMatch(/closeTabsToRight\(ctx\.id\)/);
    // Dismissal is the shared hook's job (§5.4): Escape and the press-outside surface live
    // in popupMenu.ts once, for all four context popups. Asserting them *here* used to be
    // the way this file pinned the contract; asserting their *absence* is what keeps the
    // consolidation from quietly growing a second copy.
    expect(tabsSrc).toMatch(/usePopupMenu/);
    expect(tabsSrc).not.toMatch(/"Escape"/);
    expect(tabsSrc).not.toMatch(/addEventListener\("mousedown"/);
    expect(popupMenuSrc).toMatch(/e\.key !== "Escape"/);
    expect(popupMenuSrc).toMatch(/addEventListener\("mousedown", onDown, true\)/);
  });

  it("all four context popups share the one dismissal + keyboard hook", () => {
    // §5.4 gives this app's popups one keyboard contract, and `popupMenu.ts` is where it
    // lives. Before it, each of these four had its own Escape/mousedown effect and only some
    // of them took focus at all — the drift this guards against is a fifth popup, or one of
    // these four growing its copy back.
    //
    // The press-outside surface is the tell: a window-capture `mousedown` exists for exactly
    // one reason, because a popup with no backdrop has to treat the rest of the window as its
    // dismiss area. Escape is *not* usable as a tell — these files legitimately handle it for
    // other widgets (the tree's inline prompt, the mobile keyboard blur).
    for (const [name, src] of [
      ["tabs.tsx", tabsSrc],
      ["sidebar.tsx", sidebarSrc],
      ["PreviewPane.tsx", previewSrc],
      ["mobileToolbar.tsx", mobileToolbarSrc],
    ] as const) {
      expect(src, `${name} must open its popup through usePopupMenu`).toMatch(/usePopupMenu/);
      expect(src, `${name} must not re-implement the press-outside surface`).not.toMatch(
        /addEventListener\("mousedown"/,
      );
      // Every row walk is the hook's; a popup that wires its own keys is a second contract.
      expect(src, `${name} must route the popup's keys through the hook`).toMatch(
        /onKeyDown=\{\w+\.onKeyDown\}/,
      );
    }
    expect(popupMenuSrc).toMatch(/case "Tab"/);
    expect(popupMenuSrc).toMatch(/case "Home"/);
  });
});

describe("§4.2/§5.8 statusbar right end is complete", () => {
  it("行列 / 字数 / 阅读时长 / 编码 / 语言 / 模式 / 缩放 all render", () => {
    for (const id of [
      "status-cursor",
      "status-words",
      "status-reading",
      "status-encoding",
      "status-lang",
      "modeswitch",
      "status-zoom",
    ])
      expect(statusSrc, `missing ${id}`).toContain(`data-testid="${id}"`);
  });

  it("the zoom cell is a live readout that resets like Ctrl+Alt+0, never a dead label", () => {
    expect(statusSrc).toMatch(/fontSize \/ DEFAULT_FONT_SIZE/);
    expect(statusSrc).toMatch(/runCommand\("view\.zoomReset"\)/);
    // FR-file-15 is the source of truth for 语言, not a hard-coded extension list:
    // the cell resolves the real filename through languageNameForPath (which
    // delegates the Markdown verdict to isMarkdownForLanguage(path, extensions)).
    expect(statusSrc).toMatch(/languageNameForPath\(tab\.path, extensions\)/);
    expect(statusSrc).toMatch(/LanguageCell tab=\{activeTab\} extensions=\{fileExtensions\}/);
    // …and for 编码: the cell prints the tab's detected facts, so it cannot be a label
    expect(statusSrc).toMatch(/encodingLabel\(activeTab\)/);
  });
});
