/**
 * M9 slice 3 — FR-pv-06 导出 HTML: the adapter.
 *
 * Driven through a real store + the in-memory web bridge, so the assertions are
 * about what actually lands on "disk" (the bridge's file map) rather than about
 * a mock's call log.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setBridge, type MBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings.js";
import { useTabs, useUi, nextTabId } from "../src/app/stores.js";
import { commands } from "../src/app/commands.js";
import { editorSessions } from "../src/editor/sessions.js";
import { countRelativeImages, exportActiveHtml, registerExportCommands, titleOf } from "../src/fs/exportHtml.js";

let b: MBridge;

beforeEach(() => {
  b = createWebBridge({ seed: { "/Root/a.md": "# Title\n\nhello **world**\n" } });
  setBridge(b);
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ toasts: [] });
  useTabs.setState({ tabs: [], activeId: null });
});

afterEach(() => {
  for (const t of useTabs.getState().tabs) editorSessions.detach(t.id);
  useTabs.setState({ tabs: [], activeId: null });
});

/** open a tab and mount a real session, so the export reads the live buffer */
function openDoc(path: string, text: string): string {
  const id = nextTabId();
  const actual = useTabs.getState().open({ id, path, name: path.split("/").pop()! });
  useTabs.getState().setActive(actual);
  editorSessions.ensure(actual, text, { mode: "source", wordWrap: true, fontSize: 14, lineHeight: 1.6, lineNumbers: true });
  return actual;
}

describe("FR-pv-06 adapter: title selection", () => {
  it("uses the first heading when there is one", () => {
    expect(titleOf("# Real Title\n\ntext\n", "/Root/a.md")).toBe("Real Title");
    // heading text is markdown-stripped, so the title is not `**Real** Title`
    expect(titleOf("## **Bold** idea\n", "/Root/a.md")).toBe("Bold idea");
  });

  it("falls back to the filename stem without a heading", () => {
    expect(titleOf("just text\n", "/Root/a.md")).toBe("a");
    expect(titleOf("", "C:\\ws\\my notes.md")).toBe("my notes");
  });
});

describe("FR-pv-06 adapter: exporting", () => {
  it("writes one self-contained html file beside the document", async () => {
    openDoc("/Root/a.md", "# Title\n\nhello **world**\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.path).toBe("/Root/a.html");

    // the file really exists on the bridge
    expect((await b.exists("/Root/a.html")).exists).toBe(true);
    const written = await b.readFile("/Root/a.html");
    expect(written.text).toContain("<!DOCTYPE html>");
    expect(written.text).toContain("<strong>world</strong>");
    expect(written.text).toContain("<style>");
    // and it is not the markdown source
    expect(written.text).not.toContain("**world**");
  });

  it("exports the *live* buffer, not the saved bytes", async () => {
    const id = openDoc("/Root/a.md", "saved text\n");
    // simulate an unsaved edit: the buffer is ahead of the disk. `replaceDoc`
    // is the session-level edit seam, so this needs no mounted EditorView.
    editorSessions.replaceDoc(id, "# Fresh\nsaved text\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    const written = await b.readFile("/Root/a.html");
    expect(written.text).toContain("Fresh");
    expect(written.text).toContain("saved text");
  });

  it("an untitled buffer is refused, and nothing is written", async () => {
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" });
    useTabs.getState().setActive(id);
    const r = await exportActiveHtml();
    expect(r).toEqual({ ok: false, reason: "untitled" });
  });

  it("no active tab at all is refused rather than throwing", async () => {
    expect(await exportActiveHtml()).toEqual({ ok: false, reason: "untitled" });
  });

  it("a write failure is reported, not swallowed", async () => {
    const id = openDoc("/Root/a.md", "x\n");
    // make the target unwritable by replacing the bridge's writer
    const broken: MBridge = {
      ...b,
      writeFile: async () => {
        throw new Error("disk full");
      },
    };
    setBridge(broken);
    const r = await exportActiveHtml();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("write-failed");
    expect(useTabs.getState().byId(id)).toBeTruthy(); // the tab survives
  });

  it("reports how many local images would not travel", async () => {
    openDoc("/Root/a.md", "![x](images/a.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // this bridge was seeded with no such file, so the image cannot be read and the
    // report says so instead of pretending it was embedded (F-18 kept that rule).
    expect(r.missedImages).toBe(1);
    expect(r.inlinedImages).toBe(0);
  });

  it("uses the light theme sheet when the app is in light mode", async () => {
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, theme: "light" } });
    openDoc("/Root/a.md", "x\n");
    await exportActiveHtml();
    const written = await b.readFile("/Root/a.html");
    expect(written.text).toContain("color-scheme:light");
    expect(written.text).not.toContain("color-scheme:dark");
  });
});

describe("FR-pv-06 adapter: the command", () => {
  it("is enabled only with a saved document, so the menu cannot be dead", async () => {
    registerExportCommands();
    const cmd = commands.get("view.exportHtml");
    expect(cmd, "the command must exist").toBeTruthy();
    expect(cmd!.titleKey).toBe("cmd.exportHtml");

    // untitled ⇒ disabled (FR-nav-06: no affordance that can only fail)
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" });
    useTabs.getState().setActive(id);
    expect(cmd!.enabled?.() ?? true).toBe(false);

    // saved ⇒ enabled
    openDoc("/Root/b.md", "x\n");
    expect(cmd!.enabled?.() ?? false).toBe(true);
  });

  it("running it writes the file and toasts the path", async () => {
    registerExportCommands();
    openDoc("/Root/a.md", "# Hi\n");
    commands.get("view.exportHtml")!.run();
    // the run handler is async; let the microtasks settle
    await new Promise((r) => setTimeout(r, 40));
    expect((await b.exists("/Root/a.html")).exists).toBe(true);
    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBeGreaterThanOrEqual(1);
    expect(toasts[0]!.msg).toContain("a.html");
  });

  it("running it on an untitled buffer explains instead of writing", async () => {
    registerExportCommands();
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" });
    useTabs.getState().setActive(id);
    commands.get("view.exportHtml")!.run();
    await new Promise((r) => setTimeout(r, 30));
    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.msg).toContain("保存");
  });
});

describe("FR-pv-06 adapter: relative image counting", () => {
  it("counts only the refs that would break elsewhere", () => {
    expect(countRelativeImages('<img src="images/a.png">')).toBe(1);
    expect(countRelativeImages('<img src="https://x/a.png">')).toBe(0);
    expect(countRelativeImages('<img src="data:image/png;base64,AA">')).toBe(0);
    expect(countRelativeImages('<img src="images/a.png"><img src="images/b.png">')).toBe(2);
    // entity-escaped paths count too
    expect(countRelativeImages('<img src="a&amp;b.png">')).toBe(1);
    // and a non-image tag is not an image
    expect(countRelativeImages('<a href="images/a.png">x</a>')).toBe(0);
  });
});
