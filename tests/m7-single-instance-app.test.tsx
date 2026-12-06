/**
 * FR-tab-04 单实例 (B61) — the delivered file must survive session restore.
 *
 * `m7-single-instance.test.ts` proves the queue protocol. What only a real `<App />`
 * mount can prove is the *ordering*, which is where this feature is actually fragile:
 * settings load asynchronously, so `restoreSession()` usually finishes **after** the
 * delivered file has been opened, and an unguarded restore re-activates the remembered
 * tab. To a user that is indistinguishable from `mditor other.md` having failed.
 *
 * So the assertions below are deliberately about which tab is *active* after the whole
 * startup settles — not merely about which tabs exist.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { useTabs, useMode, useUi } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { useWorkspace, drainFileOpenQueue, __resetFileOpenDelivery } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";

const SEED = { "old.md": "# Old\n\nremembered\n", "new.md": "# New\n\nfrom cli\n" };

/** the web bridge's stand-in for the single-instance plugin handing us a path */
function queueFileOpen(path: string): void {
  const fire = (globalThis as Record<string, unknown>).__mditor_queueFileOpen as
    | ((p: string) => void)
    | undefined;
  if (!fire) throw new Error("web bridge has no __mditor_queueFileOpen hook");
  fire(path);
}

function activePath(): string | null {
  const s = useTabs.getState();
  const tab = s.activeId ? s.tabs.find((t) => t.id === s.activeId) : null;
  return tab ? tab.path : null;
}

function openPaths(): string[] {
  return useTabs
    .getState()
    .tabs.map((t) => t.path)
    .filter((p): p is string => !!p);
}

/** write a session the way a previous run would have left one */
async function seedSession(openFiles: string[], active: string | null): Promise<void> {
  const b = bridge_of();
  await b.writeAppData(
    "session.json",
    JSON.stringify({ openFiles, active, root: null, v: 1 }),
  );
}

function bridge_of() {
  const b = createWebBridge({ seed: SEED });
  setBridge(b);
  return b;
}

beforeEach(async () => {
  __resetSessionGate();
  __resetFileOpenDelivery();
  bridge_of();
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, sidebarTab: "files", toasts: [], sidebarOpen: true });
});

describe("FR-tab-04 delivered file outranks the restored session", () => {
  it("the delivered tab is the active one once startup has settled", async () => {
    await seedSession(["/Root/old.md"], "/Root/old.md");
    // a second launch arrives while the app is still starting up
    queueFileOpen("/Root/new.md");
    render(<App />);
    await waitFor(() => expect(openPaths().sort()).toEqual(["/Root/new.md", "/Root/old.md"]));
    // the remembered tab is restored …
    expect(openPaths()).toContain("/Root/old.md");
    // … but it is *not* what the user asked to see
    await waitFor(() => expect(activePath()).toBe("/Root/new.md"));
  });

  it("the queue is drained even when restore-session is switched off", async () => {
    useSettings.getState().patch({ restoreSession: false });
    await seedSession(["/Root/old.md"], "/Root/old.md");
    queueFileOpen("/Root/new.md");
    render(<App />);
    await waitFor(() => expect(activePath()).toBe("/Root/new.md"));
    expect(openPaths()).toEqual(["/Root/new.md"]);
  });

  it("with nothing delivered, restore still activates the remembered tab", async () => {
    // the B61 guard must not become a regression: with no external open, the
    // remembered tab wins exactly as before
    await seedSession(["/Root/old.md", "/Root/new.md"], "/Root/new.md");
    render(<App />);
    await waitFor(() => expect(openPaths().sort()).toEqual(["/Root/new.md", "/Root/old.md"]));
    await waitFor(() => expect(activePath()).toBe("/Root/new.md"));
  });

  it("restore awaits an in-flight delivery instead of racing it", async () => {
    // the drain is single-flight *and* awaitable, so restore sees a settled queue
    // regardless of how the two entry points interleave
    await seedSession(["/Root/old.md"], "/Root/old.md");
    queueFileOpen("/Root/new.md");
    const drain = drainFileOpenQueue();
    render(<App />);
    expect(await drain).toBe(1);
    await waitFor(() => expect(activePath()).toBe("/Root/new.md"));
    // both tabs are in the bar (`tab-<id>` is per tab; `tab-new`/`tab-ctxmenu` are
    // buttons whose ids share the prefix, so the count is anchored on the ids)
    for (const p of openPaths()) {
      const tab = useTabs.getState().findByPath(p);
      if (!tab) throw new Error(`no tab for ${p}`);
      expect(screen.getByTestId(`tab-${tab.id}`)).toBeInTheDocument();
    }
  });
});
