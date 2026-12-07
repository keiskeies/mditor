/**
 * F-13 rendered contract — what only a real mount can prove (《01》 §3.2 F-13,
 * 《02》 §6 移动端 / 直出 and §7 移动端 / 标签选择 Sheet).
 *
 * The numbers and the predicates live in `p1-mobile-sheet-contract.test.ts`; this file
 * is about behaviour, because F-13 was four separate failures of exactly that kind:
 * the title's onClick was empty, so nothing happened; the mode segments were `S / 1 / 2`,
 * so nothing was legible; 保存 was `💾`, so nothing matched the theme; and the commands
 * the desktop menu bar owns had no entry at all on a phone, so nothing reached them.
 *
 * `mobileMode` caches the resolved ui mode in a module-level variable, so each test
 * re-imports the graph (`vi.resetModules()`) instead of fighting a stale cache — the
 * same reason `m10-mobile-toolbar.test.tsx` does it.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

type StoresMod = typeof import("../src/app/stores");
type BridgeMod = typeof import("../src/bridge");
type WebMod = typeof import("../src/bridge/web");
type CommandsMod = typeof import("../src/app/commands");
type DocsMod = typeof import("../src/fs/docs");
type Toolbar = typeof import("../src/panels/mobileToolbar");

let stores: StoresMod;
let bridgeMod: BridgeMod;
let webMod: WebMod;
let commandsMod: CommandsMod;
let docsMod: DocsMod;
let Toolbar: Toolbar;

async function freshMobile(): Promise<void> {
  vi.resetModules();
  bridgeMod = (await import("../src/bridge")) as BridgeMod;
  webMod = (await import("../src/bridge/web")) as WebMod;
  bridgeMod.setBridge(webMod.createWebBridge({ seed: {} }));
  stores = (await import("../src/app/stores")) as StoresMod;
  commandsMod = (await import("../src/app/commands")) as CommandsMod;
  docsMod = (await import("../src/fs/docs")) as DocsMod;
  Toolbar = (await import("../src/panels/mobileToolbar")) as Toolbar;
  const real = webMod.createWebBridge({ seed: {} });
  bridgeMod.setBridge({
    ...real,
    appInfo: async () => ({ version: "0.1.0", platform: "android", uiMode: "mobile" }),
  } as import("../src/bridge").MBridge);
}

/**
 * Open a tab (the store needs a full `TabMeta`; the path only matters to the tree). The
 * id is the file name so the sheet's `data-testid`s stay readable in a failure message.
 */
function openTab(name: string, dirty = false): string {
  stores.useTabs.getState().open({ id: name, path: "/Root/" + name, name, dirty, eol: "lf", bom: false });
  return name;
}

async function mount(): Promise<ReturnType<typeof render>> {
  const r = render(<Toolbar.MobileToolbar />);
  await waitFor(() => expect(screen.getByTestId("mob-toolbar")).not.toBeNull());
  return r;
}

/** The sheet's own close, so a test can distinguish it from a row's closer. */
const sheetClose = () => screen.getByTestId("mob-sheet-close");

afterEach(() => {
  cleanup();
  stores?.useUi.getState().setAskDirty(null);
});

