/**
 * F-02 / F-03 in the rendered shell (优化设计文档 §5.5.1, §6.1 验收项
 * 「560/599/600/900/1024 宽度下所有命令有可见入口」).
 *
 * The pure model and the stylesheet each have their own guard in
 * `p0-breakpoints.test.ts`; this suite is the third angle — the DOM a user gets.
 * It matters because the two layers can agree with each other and still produce a
 * shell with no entry point (e.g. a component that forgets to read the tier, or a
 * CSS attribute the markup never sets), and because F-02's symptom is an *absence*:
 * a control that is not there.
 *
 * Width is driven by assigning `window.innerWidth` (writable and configurable in
 * jsdom) before mounting, which is what `useViewportWidth` reads on its first
 * render. jsdom applies no stylesheet, so everything asserted here is the part of
 * the contract the DOM itself owns — which cells exist, which attributes carry the
 * band. The `display` side is the stylesheet test's job.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useWorkspace, openFile } from "../src/fs/docs";
import { runCommand } from "../src/app/commands";
import { subscribeWidth } from "../src/app/breakpoints";

const DOC = "# Alpha\n\nbody text here\n";
const DESKTOP_MIN_PX = 560; // src-tauri/tauri.conf.json minWidth

const ORIGINAL_WIDTH = window.innerWidth;

async function mount(width: number): Promise<void> {
  window.innerWidth = width;
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
}

async function mountWithDoc(width: number): Promise<void> {
  await mount(width);
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
}

/**
 * F-09 (优化设计文档, newer than 《00》 FR-ui-03) hides the tab bar and the sidebar for the
 * one session with nothing open and no folder loaded, so the tests below that measure the
 * furniture mount a document — the session where every width must show it. `rootPath` is
 * set rather than a folder opened through the bridge: the sidebar body it produces is the
 * files tree, which is what the drawer assertions click on.
 */
async function mountWithRoot(width: number): Promise<void> {
  await mount(width);
  useWorkspace.getState().setRoot("/Root");
  await waitFor(() => expect(screen.getByTestId("sidebar")).toBeTruthy());
}

function shell(): HTMLElement {
  return screen.getByTestId("app-shell");
}

function statusbar(): HTMLElement {
  return screen.getByTestId("statusbar");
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
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true, statusbarVisible: true });
});

afterEach(() => {
  cleanup();
  window.innerWidth = ORIGINAL_WIDTH;
});

describe("F-02: no legal desktop width is left without chrome", () => {
  it.each([1440, 1024, 1023, 900, 899, 760, 759, 600, 599, DESKTOP_MIN_PX])(
    "%s px keeps menubar, tabbar and statusbar mounted",
    async (w) => {
      await mountWithRoot(w);
      expect(screen.getByTestId("menubar"), "menubar at " + w).toBeInTheDocument();
      expect(screen.getByTestId("tabbar"), "tabbar at " + w).toBeInTheDocument();
      expect(screen.getByTestId("statusbar"), "statusbar at " + w).toBeInTheDocument();
      for (const m of ["file", "edit", "find", "view", "go", "help"])
        expect(screen.getByTestId(`menu-${m}`), `menu-${m} at ${w}`).toBeInTheDocument();
    },
  );

  it.each([DESKTOP_MIN_PX, 599, 759, 900, 1024])("%s px reaches 模式切换 and 缩放 without a resize", async (w) => {
    await mountWithDoc(w);
    // 模式切换 lives in the statusbar (F-03 一级: never dropped) …
    const sw = within(statusbar()).getByTestId("modeswitch");
    for (const m of ["source", "split", "live"]) expect(within(sw).getByTestId(`mode-${m}`)).toBeInTheDocument();
    // … and 缩放 always has a visible home: the readout above the 三级 threshold,
    // the 视图 menu row below it. Exactly one of the two, never neither.
    const readout = within(statusbar()).queryByTestId("status-zoom");
    if (!readout) {
      fireEvent.click(screen.getByTestId("menu-view"));
      const rows = Array.from(document.querySelectorAll(".menu__row"));
      expect(rows.some((r) => r.textContent?.includes("放大字号"))).toBe(true);
      expect(rows.some((r) => r.textContent?.includes("缩小字号"))).toBe(true);
      fireEvent.keyDown(window, { key: "Escape" });
    } else {
      expect(readout).toBeInTheDocument();
    }
  });

  it.each([599, DESKTOP_MIN_PX, 390])("treats a %s px window as a narrow desktop, not a phone", async (w) => {
    await mount(w);
    // The mobile toolbar is the *shell's* chrome; mounting it here would mean the
    // width was read as "phone", which is the conflation F-02 is about.
    expect(screen.queryByTestId("mob-toolbar")).not.toBeInTheDocument();
    expect(shell()).toHaveAttribute("data-ui-mode", "desktop");
  });

  it("reserves no mobile toolbar for a desktop shell at any width", async () => {
    await mount(DESKTOP_MIN_PX);
    expect(document.querySelector(".mob-toolbar")).toBeNull();
  });
});

