/**
 * F-16 字标 in a real `<App/>` — the half `p2-brand-contract` cannot see.
 *
 * The source test proves the name lives in one constant. Only a mount proves what a
 * screen reader and an eye get:
 *
 *  1. **The name is spoken once.** The tile repeats the initial, so it is `aria-hidden`;
 *     without that, the accessible name of the welcome brand is "M MDitor".
 *  2. **Each surface shows one lockup**, and the status bar's is the text-only variant
 *     《00》 §4.2 asks for (the bar is 24px; a 46px tile would push the readouts out).
 *  3. **Nothing else on screen spells the product name** — the pre-F-16 shape was Welcome
 *     and the status bar disagreeing about it, which a source grep cannot distinguish from
 *     a doc comment.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { App } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { BRAND_NAME } from "../src/app/brand";

function resetStores() {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
}

beforeEach(() => {
  cleanup();
  resetStores();
  setBridge(createWebBridge({ seed: { "a.md": "hello a" } }));
});

afterEach(() => cleanup());

describe("字标 rendered", () => {
  it("spells the name once on the welcome page and hides the tile from the a11y tree", async () => {
    render(<App />);
    const brand = await screen.findByTestId("welcome-brand");
    const marks = brand.querySelectorAll(".brandmark");
    expect(marks.length).toBe(1);
    // The brand row also carries the version chip and, in an empty session, the sidebar
    // toggle — so the name assertion targets the lockup rather than the whole row.
    expect(brand.querySelector(".brandmark__name")!.textContent).toBe(BRAND_NAME);
    const tile = brand.querySelector(".brandmark__tile")!;
    expect(tile).toBeTruthy();
    expect(tile.getAttribute("aria-hidden")).toBe("true");
    expect(tile.textContent).toBe(BRAND_NAME.charAt(0));
  });

  it("keeps the status bar lockup text-only, in the cell 《00》 §4.2 names", async () => {
    render(<App />);
    const bar = await screen.findByTestId("statusbar");
    const logo = bar.querySelector(".statusbar__logo")!;
    expect(logo.textContent).toBe(BRAND_NAME);
    expect(logo.querySelector(".brandmark__tile")).toBeNull();
    // The cell order is a separate contract (m7-breadcrumb-app); only the wordmark's own
    // footprint matters here: one lockup, no second copy of the name in the bar.
    expect(bar.querySelectorAll(".brandmark").length).toBe(1);
  });

  it("does not print the product name anywhere the brand component is not", async () => {
    render(<App />);
    const root = await screen.findByTestId("app-shell");
    // `<title>` is the window-title contract (FR-file-08, `windowTitleFor`), so the scan
    // stays inside the shell. Inside it, anything spelling the product name must come from
    // `BrandMark` — the menubar's 关于 label stopped naming the product with F-16, so an
    // exact match cannot hit it, and neither can the about page (it renders `<BrandMark/>`).
    const spellers = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(
      (el) => el.children.length === 0 && el.textContent?.trim() === BRAND_NAME && !el.closest(".brandmark"),
    );
    expect(spellers.map((el) => `${el.tagName}.${el.className}`)).toEqual([]);
  });
});
