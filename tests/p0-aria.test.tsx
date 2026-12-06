/**
 * Basic ARIA contract (优化设计文档 §6.1「补齐 24×24 命中区与基础 ARIA」, F-11).
 *
 * The sizes are guarded in `p0-target-size.test.ts`; this is the *semantics* half —
 * the part a screenshot cannot show and a mouse user never notices. Each assertion
 * here maps to a concrete row of F-11's table, because every one of them is a claim
 * a screen reader makes to the user: if the attribute is missing or the id dangles,
 * the announcement is simply wrong rather than degraded.
 *
 * Mounted through the real `<App/>` on purpose. The failure being guarded against is
 * markup that a component test with a hand-rolled `<div role=combobox>` would bless:
 * the id the input publishes and the id the row carries have to agree, and only the
 * rendered tree can prove they do.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode, useOutline } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useQuick } from "../src/fs/quickOpen";
import { runCommand, commands } from "../src/app/commands";
import { t } from "../src/i18n";

const DOC = "# Alpha\n\n## Beta Section\n\nbody text\n";

async function mount(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
}

async function mountWithDoc(): Promise<void> {
  await mount();
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
}

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useOutline.getState().clear();
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true, statusbarVisible: true });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* combobox / listbox / option (§5.2 QuickPanel row)                   */
/* ------------------------------------------------------------------ */

/**
 * The listbox an open panel's `aria-controls` actually points at.
 *
 * Resolved through the attribute instead of a second testid: the IDREF *is* the
 * contract, and a test that looked the list up by testid would still pass after
 * someone renamed the id and left the attribute pointing at nothing.
 */
function listboxFor(input: HTMLElement): HTMLElement {
  const id = input.getAttribute("aria-controls");
  expect(id, "combobox names no listbox").toBeTruthy();
  const list = document.getElementById(id!);
  expect(list, `aria-controls points at a non-existent id: ${id}`).toBeTruthy();
  expect(list!.getAttribute("role")).toBe("listbox");
  return list!;
}

function assertCombobox(inputTestId: string): { input: HTMLElement; list: HTMLElement } {
  const input = screen.getByTestId(inputTestId);
  expect(input.getAttribute("role")).toBe("combobox");
  expect(input.getAttribute("aria-expanded")).toBe("true");
  expect(input.getAttribute("aria-autocomplete")).toBe("list");
  // a combobox with no accessible name announces only its value
  expect(input.getAttribute("aria-label"), `${inputTestId} has no accessible name`).toBeTruthy();
  const list = listboxFor(input);
  expect(list.getAttribute("aria-label"), "listbox with no accessible name").toBeTruthy();
  const options = within(list).getAllByRole("option");
  expect(options.length).toBeGreaterThan(0);
  for (const o of options) {
    // Ownership, not mere nesting: `aria-controls`/`aria-activedescendant` only work
    // on options the listbox *owns*. A wrapper that keeps its own role (a plain `li`
    // is a `listitem`) absorbs the option, and every attribute below stays correct
    // while the selection silently stops being announced.
    let p = o.parentElement;
    while (p && p !== list) {
      expect(p.getAttribute("role"), `${o.id} sits under a live "${p.getAttribute("role")}"` ).toBe("presentation");
      p = p.parentElement;
    }
    expect(p, `${o.id} is not inside the listbox`).toBe(list);
    expect(o.hasAttribute("id"), "aria-activedescendant needs a per-row id").toBe(true);
    expect(o.tabIndex, "an option is never its own tab stop").toBe(-1);
  }
  return { input, list };
}

/** The option `aria-activedescendant` points at, or `null` when it points at nothing. */
function activeOption(input: HTMLElement): HTMLElement | null {
  const id = input.getAttribute("aria-activedescendant");
  if (!id) return null;
  const el = document.getElementById(id);
  expect(el, `aria-activedescendant points at a non-existent id: ${id}`).toBeTruthy();
  return el;
}

