/**
 * 《03》 R-07 — 插入图片: the picker flow, against the web bridge.
 *
 * The five promises the finding makes, each proven end-to-end (pick → copy →
 * link → toast) rather than at a mock boundary:
 *  1. the copy lands in the *configured* directory under the FR-ed-10 timestamp
 *     name — the same naming rule the clipboard paste uses;
 *  2. a collision walks `-2` (overwriting an earlier image is data loss);
 *  3. the link is relative to the *document*, so a nested doc gets `images/…`,
 *     not a root-anchored path the preview could not resolve;
 *  4. an untitled buffer refuses with the 「先保存」 toast and writes NOTHING —
 *     no file, no half-written link;
 *  5. the markdown the flow inserts is byte-identical to what the paste path
 *     produces for the same bytes at the same instant — one naming rule, two
 *     entry points, so the two doors can never drift.
 *
 * A cancel is deliberately the sixth case: it must produce exactly zero toasts
 * (the silent-cancel decision, documented on `insertImageFlow`).
 *
 * Clock note: `insertImageFlow` reaches the naming rule through
 * `pasteImageToDisk`, whose injectable `now` is not exposed at the command
 * surface. Pinning `Date` (fake timers with `toFake: ["Date"]` — nothing else,
 * so CodeMirror's own timers stay real) is therefore the only seam that tests
 * the production path without forking it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bridge, setBridge, type MBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings.js";
import { nextTabId, useTabs, useUi } from "../src/app/stores.js";
import { editorSessions } from "../src/editor/sessions.js";
import { registerEditCommands } from "../src/editor/editCommands.js";
import { commands } from "../src/app/commands.js";
import { IMAGE_EXTENSIONS } from "../src/editor/imagePasteModel.js";
import { insertImageFlow, pasteImageToDisk } from "../src/editor/imagePaste.js";
// 裁决 41 is checkable at its source: the keymap is the ONLY accelerator
// registry, so "this command bound no key" == "this command's id appears
// nowhere in the keymap modules". (Same `?raw` idiom m11/m12 use.)
import keymapSrc from "../src/app/keymap.ts?raw";
import keymapModelSrc from "../src/app/keymapModel.ts?raw";

/** a tiny "PNG" (the flow never parses the bytes — the bridge carries them opaquely) */
const PNG_B64 = "iVBORw==";

/** the pinned instant every naming assertion is derived from */
const NOW = new Date(2026, 9, 26, 19, 30, 5); // local → stem 2026-10-26-19-30-05
const STEM = "2026-10-26-19-30-05";
const DOC = "hello";

/**
 * A web bridge whose picker returns `pick`. The fixture default path is only
 * readable when the caller seeds the bytes (see the comment in web.ts), and the
 * cancel test passes null — together the exact two shapes a native dialog has.
 */
function bridgeWithPick(pick: string | null, seed: Record<string, string> = {}): MBridge {
  const b = createWebBridge({ seedBinary: seed });
  return { ...b, openImageFile: async () => pick };
}

function seedTab(path: string): string {
  const id = nextTabId();
  const actual = useTabs.getState().open({ id, path, name: path.split("/").pop()! });
  useTabs.getState().setActive(actual);
  return actual;
}

/** mount a real editor session for `id`, caret at the end of `DOC` */
function mountEditor(id: string): void {
  editorSessions.ensure(id, DOC, { mode: "source", wordWrap: true, fontSize: 14, lineHeight: 1.6, lineNumbers: true });
  const host = document.createElement("div");
  document.body.appendChild(host);
  editorSessions.attach(id, host, { onDocChanged: () => undefined, onCursor: () => undefined });
  editorSessions.setSelection(id, DOC.length, DOC.length);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW.getTime(), toFake: ["Date"] });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ toasts: [] });
  useTabs.setState({ tabs: [], activeId: null });
});

afterEach(() => {
  editorSessions.disposeAll();
  for (const host of Array.from(document.body.children)) host.remove();
  vi.useRealTimers();
});