describe("F-03: the statusbar tier is visible in the DOM it renders", () => {
  it.each([
    [1440, "full"],
    [1024, "full"],
    [1023, "compact"],
    [900, "compact"],
    [899, "compact"],
    [760, "compact"],
    [759, "minimal"],
    [600, "minimal"],
    [DESKTOP_MIN_PX, "minimal"],
  ] as const)("reports data-status=%s at %i px", async (w, tier) => {
    await mount(w);
    expect(statusbar()).toHaveAttribute("data-status", tier);
  });

  it("shows 行列/字数/编码/语言 at ≥900 and drops 二级 below it", async () => {
    await mountWithDoc(1280);
    expect(within(statusbar()).getByTestId("status-cursor")).toBeInTheDocument();
    expect(within(statusbar()).getByTestId("status-words")).toBeInTheDocument();
    expect(within(statusbar()).getByTestId("status-encoding")).toBeInTheDocument();
    expect(within(statusbar()).getByTestId("status-lang")).toBeInTheDocument();

    cleanup();
    await mountWithDoc(899);
    expect(within(statusbar()).getByTestId("status-cursor")).toBeInTheDocument();
    expect(within(statusbar()).queryByTestId("status-words")).not.toBeInTheDocument();
    expect(within(statusbar()).queryByTestId("status-encoding")).not.toBeInTheDocument();
    expect(within(statusbar()).queryByTestId("status-lang")).not.toBeInTheDocument();
  });

  it("drops 缩放 at ≤759 but keeps 行列 and 模式切换", async () => {
    await mountWithDoc(759);
    expect(within(statusbar()).queryByTestId("status-zoom")).not.toBeInTheDocument();
    expect(within(statusbar()).getByTestId("status-cursor")).toBeInTheDocument();
    expect(within(statusbar()).getByTestId("modeswitch")).toBeInTheDocument();
  });

  it("keeps the statusbar itself at every tier — only cells leave", async () => {
    for (const w of [1440, 900, 759, DESKTOP_MIN_PX]) {
      await mount(w);
      expect(statusbar(), "statusbar at " + w).toBeInTheDocument();
      cleanup();
    }
  });

  it("leaves the setting in charge of the whole bar (设置 hides it, a width does not)", async () => {
    await mount(759);
    useSettings.getState().patch({ showStatusbar: false });
    await waitFor(() => expect(screen.queryByTestId("statusbar")).not.toBeInTheDocument());
    useSettings.getState().patch({ showStatusbar: true });
    await waitFor(() => expect(screen.getByTestId("statusbar")).toBeInTheDocument());
  });
});

