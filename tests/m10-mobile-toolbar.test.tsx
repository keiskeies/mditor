/**
 * M10 FR-mob-01: mobile toolbar component tests.
 *
 * The toolbar renders only when `uiMode === "mobile"`. With the web bridge
 * (which reports `uiMode: "desktop"` by default) it renders nothing.
 * We use `vi.resetModules()` + dynamic imports to swap the bridge to a
 * mobile-reporting one, then render `<MobileToolbar />` and assert the
 * DOM structure.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

type BridgeMod = typeof import("../src/bridge");
type WebMod = typeof import("../src/bridge/web");
type MM = typeof import("../src/app/mobileMode");
type Toolbar = typeof import("../src/panels/mobileToolbar");
type StoresMod = typeof import("../src/app/stores");

async function freshMobile() {
  vi.resetModules();
  const bridgeMod = (await import("../src/bridge")) as BridgeMod;
  const webMod = (await import("../src/bridge/web")) as WebMod;
  bridgeMod.setBridge(webMod.createWebBridge({ seed: {} }));
  const mm = (await import("../src/app/mobileMode")) as MM;
  const Toolbar = (await import("../src/panels/mobileToolbar")) as Toolbar;
  const storesMod = (await import("../src/app/stores")) as StoresMod;
  return { mm, Toolbar, bridgeMod, webMod, storesMod };
}

function setMobile(bridgeMod: BridgeMod, webMod: WebMod) {
  const real = webMod.createWebBridge({ seed: {} });
  bridgeMod.setBridge({
    ...real,
    appInfo: async () => ({
      version: "0.1.0",
      platform: "android",
      uiMode: "mobile",
    }),
  } as import("../src/bridge").MBridge);
}

describe("MobileToolbar — desktop mode (uiMode=desktop)", () => {
  it("renders nothing when bridge reports desktop", async () => {
    const { Toolbar } = await freshMobile();
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      const el = screen.queryByTestId("mob-toolbar");
      expect(el).toBeNull();
    });
    cleanup();
  });
});

describe("MobileToolbar — mobile mode (uiMode=mobile)", () => {
  it("renders the toolbar structure", async () => {
    const { Toolbar, bridgeMod, webMod } = await freshMobile();
    setMobile(bridgeMod, webMod);
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      expect(screen.getByTestId("mob-toolbar")).not.toBeNull();
    });
    expect(screen.getByTestId("mob-drawer-toggle")).not.toBeNull();
    expect(screen.getByTestId("mob-toolbar-title")).not.toBeNull();
    expect(screen.getByTestId("mob-mode-source")).not.toBeNull();
    expect(screen.getByTestId("mob-mode-split")).not.toBeNull();
    expect(screen.getByTestId("mob-mode-live")).not.toBeNull();
    expect(screen.getByTestId("mob-save")).not.toBeNull();
    cleanup();
  });

  it("shows the active tab name in the title area", async () => {
    const { Toolbar, bridgeMod, webMod, storesMod } = await freshMobile();
    setMobile(bridgeMod, webMod);
    const useTabs = storesMod.useTabs;
    const id = useTabs.getState().open({ id: "t-test", path: "/Root/test.md", name: "test.md", dirty: false, eol: "lf", bom: false });
    useTabs.getState().setActive(id);
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      const title = screen.getByTestId("mob-toolbar-title");
      expect(title.textContent).toBe("test.md");
    });
    cleanup();
  });

  it("marks the active mode button", async () => {
    const { Toolbar, bridgeMod, webMod, storesMod } = await freshMobile();
    setMobile(bridgeMod, webMod);
    const useMode = storesMod.useMode;
    useMode.getState().setMode("live");
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      const live = screen.getByTestId("mob-mode-live");
      expect(live.className).toContain("active");
      const source = screen.getByTestId("mob-mode-source");
      expect(source.className).not.toContain("active");
    });
    cleanup();
  });

  it("drawer toggle button toggles the sidebar", async () => {
    const { Toolbar, bridgeMod, webMod, storesMod } = await freshMobile();
    setMobile(bridgeMod, webMod);
    const useUi = storesMod.useUi;
    // Default store state: sidebarOpen=true. Reset to false so we can
    // verify the toggle opens it.
    useUi.setState({ sidebarOpen: false });
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      expect(screen.getByTestId("mob-drawer-toggle")).not.toBeNull();
    });
    fireEvent.click(screen.getByTestId("mob-drawer-toggle"));
    await waitFor(() => {
      expect(useUi.getState().sidebarOpen).toBe(true);
    });
    cleanup();
  });

  it("mode buttons trigger the view mode commands", async () => {
    const { Toolbar, bridgeMod, webMod, storesMod } = await freshMobile();
    setMobile(bridgeMod, webMod);
    const useMode = storesMod.useMode;
    // Register the view mode commands (normally done in App.tsx)
    const commandsMod = await import("../src/app/commands");
    commandsMod.commands.register({ id: "view.modeSource", titleKey: "cmd.modeSource", run: () => useMode.getState().setMode("source") });
    commandsMod.commands.register({ id: "view.modeSplit", titleKey: "cmd.modeSplit", run: () => useMode.getState().setMode("split") });
    commandsMod.commands.register({ id: "view.modeLive", titleKey: "cmd.modeLive", run: () => useMode.getState().setMode("live") });
    useMode.getState().setMode("source");
    render(<Toolbar.MobileToolbar />);
    await waitFor(() => {
      expect(screen.getByTestId("mob-mode-source").className).toContain("active");
    });
    fireEvent.click(screen.getByTestId("mob-mode-split"));
    await waitFor(() => {
      expect(useMode.getState().mode).toBe("split");
      expect(screen.getByTestId("mob-mode-split").className).toContain("active");
    });
    fireEvent.click(screen.getByTestId("mob-mode-live"));
    await waitFor(() => {
      expect(useMode.getState().mode).toBe("live");
      expect(screen.getByTestId("mob-mode-live").className).toContain("active");
    });
    cleanup();
  });
});
