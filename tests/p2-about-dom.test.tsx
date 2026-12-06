/**
 * F-16 关于页 dom 契约 (《01》 §6.3 「关于页」、《02》 画板 4 「… 键位 / 关于」).
 *
 * tests/p2-about-contract reads the source; this file proves what only exists once React has
 * rendered: the menu item really opens the dialog on its third tab, the version row is filled
 * from `bridge().appInfo()` rather than a literal, the header loses the search box the page
 * cannot answer, and the three-tab ring keeps a single Tab stop with the focus following the
 * arrows (F-11 — the reason the tablist handles keys at all).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useWorkspace } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings";
import { BRAND_NAME } from "../src/app/brand";
import { t } from "../src/i18n";

function mountBridge(platform?: string): void {
  setBridge(createWebBridge({ seed: { "a.md": "# A\n" }, platform }));
}

async function openAbout(): Promise<HTMLElement> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await runCommand("help.about");
  await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
  return screen.getByTestId("settings");
}

beforeEach(() => {
  __resetSessionGate();
  mountBridge();
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files" });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* 入口与内容                                                          */
/* ------------------------------------------------------------------ */

describe("帮助 → 关于 opens the page", () => {
  it("lands on the third tab of the settings dialog", async () => {
    const dlg = await openAbout();
    expect(dlg.getAttribute("data-tab")).toBe("about");
    expect(screen.getByTestId("about-view")).toBeTruthy();
    expect(screen.getByTestId("settings-tab-about").getAttribute("aria-selected")).toBe("true");
    // The dialog and its body are named after the selected tab, not after 「设置」.
    expect(dlg.getAttribute("aria-label")).toBe(t("settings.tab.about"));
    expect(screen.getByRole("tabpanel").getAttribute("aria-label")).toBe(t("settings.tab.about"));
  });

  it("prints the wordmark and the three bridge facts", async () => {
    await openAbout();
    const page = screen.getByTestId("about-view");
    // The name comes from the brand component, so the tile is here too (unlike the status bar).
    expect(page.querySelector(".brandmark__name")?.textContent).toBe(BRAND_NAME);
    expect(page.querySelector(".brandmark__tile")).toBeTruthy();
    expect(page.textContent).toContain(t("about.desc"));
    // The web bridge reports { version: "web", platform: "web", uiMode: "desktop" }, and the
    // rows are empty until that promise lands — a literal filled in while waiting would be
    // the fabricated fact this page is specifically not allowed to have.
    const value = (id: string): string => screen.getByTestId(`about-value-${id}`).textContent ?? "";
    await waitFor(() => expect(value("platform")).toBe("Web"));
    expect(value("version")).toBe("web");
    expect(value("uiMode")).toBe(t("about.uiMode.desktop"));
    expect(page.textContent).toContain(t("about.version"));
    expect(page.textContent).toContain(t("about.platform"));
    expect(page.textContent).toContain(t("about.uiMode"));
  });

  it("spells the platform the way the platform does", async () => {
    mountBridge("macos");
    await openAbout();
    await waitFor(() => expect(screen.getByTestId("about-view").textContent).toContain("macOS"));
    expect(screen.getByTestId("about-view").getAttribute("data-platform")).toBe("macos");
  });

  it("points at the other two tabs in the foot instead of a dead end", async () => {
    await openAbout();
    expect(screen.getByTestId("about-legend").textContent).toBe(t("about.legend"));
    expect(screen.queryByTestId("keymap-legend")).toBeNull();
    // 完成 stays the only primary action (《02》 画板 4 bottom strip).
    expect(screen.getByTestId("settings-close").className).toContain("settings__btn--go");
    expect(screen.queryByTestId("settings-reset")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 这一页没有可过滤/可跳转的东西                                        */
/* ------------------------------------------------------------------ */

describe("关于页不留空控件", () => {
  it("没有搜索框，也没有分区导航", async () => {
    await openAbout();
    expect(screen.queryByTestId("settings-search")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByTestId("settings-nav-appearance")).toBeNull();
  });

  it("切到设置页签搜索框回来，切回关于再收起", async () => {
    await openAbout();
    fireEvent.click(screen.getByTestId("settings-tab-settings"));
    expect(screen.getByTestId("settings-search")).toBeTruthy();
    expect(screen.getByTestId("settings-nav-appearance")).toBeTruthy();
    fireEvent.click(screen.getByTestId("settings-tab-about"));
    expect(screen.queryByTestId("settings-search")).toBeNull();
    expect(screen.getByTestId("about-view")).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* 三页签的键盘契约（F-11）                                             */
/* ------------------------------------------------------------------ */

describe("三页签仍是一个 Tab 停靠点", () => {
  it("箭头走完三个再回到起点，焦点始终跟着选中项", async () => {
    await openAbout();
    const about = screen.getByTestId("settings-tab-about");
    about.focus();
    fireEvent.keyDown(about, { key: "ArrowRight" });
    const settings = screen.getByTestId("settings-tab-settings");
    expect(settings.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(settings);
    fireEvent.keyDown(settings, { key: "ArrowRight" });
    const keymap = screen.getByTestId("settings-tab-keymap");
    expect(keymap.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(keymap);
    fireEvent.keyDown(keymap, { key: "ArrowLeft" });
    expect(settings.getAttribute("aria-selected")).toBe("true");
  });

  it("只有选中页签可 Tab，其余带 tabindex=-1", async () => {
    await openAbout();
    const tabs = within(screen.getByTestId("settings")).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    const stops = tabs.filter((x) => x.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(screen.getByTestId("settings-tab-about"));
  });

  it("进入时焦点落在选中页签（这一页没有搜索框可去）", async () => {
    await openAbout();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("settings-tab-about")));
  });

  it("Escape 关掉页面，焦点还给打开它的控件", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    const opener = screen.getByTestId("sidebar-toggle");
    opener.focus();
    await runCommand("help.about");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    expect(document.activeElement).toBe(opener);
    expect(useUi.getState().quickPanel).toBeNull();
  });
});