describe("R-07 insertImageFlow: pick → copy → link", () => {
  it("copies into the configured dir under the timestamp name and inserts the link at the caret", async () => {
    setBridge(bridgeWithPick("/Root/picked.png", { "picked.png": PNG_B64 }));
    const id = seedTab("/Root/docs/a.md");
    mountEditor(id);
    await insertImageFlow(id);

    // the copy sits in the *configured* dir (DEFAULT imagePasteDir = "images"),
    // beside the document's folder, under the FR-ed-10 timestamp name, with the
    // exact bytes back out of the binary slot
    expect((await bridge().readBinary(`/Root/docs/images/${STEM}.png`)).base64).toBe(PNG_B64);
    expect(editorSessions.getText(id)).toBe(`${DOC}![${STEM}](images/${STEM}.png)`);
    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.kind).toBe("success");
  });

  it("a name collision walks -2 instead of overwriting the earlier image", async () => {
    const flow = bridgeWithPick("/Root/picked.png", { "picked.png": PNG_B64 });
    // pre-existing paste from "one second ago": the un-suffixed name is taken
    // (and holds different bytes, so proving -2 won is provable, not assumed)
    await flow.createDir("/Root/docs");
    await flow.createDir("/Root/docs/images");
    await flow.writeBinary(`/Root/docs/images/${STEM}.png`, "b2xk");
    setBridge(flow);
    const id = seedTab("/Root/docs/a.md");
    mountEditor(id);

    await insertImageFlow(id);
    expect((await flow.readBinary(`/Root/docs/images/${STEM}-2.png`)).base64).toBe(PNG_B64);
    expect((await flow.readBinary(`/Root/docs/images/${STEM}.png`)).base64).toBe("b2xk");
    expect(editorSessions.getText(id)).toContain(`![${STEM}-2](images/${STEM}-2.png)`);
  });

  it("the link is relative to the document, so a nested doc gets images/ and never /Root/", async () => {
    setBridge(bridgeWithPick("/Root/picked.png", { "picked.png": PNG_B64 }));
    const id = seedTab("/Root/docs/deep/nested/b.md");
    mountEditor(id);
    await insertImageFlow(id);
    const text = editorSessions.getText(id);
    expect(text).toContain(`](images/${STEM}.png)`);
    expect(text).not.toContain("/Root/");
    // and the bytes really went beside the nested doc, not beside the workspace root
    expect((await bridge().readBinary(`/Root/docs/deep/nested/images/${STEM}.png`)).base64).toBe(PNG_B64);
  });
});

describe("R-07 insertImageFlow: refusals", () => {
  it("an untitled buffer refuses with 先保存 and writes nothing at all", async () => {
    const flow = bridgeWithPick("/Root/picked.png", { "picked.png": PNG_B64 });
    setBridge(flow);
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" }); // no path: untitled
    useTabs.getState().setActive(id);
    mountEditor(id);
    await insertImageFlow(id);

    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.kind).toBe("warn");
    expect(editorSessions.getText(id)).toBe(DOC); // no half-written link
    // and nothing landed: the very dir the refusal protects was never created
    await expect(flow.readBinary(`/Root/docs/images/${STEM}.png`)).rejects.toMatchObject({ code: "NotFound" });
    await expect(flow.exists("/Root/docs/images")).resolves.toMatchObject({ exists: false });
  });

  it("a cancelled pick is silent: zero toasts, zero writes, untouched doc", async () => {
    const flow = bridgeWithPick(null, { "picked.png": PNG_B64 });
    setBridge(flow);
    const id = seedTab("/Root/docs/a.md");
    mountEditor(id);
    await insertImageFlow(id);
    expect(useUi.getState().toasts.length).toBe(0); // the silent-cancel decision
    expect(editorSessions.getText(id)).toBe(DOC);
    await expect(flow.exists("/Root/docs/images")).resolves.toMatchObject({ exists: false });
  });
});

describe("R-07 insertImageFlow: the naming rule is shared, not forked", () => {
  it("the inserted markdown equals what a paste of the same bytes at the same instant produces", async () => {
    // one naming rule, two entry points: the picker half runs through the
    // pinned wall clock; the paste half takes the SAME instant through its
    // injectable `now`. Equal outputs is the drift guard.
    setBridge(bridgeWithPick("/Root/picked.png", { "picked.png": PNG_B64 }));
    const id = seedTab("/Root/docs/a.md");
    mountEditor(id);
    await insertImageFlow(id);

    const bytes = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));
    const pasted = await pasteImageToDisk(
      { mime: "image/png", bytes },
      "/Root/docs/c.md",
      "images",
      async () => false,
      async () => ({ mtimeMs: 1 }),
      NOW,
    );
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    expect(editorSessions.getText(id).slice(DOC.length)).toBe(pasted.markdown);
  });
});

describe("R-07 command wiring", () => {
  it("edit.insertImage is registered and gated on an active editor", () => {
    registerEditCommands();
    const cmd = commands.get("edit.insertImage");
    expect(cmd).toBeTruthy();
    expect(cmd!.titleKey).toBe("edit.insertImage");
    expect(commands.isEnabled("edit.insertImage")).toBe(false); // no tab → disabled
    const id = seedTab("/Root/docs/cmd.md");
    mountEditor(id);
    expect(commands.isEnabled("edit.insertImage")).toBe(true);
  });

  it("no accelerator: the command id appears nowhere in the keymap registry (裁决 41)", () => {
    expect(keymapSrc).not.toContain("edit.insertImage");
    expect(keymapModelSrc).not.toContain("edit.insertImage");
  });
});

describe("R-07 the accepted-image set", () => {
  it("the picker offers exactly the seven kinds the pipeline accepts — no avif", () => {
    // the R-07 decision: IMAGE_EXTENSIONS is the extension-side mirror of
    // IMAGE_MIME_EXT — avif is OUT (planImagePaste would refuse it after the
    // pick), bmp is IN (the pipeline accepts it and the unsupported-message
    // names it); the set is exactly these seven spellings.
    expect([...IMAGE_EXTENSIONS].sort()).toEqual(["bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"]);
    expect(IMAGE_EXTENSIONS).not.toContain("avif");
  });
});