describe("command palette is a combobox (F-11 / §5.2)", () => {
  beforeEach(async () => {
    await mountWithDoc();
    await runCommand("view.commandPalette");
    await waitFor(() => expect(screen.getByTestId("cmd-palette")).toBeTruthy());
  });

  it("wires input → listbox → options together", () => {
    const { input } = assertCombobox("cmd-input");
    expect(input.getAttribute("aria-label")).toBe(t("cmd.commandPalette"));
  });

  it("publishes exactly the selected row, and follows the arrow keys", () => {
    const input = screen.getByTestId("cmd-input");
    const first = activeOption(input);
    expect(first).toBeTruthy();
    expect(first!.getAttribute("aria-selected")).toBe("true");
    expect(first!.className).toContain("quick__row--on");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const second = activeOption(input);
    expect(second).not.toBe(first);
    expect(second!.getAttribute("aria-selected")).toBe("true");
    expect(first!.getAttribute("aria-selected")).toBe("false");
    // the visible mark and the announced selection are the same row — if they ever
    // disagree, the palette runs one command while reading out another
    expect(second!.className).toContain("quick__row--on");
    expect(within(listboxFor(input)).getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true")).toHaveLength(1);
  });

  it("keeps the input focused: the selection moves without focus leaving the field", () => {
    const input = screen.getByTestId("cmd-input");
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(input);
  });

  it("publishes nothing when the list is empty", () => {
    const input = screen.getByTestId("cmd-input");
    fireEvent.change(input, { target: { value: "zzzqqqxxx" } });
    expect(within(listboxFor(input)).queryAllByRole("option")).toHaveLength(0);
    // a dangling IDREF makes the reader announce a selection that does not exist
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("keeps an unavailable command listed but disabled (FR-nav-06)", async () => {
    // 导出 HTML is `enabled: () => active tab has a path`, so an untitled buffer is the
    // one case where a palette row is genuinely unavailable. The ARIA question is what
    // a reader says about it: it must still be announced (the user learns the command
    // exists and why it is inert) without being presented as a selectable target.
    useTabs.getState().openUntitled();
    // anti-vacuity: if the untitled tab were not actually active, the row would be
    // enabled and the assertion below would pass for the wrong reason.
    expect(commands.isEnabled("view.exportHtml")).toBe(false);
    const input = screen.getByTestId("cmd-input");
    fireEvent.change(input, { target: { value: "导出" } });
    const row = within(listboxFor(input))
      .getAllByRole("option")
      .find((o) => o.getAttribute("data-cmd") === "view.exportHtml");
    expect(row, "an unavailable command vanished from the list instead of disabling").toBeTruthy();
    expect(row!.getAttribute("aria-disabled")).toBe("true");
    // The point of the row's ARIA is that it stays *in* the listbox. A disabled option
    // that is filtered out teaches the user nothing about the command existing; a
    // disabled option that is announced teaches them exactly why Enter does nothing.
    expect(row!.getAttribute("role")).toBe("option");
    expect(row!.className).toContain("quick__row--off");
  });

  it("keeps the no-match row out of the option set", () => {
    const input = screen.getByTestId("cmd-input");
    fireEvent.change(input, { target: { value: "zzzqqqxxx" } });
    const empty = screen.getByTestId("cmd-list").querySelector(".quick__empty")!;
    expect(empty.getAttribute("role")).toBe("presentation");
    expect(empty.textContent).toBe(t("palette.noMatch"));
  });
});

describe("quick open and goto heading use the same pattern", () => {
  it("quick open", async () => {
    useWorkspace.getState().setRoot("/Root");
    await mount();
    await useQuick.getState().load("/Root");
    await runCommand("view.quickOpen");
    await waitFor(() => expect(screen.getByTestId("quick-open-input")).toBeTruthy());
    const { input } = assertCombobox("quick-open-input");
    expect(input.getAttribute("aria-label")).toBe(t("cmd.quickOpen"));
    expect(activeOption(input)).toBeTruthy();
  });

  it("goto heading", async () => {
    await mountWithDoc();
    await waitFor(() => expect(useOutline.getState().items.length).toBeGreaterThan(0));
    await runCommand("view.gotoHeading");
    await waitFor(() => expect(screen.getByTestId("goto-heading-input")).toBeTruthy());
    const { input } = assertCombobox("goto-heading-input");
    expect(input.getAttribute("aria-label")).toBe(t("cmd.gotoHeading"));
    // the row every other test addresses by testid must be the one being announced
    const id = input.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(id)!.getAttribute("data-testid")).toBe("goto-heading-row-mdh-0");
  });

  it("an empty quick-open list publishes no active descendant", async () => {
    // no workspace: the index is empty, so the panel renders only its hint row
    await mount();
    await runCommand("view.quickOpen");
    await waitFor(() => expect(screen.getByTestId("quick-open-input")).toBeTruthy());
    const input = screen.getByTestId("quick-open-input");
    expect(within(listboxFor(input)).queryAllByRole("option")).toHaveLength(0);
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("goto line has no listbox, so it claims none", async () => {
    await mountWithDoc();
    await runCommand("view.gotoLine");
    await waitFor(() => expect(screen.getByTestId("goto-line-input")).toBeTruthy());
    // A combobox with no listbox is a lie, and the arrow keys here move nothing: the
    // panel is an input + a context hint. Asserting the absence keeps someone from
    // "fixing the ARIA" by copy-pasting the attributes onto it.
    expect(screen.getByTestId("goto-line-input").getAttribute("role")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* named controls                                                      */
/* ------------------------------------------------------------------ */

describe("icon-only and segmented controls carry a name and a state", () => {
  it("the sidebar button says what it does, not just the chord (F-11 row 「侧栏开关」)", async () => {
    await mountWithDoc();
    const btn = screen.getByTestId("sidebar-toggle");
    const name = btn.getAttribute("aria-label") ?? "";
    expect(name).toBe(t("cmd.toggleSidebar"));
    // the regression this guards: `title="Ctrl+B"` was the entire accessible name, so
    // a screen reader read a shortcut with no verb.
    expect(name.toLowerCase()).not.toBe("ctrl+b");
    expect(btn.getAttribute("title")).toContain(name);
    expect(btn.getAttribute("title")).toContain("Ctrl+B");
  });

  it("the sidebar button publishes the state it toggles", async () => {
    await mountWithDoc();
    const btn = screen.getByTestId("sidebar-toggle");
    expect(btn.getAttribute("aria-expanded")).toBe(String(useUi.getState().sidebarOpen));
    fireEvent.click(btn);
    await waitFor(() => expect(btn.getAttribute("aria-expanded")).toBe(String(useUi.getState().sidebarOpen)));
  });

  it("模式切换 is a labelled group of three pressed-buttons (F-11 row 「状态栏模式按钮」)", async () => {
    await mountWithDoc();
    const group = screen.getByTestId("modeswitch");
    expect(group.getAttribute("role")).toBe("group");
    // was a hardcoded English "view mode" in a Chinese interface
    expect(group.getAttribute("aria-label")).toBe(t("status.modeGroup"));
    const btns = within(group).getAllByRole("button");
    expect(btns).toHaveLength(3);
    for (const b of btns) {
      expect(b.hasAttribute("aria-pressed")).toBe(true);
      const on = b.className.includes("modeswitch__btn--on");
      expect(b.getAttribute("aria-pressed")).toBe(String(on));
    }
    // exactly one mode is on, so 「pressed」 identifies the current mode unambiguously
    expect(btns.filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(1);
  });

  it("the toast dismiss button is named in the UI language (F-11 row 「Toast 关闭」)", async () => {
    await mount();
    useUi.getState().toast({ kind: "success", msg: "hello" });
    const x = await screen.findByRole("button", { name: t("common.close") });
    expect(x.className).toContain("toast__x");
    // the finding was a literal English "close" in a zh interface
    expect(x.getAttribute("aria-label")).not.toBe("close");
  });

  it("the tab close button keeps its per-tab name (F-11 row 「标签关闭按钮」)", async () => {
    await mountWithDoc();
    // §5.4「TabItem」 upgrades the name to 「关闭 {文件名}」: with several tabs open, a
    // row of identical「关闭标签」buttons tells a screen reader nothing about which
    // document is about to close. The generic key stays for the command palette and
    // the context menu, where the command *is* the whole point.
    const name = t("mob.closeTabNamed", { name: "alpha.md" });
    const closes = screen.getAllByRole("button", { name });
    expect(closes.length).toBe(1);
    expect(closes[0]!.className).toContain("tab__close");
    // no tab close button may still wear the file-name-free label
    const stale = screen
      .queryAllByRole("button", { name: t("cmd.closeTab") })
      .filter((b) => b.className.includes("tab__close"));
    expect(stale).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* live regions (§4.1.3 状态消息)                                      */
/* ------------------------------------------------------------------ */

describe("state changes are announced (§4.1.3)", () => {
  it("the find count is a polite live region (F-11 row 「查找计数」)", async () => {
    await mountWithDoc();
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    const count = screen.getByTestId("findbar-count");
    expect(count.getAttribute("role")).toBe("status");
    // `polite`, not `assertive`: the count changes on every keystroke, and an
    // assertive region would talk over the user mid-word.
    expect(count.getAttribute("aria-live")).toBe("polite");
    expect(count.getAttribute("aria-atomic")).toBe("true");
  });

  it("the toast already carries role=status and keeps it", async () => {
    await mount();
    useUi.getState().toast({ kind: "success", msg: "saved" });
    const toast = await screen.findByTestId("toast-success");
    expect(toast.getAttribute("role")).toBe("status");
  });
});

/* ------------------------------------------------------------------ */
/* settings tabs (F-11 row 「设置页签」)                               */
/* ------------------------------------------------------------------ */

describe("settings tab strip is a real tablist (F-11)", () => {
  beforeEach(async () => {
    await mountWithDoc();
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
  });

  afterEach(() => {
    fireEvent.click(screen.getByTestId("settings-close"));
  });

  it("exposes tablist / tab / aria-selected", () => {
    const tabs = within(screen.getByTestId("settings")).getAllByRole("tab");
    expect(tabs.map((x) => x.getAttribute("data-testid")).sort()).toEqual([
      "settings-tab-about",
      "settings-tab-keymap",
      "settings-tab-settings",
    ]);
    const selected = tabs.filter((x) => x.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]!.getAttribute("data-testid")).toBe("settings-tab-settings");
    expect(selected[0]!.getAttribute("aria-controls")).toBe(
      screen.getByTestId("settings").querySelector('[role="tabpanel"]')!.id,
    );
  });

  it("switching by mouse moves the selection, and the tablist stays a single tab stop", () => {
    const keymap = screen.getByTestId("settings-tab-keymap");
    fireEvent.click(keymap);
    expect(keymap.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("settings-tab-settings").getAttribute("aria-selected")).toBe("false");
    // Roving tabindex: a tablist is one stop in the Tab order, not N. Two stops would
    // mean the arrow-key contract below is decorative.
    const stops = within(screen.getByTestId("settings"))
      .getAllByRole("tab")
      .filter((x) => x.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.getAttribute("data-testid")).toBe("settings-tab-keymap");
  });

  it("ArrowRight / ArrowLeft move the selection and the focus together", () => {
    const settings = screen.getByTestId("settings-tab-settings");
    settings.focus();
    fireEvent.keyDown(settings, { key: "ArrowRight" });
    const keymap = screen.getByTestId("settings-tab-keymap");
    expect(keymap.getAttribute("aria-selected")).toBe("true");
    // focus follows: without it, the next arrow press would not even reach the tablist
    expect(document.activeElement).toBe(keymap);
    fireEvent.keyDown(keymap, { key: "ArrowLeft" });
    expect(settings.getAttribute("aria-selected")).toBe("true");
  });

  it("the visible 选中 mark and aria-selected stay on the same tab", () => {
    const keymap = screen.getByTestId("settings-tab-keymap");
    fireEvent.click(keymap);
    const marked = within(screen.getByTestId("settings"))
      .getAllByRole("tab")
      .filter((x) => x.className.includes("settings__tab--on"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toBe(keymap);
  });
});
