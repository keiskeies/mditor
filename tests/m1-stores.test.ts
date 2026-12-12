import { describe, it, expect, beforeEach } from "vitest";
import { useTabs, useMode, useUi, syncUiFromSettings } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";

describe("tabs reducer", () => {
  beforeEach(() => {
    useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  });

  it("open activates and dedupes by path", () => {
    const a = useTabs.getState().open({ id: "x1", path: "/a.md", name: "a.md" });
    const b = useTabs.getState().open({ id: "x2", path: "/a.md", name: "a.md" });
    expect(b).toBe(a);
    expect(useTabs.getState().tabs.length).toBe(1);
  });

  it("openUntitled increments counter and reuses ids uniquely", () => {
    const t1 = useTabs.getState().openUntitled();
    const t2 = useTabs.getState().openUntitled();
    const n1 = useTabs.getState().byId(t1)!.name;
    const n2 = useTabs.getState().byId(t2)!.name;
    expect(n1).toBe("untitled");
    expect(n2).toBe("untitled2");
  });

  it("close picks the neighbouring tab as active", () => {
    useTabs.getState().open({ id: "a", path: "/a.md", name: "a.md" });
    useTabs.getState().open({ id: "b", path: "/b.md", name: "b.md" });
    useTabs.getState().open({ id: "c", path: "/c.md", name: "c.md" });
    useTabs.getState().setActive("b");
    useTabs.getState().close("b");
    expect(useTabs.getState().activeId).toBe("c");
    useTabs.getState().close("c");
    expect(useTabs.getState().activeId).toBe("a");
    useTabs.getState().close("a");
    expect(useTabs.getState().activeId).toBeNull();
  });

  it("closeOthers keeps only one; closeAll empties", () => {
    useTabs.getState().open({ id: "a", path: "/a.md", name: "a.md" });
    useTabs.getState().open({ id: "b", path: "/b.md", name: "b.md" });
    useTabs.getState().closeOthers("a");
    expect(useTabs.getState().tabs.map((t) => t.id)).toEqual(["a"]);
    useTabs.getState().closeAll();
    expect(useTabs.getState().tabs).toHaveLength(0);
  });

  it("setPath clears dirty and updates name", () => {
    const id = useTabs.getState().openUntitled();
    useTabs.getState().setDirty(id, true);
    useTabs.getState().setPath(id, "/dir/report.md");
    const tab = useTabs.getState().byId(id)!;
    expect(tab.dirty).toBe(false);
    expect(tab.name).toBe("report.md");
    expect(tab.path).toBe("/dir/report.md");
  });

  it("reorder moves tabs", () => {
    useTabs.getState().open({ id: "1", path: "/1", name: "1" });
    useTabs.getState().open({ id: "2", path: "/2", name: "2" });
    useTabs.getState().open({ id: "3", path: "/3", name: "3" });
    useTabs.getState().reorder(2, 0);
    expect(useTabs.getState().tabs.map((t) => t.id)).toEqual(["3", "1", "2"]);
  });
});

describe("mode slice", () => {
  beforeEach(() => {
    setBridge(createWebBridge());
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
    useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  });

  it("setMode is per-doc and updates default", () => {
    useMode.getState().setActiveDoc("k1");
    useMode.getState().setMode("split");
    expect(useMode.getState().mode).toBe("split");
    expect(useSettings.getState().settings.defaultViewMode).toBe("split");
    useMode.getState().setActiveDoc("k2");
    expect(useMode.getState().mode).toBe("split"); // follows new default
    useMode.getState().setActiveDoc("k1");
    expect(useMode.getState().mode).toBe("split");
  });

  it("per-doc memory survives default change", () => {
    useMode.getState().setActiveDoc("k1");
    useMode.getState().setMode("live");
    useSettings.getState().patch({ defaultViewMode: "source" });
    expect(useMode.getState().modeFor("k1")).toBe("live");
  });

  it("refusing a mode switch on a plain-text doc does not leak into the global default", () => {
    // 「纯文本编辑」: a `.js` document is plain text by default (not in the md
    // extension list, so `supportsModes` is false). `setMode` must *stay in
    // source* AND leave `defaultViewMode` untouched — a keyboard chord would
    // otherwise flip every Markdown document's startup mode as a side effect of
    // the refusal.
    useTabs.setState({
      tabs: [{ id: "t1", path: "/f.js", name: "f.js", dirty: false, eol: "lf", bom: false }],
      activeId: "t1",
    });
    useSettings.getState().patch({ defaultViewMode: "split" });
    useMode.getState().setActiveDoc("t1");
    expect(useMode.getState().supportsModes(useTabs.getState().byId("t1"))).toBe(false);
    useMode.getState().setMode("live");
    expect(useMode.getState().mode).toBe("source");
    expect(useSettings.getState().settings.defaultViewMode).toBe("split");
    expect(useMode.getState().perDoc["t1"]).toBeUndefined();
  });
});

describe("ui slice", () => {
  it("sidebar width clamps to 160..480", () => {
    useUi.getState().setSidebarWidth(10);
    expect(useUi.getState().sidebarWidth).toBe(160);
    useUi.getState().setSidebarWidth(9999);
    expect(useUi.getState().sidebarWidth).toBe(480);
  });
  it("toast dedupes list length <= 6", () => {
    for (let i = 0; i < 10; i++) useUi.getState().toast({ kind: "info", msg: "m" + i });
    expect(useUi.getState().toasts.length).toBe(6);
    const first = useUi.getState().toasts[0]!;
    useUi.getState().dismissToast(first.id);
    expect(useUi.getState().toasts.length).toBe(5);
  });
  it("syncUiFromSettings mirrors settings", () => {
    useSettings.getState().patch({ showSidebar: false, showStatusbar: false });
    syncUiFromSettings();
    expect(useUi.getState().sidebarOpen).toBe(false);
    expect(useUi.getState().statusbarVisible).toBe(false);
  });
});
