import { describe, it, expect, beforeEach } from "vitest";
import { sanitizeSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useSettings } from "../src/app/settings";
import { setBridge, bridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";

describe("settings sanitize", () => {
  it("null/garbage input -> defaults", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings("nope")).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ v: 1, theme: "neon", fontSize: 999 })).toEqual(DEFAULT_SETTINGS);
  });
  it("valid values survive", () => {
    const s = sanitizeSettings({
      theme: "light",
      fontSize: 18,
      lineHeight: 1.8,
      wordWrap: false,
      showLineNumbers: false,
      defaultViewMode: "split",
      splitRatio: 0.65,
      liveHideMarkers: "hide",
      autoSave: "5s",
      language: "en",
      fileExtensions: ["md", "txt", "BAD!", 12],
    });
    expect(s.theme).toBe("light");
    expect(s.fontSize).toBe(18);
    expect(s.wordWrap).toBe(false);
    expect(s.defaultViewMode).toBe("split");
    expect(s.splitRatio).toBe(0.65);
    expect(s.liveHideMarkers).toBe("hide");
    expect(s.autoSave).toBe("5s");
    expect(s.language).toBe("en");
    expect(s.fileExtensions).toEqual(["md", "txt"]);
  });
  it("out-of-range numbers are rejected", () => {
    expect(sanitizeSettings({ fontSize: 4 }).fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    expect(sanitizeSettings({ splitRatio: 1.5 }).splitRatio).toBe(DEFAULT_SETTINGS.splitRatio);
  });

  it("previewFontScale is validated independently of the editor font (FR-mode-07)", () => {
    expect(DEFAULT_SETTINGS.previewFontScale).toBe(1);
    for (const bad of [0.5, 0.69, 1.61, 3, 0, -1, Number.NaN, "1.2", null]) {
      expect(sanitizeSettings({ previewFontScale: bad }).previewFontScale).toBe(1);
    }
    for (const good of [0.7, 1, 1.15, 1.6]) {
      expect(sanitizeSettings({ previewFontScale: good }).previewFontScale).toBe(good);
    }
    // scaling the preview never touches the editor metrics
    const s = sanitizeSettings({ previewFontScale: 1.4 });
    expect(s.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    expect(s.lineHeight).toBe(DEFAULT_SETTINGS.lineHeight);
  });
});

describe("settings store persistence via bridge", () => {
  beforeEach(() => {
    setBridge(createWebBridge());
    // reset() (not setState) also drops the pending-patch accumulator, so a
    // write from the previous test can never leak into this test's load()
    useSettings.getState().reset();
    useSettings.setState({ loaded: false });
  });

  it("load() reads bridge appData", async () => {
    await bridge().writeAppData("settings.json", JSON.stringify({ theme: "light", fontSize: 16 }));
    await useSettings.getState().load();
    const s = useSettings.getState().settings;
    expect(s.theme).toBe("light");
    expect(s.fontSize).toBe(16);
    expect(useSettings.getState().loaded).toBe(true);
  });

  it("corrupt settings file backed up to .bak and defaults restored", async () => {
    await bridge().writeAppData("settings.json", "{not json!!");
    await useSettings.getState().load();
    expect(useSettings.getState().settings).toEqual(DEFAULT_SETTINGS);
    const bak = await bridge().readAppData("settings.json.bak");
    expect(bak).toBe("{not json!!");
  });

  it("patch() persists", async () => {
    await useSettings.getState().load();
    useSettings.getState().patch({ fontSize: 20 });
    // flush debounced persistence
    await new Promise((r) => setTimeout(r, 500));
    const raw = await bridge().readAppData("settings.json");
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).fontSize).toBe(20);
  });

  it("a patch that lands while the read is in flight is not clobbered (boot race)", async () => {
    await bridge().writeAppData("settings.json", JSON.stringify({ theme: "light", fontSize: 16 }));
    const inflight = useSettings.getState().load();
    // the user hits Ctrl+Alt+2 (or a session restore) before the read resolves
    useSettings.getState().patch({ defaultViewMode: "split" });
    await inflight;
    const s = useSettings.getState().settings;
    expect(s.theme).toBe("light"); // the file owns keys nobody touched
    expect(s.fontSize).toBe(16);
    expect(s.defaultViewMode).toBe("split"); // the newer write survives
  });

  it("reset() during a pending read is not resurrected by that read", async () => {
    await bridge().writeAppData("settings.json", JSON.stringify({ fontSize: 16 }));
    const p = useSettings.getState().load();
    useSettings.getState().reset();
    await p;
    expect(useSettings.getState().settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
  });

  it("previewFontScale round-trips through appData (FR-mode-07)", async () => {
    await useSettings.getState().load();
    useSettings.getState().patch({ previewFontScale: 1.3 });
    await new Promise((r) => setTimeout(r, 500));
    const raw = await bridge().readAppData("settings.json");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as { previewFontScale: number };
    expect(parsed.previewFontScale).toBe(1.3);
    // and a restart reads it back unchanged
    useSettings.setState({ settings: DEFAULT_SETTINGS, loaded: false });
    await useSettings.getState().load();
    expect(useSettings.getState().settings.previewFontScale).toBe(1.3);
  });
});