describe("the title is a tab entry, not a dead label", () => {
  it("stays inert with one tab (FR-nav-06: no affordance that goes nowhere)", async () => {
    await freshMobile();
    openTab("a.md");
    await mount();
    const title = screen.getByTestId("mob-toolbar-title");
    expect(title.getAttribute("aria-disabled")).toBe("true");
    expect(title.getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.queryByTestId("mob-tab-count")).toBeNull();
    fireEvent.click(title);
    expect(screen.queryByTestId("mob-tab-sheet")).toBeNull();
  });

  it("counts the tabs and opens the sheet from two upwards", async () => {
    await freshMobile();
    openTab("a.md");
    openTab("b.md");
    await mount();
    expect(screen.getByTestId("mob-tab-count").textContent).toBe("2");
    const title = screen.getByTestId("mob-toolbar-title");
    expect(title.getAttribute("aria-disabled")).toBe("false");
    expect(title.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(title);
    const sheet = screen.getByTestId("mob-tab-sheet");
    expect(title.getAttribute("aria-expanded")).toBe("true");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    // 《02》 §7 标题行: 「标签 + 数量 + 关闭」.
    expect(within(sheet).getByTestId("mob-sheet-count").textContent).toBe("2");
    expect(within(sheet).getByRole("button", { name: "关闭" })).toBe(sheetClose());
  });

  it("lists one row per tab and marks the current one", async () => {
    await freshMobile();
    openTab("a.md");
    const b = openTab("b.md");
    stores.useTabs.getState().setActive(b);
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    const list = screen.getByTestId("mob-sheet-list");
    // `name:` is a substring-free exact match here on purpose: the row is named after its
    // document, and the closer next to it is named 「关闭 a.md」 — a regex would match both.
    const rows = [within(list).getByRole("button", { name: "a.md" }), within(list).getByRole("button", { name: "b.md" })];
    expect(rows.every((r) => r.className === "mob-sheet__row")).toBe(true);
    const active = screen.getByTestId("mob-sheet-row-" + b);
    expect(active.getAttribute("aria-current")).toBe("true");
    expect(active.closest("li")?.getAttribute("data-active")).toBe("1");
    // Nothing is dirty here, and the dot must be absent rather than hidden: an empty
    // span with `role="img"` would announce 「有未保存的修改」 on every row.
    expect(screen.queryAllByRole("img", { name: "有未保存的修改" })).toHaveLength(0);
  });

  it("switches documents and closes when a row is picked", async () => {
    await freshMobile();
    const a = openTab("a.md");
    const b = openTab("b.md");
    stores.useTabs.getState().setActive(a);
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    fireEvent.click(screen.getByTestId("mob-sheet-row-" + b));
    expect(stores.useTabs.getState().activeId).toBe(b);
    expect(screen.queryByTestId("mob-tab-sheet")).toBeNull();
  });
});

describe("closing from the sheet keeps the desktop rules", () => {
  it("closes exactly the row it belongs to", async () => {
    await freshMobile();
    openTab("a.md");
    openTab("b.md");
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    // Every closer names its document: a row of buttons all called 「关闭」 is
    // indistinguishable in a screen reader.
    fireEvent.click(screen.getByTestId("mob-sheet-close-a.md"));
    await waitFor(() => expect(stores.useTabs.getState().tabs.map((x) => x.name)).toEqual(["b.md"]));
  });

  it("asks before dropping a dirty buffer and obeys 取消", async () => {
    await freshMobile();
    openTab("a.md", true);
    openTab("b.md");
    let asked = 0;
    stores.useUi.getState().setAskDirty(async () => {
      asked++;
      return "cancel";
    });
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    expect(screen.getByRole("img", { name: "有未保存的修改" })).toBe(screen.getByTestId("mob-sheet-dirty-a.md"));
    fireEvent.click(screen.getByTestId("mob-sheet-close-a.md"));
    await waitFor(() => expect(asked).toBe(1));
    expect(stores.useTabs.getState().tabs.map((x) => x.name)).toEqual(["a.md", "b.md"]);
  });

  it("runs 关闭其他 / 关闭全部 and retires them as the tabs run out", async () => {
    await freshMobile();
    const a = openTab("a.md");
    openTab("b.md");
    openTab("c.md");
    stores.useTabs.getState().setActive(a);
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    fireEvent.click(sheetButton("关闭其他"));
    // The sheet stays open: 《02》 §7 hands it the whole tab set, so dropping the others
    // is a step in a session, not an exit from it.
    await waitFor(() => expect(stores.useTabs.getState().tabs.map((x) => x.name)).toEqual(["a.md"]));
    expect(screen.getByTestId("mob-tab-sheet")).not.toBeNull();
    // One tab left: 关闭其他 has nothing left to do, so it says so instead of no-op'ing.
    expect(sheetButton("关闭其他").hasAttribute("disabled")).toBe(true);
    fireEvent.click(sheetButton("关闭全部"));
    await waitFor(() => expect(stores.useTabs.getState().tabs).toHaveLength(0));
    expect(sheetButton("关闭全部").hasAttribute("disabled")).toBe(true);
  });
});

function sheetButton(name: string): HTMLElement {
  return within(screen.getByTestId("mob-tab-sheet")).getByRole("button", { name });
}

describe("the sheet is a dialog a keyboard can leave", () => {
  it("moves focus in on open and back to the title on close (§7)", async () => {
    await freshMobile();
    openTab("a.md");
    openTab("b.md");
    await mount();
    const title = screen.getByTestId("mob-toolbar-title");
    title.focus();
    fireEvent.click(title);
    const sheet = screen.getByTestId("mob-tab-sheet");
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    fireEvent.click(sheetClose());
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.queryByTestId("mob-tab-sheet")).toBeNull();
  });

  it("closes on Escape and on a press in the scrim", async () => {
    await freshMobile();
    openTab("a.md");
    openTab("b.md");
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("mob-tab-sheet")).toBeNull();

    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    fireEvent.mouseDown(screen.getByTestId("mob-tab-sheet-mask"));
    expect(screen.queryByTestId("mob-tab-sheet")).toBeNull();
  });

  it("keeps Tab inside the sheet", async () => {
    await freshMobile();
    openTab("a.md");
    openTab("b.md");
    await mount();
    fireEvent.click(screen.getByTestId("mob-toolbar-title"));
    const sheet = screen.getByTestId("mob-tab-sheet");
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    const stops = Array.from(sheet.querySelectorAll<HTMLElement>("button"));
    stops[stops.length - 1]!.focus();
    fireEvent.keyDown(stops[stops.length - 1]!, { key: "Tab" });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.keyDown(stops[0]!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(stops[stops.length - 1]);
  });
});

