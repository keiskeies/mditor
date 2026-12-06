/**
 * M10: mobile-mode detection tests.
 *
 * `mobileMode.ts` exposes:
 *  - `getCachedUiMode()` — synchronous read, defaults to "desktop"
 *  - `resolveUiMode()` — async, calls bridge().appInfo()
 *  - `useIsMobile()` — React hook
 *  - `useUiModeAttr()` — returns the data-ui-mode string
 *
 * Each test uses `vi.resetModules()` + dynamic imports so the module-level
 * `_cached` in `mobileMode.ts` and `impl` in `bridge/index.ts` start fresh.
 * `createWebBridge` is imported from `src/bridge/web.ts` (same specifier as
 * other test files) and used to seed the fresh `impl`.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

type BridgeMod = typeof import("../src/bridge");
type WebMod = typeof import("../src/bridge/web");
type MM = typeof import("../src/app/mobileMode");

async function fresh() {
  vi.resetModules();
  const bridgeMod = (await import("../src/bridge")) as BridgeMod;
  const webMod = (await import("../src/bridge/web")) as WebMod;
  bridgeMod.setBridge(webMod.createWebBridge({ seed: {} }));
  const mm = (await import("../src/app/mobileMode")) as MM;
  return { mm, bridgeMod, webMod };
}

function overrideUiMode(
  bridgeMod: BridgeMod,
  webMod: WebMod,
  uiMode: "desktop" | "mobile",
) {
  const real = webMod.createWebBridge({ seed: {} });
  bridgeMod.setBridge({
    ...real,
    appInfo: async () => ({
      version: "0.1.0",
      platform: "android",
      uiMode,
    }),
  } as import("../src/bridge").MBridge);
}

describe("getCachedUiMode", () => {
  it("returns 'desktop' before resolveUiMode is called", async () => {
    const { mm } = await fresh();
    expect(mm.getCachedUiMode()).toBe("desktop");
  });
});

describe("resolveUiMode", () => {
  it("returns 'mobile' when bridge reports mobile platform", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    overrideUiMode(bridgeMod, webMod, "mobile");
    expect(await mm.resolveUiMode()).toBe("mobile");
  });

  it("returns 'desktop' when bridge reports desktop platform", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    overrideUiMode(bridgeMod, webMod, "desktop");
    expect(await mm.resolveUiMode()).toBe("desktop");
  });

  it("falls back to 'desktop' when bridge().appInfo() throws", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    const real = webMod.createWebBridge({ seed: {} });
    bridgeMod.setBridge({
      ...real,
      appInfo: async () => {
        throw new Error("no bridge installed");
      },
    } as import("../src/bridge").MBridge);
    expect(await mm.resolveUiMode()).toBe("desktop");
  });

  it("caches the result: second call does not re-query the bridge", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    let calls = 0;
    const real = webMod.createWebBridge({ seed: {} });
    bridgeMod.setBridge({
      ...real,
      appInfo: async () => {
        calls++;
        return { version: "0.1.0", platform: "ios", uiMode: "mobile" };
      },
    } as import("../src/bridge").MBridge);
    expect(await mm.resolveUiMode()).toBe("mobile");
    expect(await mm.resolveUiMode()).toBe("mobile");
    expect(calls).toBe(1);
  });
});

describe("useIsMobile", () => {
  it("renders false (desktop) by default in tests", async () => {
    const { mm } = await fresh();
    const Result = () => {
      const isMobile = mm.useIsMobile();
      return <div data-testid="result">{String(isMobile)}</div>;
    };
    render(<Result />);
    await waitFor(() => expect(screen.getByTestId("result").textContent).toBe("false"));
    cleanup();
  });

  it("renders true when bridge reports mobile", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    overrideUiMode(bridgeMod, webMod, "mobile");
    const Result = () => {
      const isMobile = mm.useIsMobile();
      return <div data-testid="result">{String(isMobile)}</div>;
    };
    render(<Result />);
    await waitFor(() => expect(screen.getByTestId("result").textContent).toBe("true"));
    cleanup();
  });
});

describe("useUiModeAttr", () => {
  it("returns 'desktop' string by default", async () => {
    const { mm } = await fresh();
    const Result = () => {
      const attr = mm.useUiModeAttr();
      return <div data-testid="attr" data-mode={attr} />;
    };
    render(<Result />);
    await waitFor(() => expect(screen.getByTestId("attr").getAttribute("data-mode")).toBe("desktop"));
    cleanup();
  });

  it("returns 'mobile' string when bridge reports mobile", async () => {
    const { mm, bridgeMod, webMod } = await fresh();
    overrideUiMode(bridgeMod, webMod, "mobile");
    const Result = () => {
      const attr = mm.useUiModeAttr();
      return <div data-testid="attr" data-mode={attr} />;
    };
    render(<Result />);
    await waitFor(() => expect(screen.getByTestId("attr").getAttribute("data-mode")).toBe("mobile"));
    cleanup();
  });
});