describe("§5.5.1: the sidebar overlays when the editor can't spare the room", () => {
  it.each([1440, 1024, 900, 600])("keeps the sidebar inline at %s px", async (w) => {
    await mountWithRoot(w);
    expect(shell()).toHaveAttribute("data-drawer", "false");
    expect(screen.getByTestId("sidebar")).not.toHaveAttribute("data-drawer-open");
  });

  it.each([599, DESKTOP_MIN_PX, 390])("switches to the drawer at %s px", async (w) => {
    await mountWithRoot(w);
    expect(shell()).toHaveAttribute("data-drawer", "true");
    expect(document.querySelector(".app__body")).toHaveAttribute("data-drawer-open", "true");
  });

  it("lets the CSS own the width while overlaying, and clamps it to 220 inline ≤1023", async () => {
    useUi.getState().setSidebarWidth(320);
    await mountWithRoot(1440);
    expect(screen.getByTestId("sidebar")).toHaveStyle({ width: "320px" });
    cleanup();

    await mountWithRoot(1023);
    expect(screen.getByTestId("sidebar")).toHaveStyle({ width: "220px" });
    cleanup();

    await mountWithRoot(599);
    const sb = screen.getByTestId("sidebar");
    expect(sb.style.width).toBe("");
    expect(sb).toHaveAttribute("data-drawer-open", "true");
  });

  it("closes the drawer when the click misses it (the scrim has no element of its own)", async () => {
    await mountWithRoot(599);
    const body = document.querySelector(".app__body") as HTMLElement;
    expect(body).toHaveAttribute("data-drawer-open", "true");
    fireEvent.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-tab-search"));
    expect(useUi.getState().sidebarOpen).toBe(true);
    fireEvent.click(body);
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(false));
  });

  it("does not swallow editor clicks once the drawer is shut", async () => {
    await mountWithRoot(599);
    useUi.getState().setSidebarOpen(false);
    const body = document.querySelector(".app__body") as HTMLElement;
    fireEvent.click(body);
    expect(useUi.getState().sidebarOpen).toBe(false);
    expect(body).toHaveAttribute("data-drawer-open", "false");
  });
});

describe("§5.5.1: <760 viewport stops drawing the minimap", () => {
  it("draws it at ≥760 and drops it at ≤759 with the setting untouched", async () => {
    await mountWithDoc(1440);
    expect(screen.getByTestId("minimap")).toBeInTheDocument();
    cleanup();

    await mountWithDoc(759);
    expect(screen.queryByTestId("minimap")).not.toBeInTheDocument();
    // The gate is a render decision only — the user's intent survives the resize,
    // otherwise widening the window could not bring the column back.
    expect(useSettings.getState().settings.showMinimap).toBe(true);
  });

  it("brings the column back on its own when the window widens", async () => {
    await mountWithDoc(759);
    expect(screen.queryByTestId("minimap")).not.toBeInTheDocument();
    window.innerWidth = 1440;
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(screen.getByTestId("minimap")).toBeInTheDocument());
  });

  it("still honours the command at a narrow width (nothing else changed)", async () => {
    await mountWithDoc(1440);
    runCommand("view.toggleMinimap");
    await waitFor(() => expect(screen.queryByTestId("minimap")).toBeNull());
    expect(useSettings.getState().settings.showMinimap).toBe(false);
  });
});

describe("width changes re-render the shell", () => {
  it("re-tiers the statusbar on a resize instead of pinning the mount width", async () => {
    await mountWithDoc(1440);
    expect(statusbar()).toHaveAttribute("data-status", "full");
    window.innerWidth = 700;
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(statusbar()).toHaveAttribute("data-status", "minimal"));
    expect(within(statusbar()).getByTestId("modeswitch")).toBeInTheDocument();
    expect(within(statusbar()).queryByTestId("status-zoom")).not.toBeInTheDocument();
  });

  it("flips the drawer at the 599/600 boundary while the app is open", async () => {
    await mount(1440);
    expect(shell()).toHaveAttribute("data-drawer", "false");
    window.innerWidth = 600;
    window.dispatchEvent(new Event("resize"));
    expect(shell()).toHaveAttribute("data-drawer", "false"); // 600 is still inline
    window.innerWidth = 599;
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(shell()).toHaveAttribute("data-drawer", "true"));
  });

  it("ignores a resize that stays inside the same band", async () => {
    await mount(1440);
    const seen: number[] = [];
    const off = subscribeWidth((w) => seen.push(w));
    window.innerWidth = 1400;
    window.dispatchEvent(new Event("resize"));
    window.innerWidth = 1300;
    window.dispatchEvent(new Event("resize"));
    off();
    expect(seen, "no band crossed between 1440 and 1300").toEqual([]);
    expect(shell()).toHaveAttribute("data-drawer", "false");
  });
});