describe("the bar itself: icons instead of emoji, names instead of nothing", () => {
  it("draws every glyph as a stroked svg and prints no emoji", async () => {
    await freshMobile();
    openTab("a.md");
    await mount();
    const bar = screen.getByTestId("mob-toolbar");
    expect(bar.textContent).not.toMatch(/💾|📁|🔍/);
    for (const id of ["mob-drawer-toggle", "mob-save", "mob-more", "mob-mode-source", "mob-mode-split", "mob-mode-live"]) {
      expect(screen.getByTestId(id).querySelector("svg[data-glyph]"), id).not.toBeNull();
    }
    // The mode segments were literally `S / 1 / 2`; nothing on the bar may be a bare digit now.
    expect(bar.textContent).not.toMatch(/^\s*[S12]\s*$/);
  });

  it("names every control and says which mode is on", async () => {
    await freshMobile();
    openTab("a.md");
    stores.useMode.getState().setMode("split");
    await mount();
    expect(screen.getByRole("button", { name: "双栏" })).toBe(screen.getByTestId("mob-mode-split"));
    expect(screen.getByTestId("mob-mode-split").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("mob-mode-source").getAttribute("aria-pressed")).toBe("false");
    // The three segments are one control group, like the desktop 模式切换 (§5.2).
    expect(screen.getByRole("group", { name: "视图模式" })).toContainElement(screen.getByTestId("mob-mode-live"));
    for (const id of ["mob-drawer-toggle", "mob-save", "mob-more"]) {
      expect(screen.getByTestId(id).getAttribute("aria-label")).toBeTruthy();
    }
  });

  it("carries the 56/40/44 custom properties so app.css never restates them", async () => {
    await freshMobile();
    openTab("a.md");
    await mount();
    const style = screen.getByTestId("mob-toolbar").getAttribute("style") ?? "";
    expect(style).toContain("--mob-bar-h: 56px");
    expect(style).toContain("--mob-btn: 40px");
    expect(style).toContain("--mob-touch: 44px");
  });
});

describe("⋯ overflow: the commands the desktop bars own stay reachable", () => {
  it("lists 《01》§5.5's five entries in the documented order and runs the one that is enabled", async () => {
    await freshMobile();
    openTab("a.md");
    let ran: string | null = null;
    commandsMod.commands.register({ id: "find.inDoc", titleKey: "cmd.findInDoc", run: () => void (ran = "find.inDoc") });
    commandsMod.commands.register({ id: "view.settings", titleKey: "cmd.settings", run: () => void (ran = "view.settings") });
    // The other three are deliberately left unregistered: the menu must show them as
    // unavailable rather than pretend (FR-nav-06's other half).
    await mount();
    const more = screen.getByTestId("mob-more");
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(more);
    const menu = screen.getByTestId("mob-more-menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((x) => x.getAttribute("data-cmd"))).toEqual([
      "view.settings",
      "view.exportHtml",
      "find.inDoc",
      "view.themeToggle",
      "view.printDoc",
    ]);
    expect(items[0]?.getAttribute("aria-disabled")).toBe("false");
    for (const i of [1, 3, 4]) expect(items[i]?.getAttribute("aria-disabled")).toBe("true");
    // The chord travels with the entry, read from the live binding table: 查找 prints its
    // real Mod+F, and the commands with no chord print nothing at all. A chip that
    // invented a shortcut would be worse than an empty column (F-19 is about exactly that).
    expect(items[2]?.querySelector(".chord[data-command='find.inDoc']")).not.toBeNull();
    expect(items[0]?.querySelector(".chord")).toBeNull();
    expect(items[0]?.querySelector(".mob-menu__accel")?.textContent).toBe("");
    fireEvent.click(items[2]!);
    expect(ran).toBe("find.inDoc");
    expect(screen.queryByTestId("mob-more-menu")).toBeNull();
  });

  it("ignores a disabled entry and closes on Escape or a press outside", async () => {
    await freshMobile();
    openTab("a.md");
    let ran = 0;
    commandsMod.commands.register({ id: "view.exportHtml", titleKey: "cmd.exportHtml", run: () => void ran++, enabled: () => false });
    await mount();
    fireEvent.click(screen.getByTestId("mob-more"));
    fireEvent.click(within(screen.getByTestId("mob-more-menu")).getByRole("menuitem", { name: /导出|HTML/i }));
    expect(ran).toBe(0);
    expect(screen.queryByTestId("mob-more-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("mob-more"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("mob-more-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("mob-more"));
    fireEvent.mouseDown(screen.getByTestId("mob-toolbar"));
    expect(screen.queryByTestId("mob-more-menu")).toBeNull();
  });

  // §5.4 键盘五键 on the fourth context popup. The row list here is three commands, so the
  // walk is short — but the point of the shared hook (`panels/popupMenu.ts`) is that a phone
  // with a bluetooth keyboard gets the same five keys as the desktop's tree, tab strip and
  // preview 「⋯」, and that is only provable by pressing them here.
  it("takes focus on the first entry, walks with the arrows and hands back to 「⋯」", async () => {
    await freshMobile();
    openTab("a.md");
    await mount();
    const more = screen.getByTestId("mob-more");
    fireEvent.click(more);
    const menu = screen.getByTestId("mob-more-menu");
    const rows = within(menu).getAllByRole("menuitem") as HTMLElement[];
    // The row set is the contract test's job (read from 《01》 §5.5); this one walks them,
    // so it reads the count rather than restating a number that lives elsewhere.
    expect(rows.length).toBeGreaterThan(2);
    const last = rows[rows.length - 1]!;
    // APG: 「Each item in the menu has `tabindex` set to `-1`」 — the menu is one Tab stop.
    expect(rows.every((r) => r.getAttribute("tabindex") === "-1")).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(rows[0]!));

    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]!);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(last);
    // 不回绕：末端再按 ↓ 停住，与 menubar 那一支同源同判。
    fireEvent.keyDown(last, { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Home" });
    expect(document.activeElement).toBe(rows[0]!);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("mob-more-menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("Tab 离开时把焦点留在 ⋯，下一次 Tab 从工具条继续", async () => {
    await freshMobile();
    openTab("a.md");
    await mount();
    const more = screen.getByTestId("mob-more");
    fireEvent.click(more);
    const rows = within(screen.getByTestId("mob-more-menu")).getAllByRole("menuitem") as HTMLElement[];
    fireEvent.keyDown(rows[0]!, { key: "Tab" });
    await waitFor(() => expect(screen.queryByTestId("mob-more-menu")).toBeNull());
    expect(document.activeElement).toBe(more);
  });
});

describe("the guarded helpers back the sheet, not a second set of rules", () => {
  it("proves closeTab is the same prompt the desktop tab bar uses", async () => {
    await freshMobile();
    const id = openTab("a.md", true);
    let asked = 0;
    stores.useUi.getState().setAskDirty(async () => {
      asked++;
      return "discard";
    });
    expect(await docsMod.closeTab(id)).toBe(true);
    expect(asked).toBe(1);
    expect(stores.useTabs.getState().tabs).toHaveLength(0);
  });
});
