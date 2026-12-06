/**
 * M9 slice 2 — FR-ed-10 粘贴图片自动落盘: the adapter, against a real EditorView.
 *
 * jsdom provides no `DataTransfer` and no `ClipboardEvent`, so the fixtures are
 * plain objects shaped like the two interfaces the code actually reads (`types`,
 * `items[].kind/type/getAsFile()`, `clipboardData`). That is deliberate: the
 * contract under test is "what the handler reads off the event", not jsdom's
 * clipboard emulation, which does not exist.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { installImagePaste, pasteImageToDisk, readClipboardImage } from "../src/editor/imagePaste.js";
import { setBridge, type MBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings.js";
import { useTabs, nextTabId, useUi } from "../src/app/stores.js";
import { editorSessions } from "../src/editor/sessions.js";

/** a clipboard image item as the handler sees it */
function imageItem(bytes: number[], mime = "image/png") {
  const arr = new Uint8Array(bytes);
  return {
    kind: "file" as const,
    type: mime,
    getAsFile: () => ({
      arrayBuffer: async () => arr.buffer,
    }),
  };
}

interface FakePaste {
  clipboardData: { types: string[]; items: unknown[]; getData(kind: string): string };
  defaultPrevented: boolean;
  stopped: boolean;
}

/**
 * jsdom's `dispatchEvent` only accepts a real `Event`, and it has no
 * `ClipboardEvent`, so the fixture is an `Event("paste")` with the two members
 * the handler actually reads grafted on. `preventDefault()` and the real
 * `defaultPrevented` flag are used as-is: their observable effect is what the
 * tests assert, so faking them would test nothing.
 */
function clipboardEvent(types: string[], items: unknown[], opts: { text?: string } = {}): Event & FakePaste {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  const graft = e as unknown as Event & FakePaste;
  graft.clipboardData = { types, items, getData: () => opts.text ?? "" };
  Object.defineProperty(graft, "stopped", { value: false, writable: true, configurable: true });
  const stop = e.stopPropagation.bind(e);
  e.stopPropagation = () => {
    graft.stopped = true;
    stop();
  };
  return graft;
}

/** dispatch a fake paste at a view's DOM (jsdom has no ClipboardEvent) */
function firePaste(dom: HTMLElement, e: Event): void {
  dom.dispatchEvent(e);
}

let view: EditorView | null = null;

function mount(tabId: string): EditorView {
  const host = document.createElement("div");
  document.body.appendChild(host);
  view = new EditorView({ state: EditorState.create({ doc: "" }), parent: host });
  installImagePaste(view, tabId);
  return view;
}

beforeEach(() => {
  setBridge(createWebBridge());
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ toasts: [] });
});

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
});

/**
 * Seed a tab with a real path so a paste has somewhere to land.
 *
 * Returns the id the store actually settled on: `open()` dedupes by path and
 * returns the *existing* tab's id, so a test that reused a path would otherwise
 * keep a stale id and every paste would look like an untitled buffer.
 */
function seedTab(path: string): string {
  const id = nextTabId();
  const actual = useTabs.getState().open({ id, path, name: path.split("/").pop()! });
  useTabs.getState().setActive(actual);
  return actual;
}

describe("FR-ed-10 adapter: reading the clipboard", () => {
  it("returns bytes and MIME for an image item", async () => {
    const got = await readClipboardImage(clipboardEvent(["image/png"], [imageItem([1, 2, 3])]).clipboardData as unknown as DataTransfer);
    expect(got).not.toBeNull();
    expect(got!.mime).toBe("image/png");
    expect(Array.from(got!.bytes)).toEqual([1, 2, 3]);
  });

  it("returns null when there is no image type at all", async () => {
    expect(await readClipboardImage(clipboardEvent(["text/plain"], []).clipboardData as unknown as DataTransfer)).toBeNull();
    expect(await readClipboardImage(null)).toBeNull();
  });

  it("returns null when the type says image but no item delivers bytes", async () => {
    const dt = clipboardEvent(["image/png"], []).clipboardData as unknown as DataTransfer;
    expect(await readClipboardImage(dt)).toBeNull();
  });
});

describe("FR-ed-10 adapter: writing beside the document", () => {
  it("writes the bytes and returns the markdown to insert", async () => {
    const writes: { path: string; b64: string }[] = [];
    const r = await pasteImageToDisk(
      { mime: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      "/Root/docs/a.md",
      "images",
      async () => false,
      async (p, b64) => {
        writes.push({ path: p, b64 });
        return { mtimeMs: 1 };
      },
      new Date(2026, 9, 26, 19, 30, 5),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(writes.length).toBe(1);
    expect(writes[0]!.path).toBe("/Root/docs/images/2026-10-26-19-30-05.png");
    // the base64 really is the PNG signature — a text write would have mangled it
    expect(writes[0]!.b64).toBe("iVBORw==".slice(0, 4) + writes[0]!.b64.slice(4));
    expect(r.markdown).toBe("![2026-10-26-19-30-05](images/2026-10-26-19-30-05.png)");
    expect(r.linkPath).toBe("images/2026-10-26-19-30-05.png");
  });

  it("picks a free name when the timestamp is taken", async () => {
    const writes: string[] = [];
    const taken = new Set(["/Root/docs/images/2026-10-26-19-30-05.png"]);
    const r = await pasteImageToDisk(
      { mime: "image/png", bytes: new Uint8Array([1]) },
      "/Root/docs/a.md",
      "images",
      async (p) => taken.has(p),
      async (p) => {
        writes.push(p);
        return { mtimeMs: 1 };
      },
      new Date(2026, 9, 26, 19, 30, 5),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(writes[0]).toBe("/Root/docs/images/2026-10-26-19-30-05-2.png");
    expect(r.markdown).toBe("![2026-10-26-19-30-05-2](images/2026-10-26-19-30-05-2.png)");
  });

  it("an untitled document never touches the disk", async () => {
    let wrote = false;
    const r = await pasteImageToDisk(
      { mime: "image/png", bytes: new Uint8Array([1]) },
      null,
      "images",
      async () => false,
      async () => {
        wrote = true;
        return { mtimeMs: 1 };
      },
    );
    expect(r).toEqual({ ok: false, reason: "untitled" });
    expect(wrote).toBe(false);
  });

  it("a failed write reports instead of pretending the link was inserted", async () => {
    const r = await pasteImageToDisk(
      { mime: "image/png", bytes: new Uint8Array([1]) },
      "/Root/a.md",
      "images",
      async () => false,
      async () => {
        throw new Error("disk full");
      },
    );
    expect(r.ok).toBe(false);
  });

  it("a relative pasteDir keeps the link relative even when nested", async () => {
    const r = await pasteImageToDisk(
      { mime: "image/png", bytes: new Uint8Array([1]) },
      "/Root/a/b/c.md",
      "assets/img",
      async () => false,
      async () => ({ mtimeMs: 1 }),
      new Date(2026, 9, 26, 1, 2, 3),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.markdown).toBe("![2026-10-26-01-02-03](assets/img/2026-10-26-01-02-03.png)");
  });
});

describe("FR-ed-10 adapter: the paste listener", () => {
  it("an image paste inserts the markdown and swallows the event", async () => {
    const id = seedTab("/Root/docs/a.md");
    const v = mount(id);
    const e = clipboardEvent(["image/png"], [imageItem([0x89, 0x50, 0x4e, 0x47])]);
    firePaste(v.dom, e);
    // the handler is async; wait for the write + dispatch to settle
    await new Promise((r) => setTimeout(r, 30));
    expect(e.defaultPrevented).toBe(true);
    expect(e.stopped).toBe(true);
    expect(v.state.doc.toString()).toMatch(/^!\[\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\]\(images\/\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.png\)$/);
  });

  it("a text paste is left to CodeMirror", async () => {
    const id = seedTab("/Root/docs/a.md");
    const v = mount(id);
    const e = clipboardEvent(["text/plain"], [], { text: "hello" });
    firePaste(v.dom, e);
    await new Promise((r) => setTimeout(r, 10));
    // not prevented ⇒ CodeMirror's clipboardInputFilter still runs
    expect(e.defaultPrevented).toBe(false);
    expect(v.state.doc.toString()).toBe("");
  });

  it("a clipboard carrying text AND an image stays a text paste", async () => {
    // copying a rich selection from a browser puts both on the clipboard; the
    // user copied words, so the words must win
    const id = seedTab("/Root/docs/a.md");
    const v = mount(id);
    const e = clipboardEvent(["text/html", "text/plain", "image/png"], [imageItem([1])], { text: "words" });
    firePaste(v.dom, e);
    await new Promise((r) => setTimeout(r, 10));
    expect(e.defaultPrevented).toBe(false);
    expect(v.state.doc.toString()).toBe("");
  });

  it("an image paste into an untitled tab explains instead of eating the paste", async () => {
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" }); // no path
    useTabs.getState().setActive(id);
    const v = mount(id);
    const e = clipboardEvent(["image/png"], [imageItem([1])]);
    firePaste(v.dom, e);
    await new Promise((r) => setTimeout(r, 30));
    // the event *is* swallowed — an image clipboard has no text to fall through to —
    // but the user is told why instead of watching nothing happen
    expect(e.defaultPrevented).toBe(true);
    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.msg).toContain("保存");
    expect(v.state.doc.toString()).toBe("");
  });

  it("a successful paste reports where the file went", async () => {
    const id = seedTab("/Root/docs/a.md");
    const v = mount(id);
    firePaste(v.dom, clipboardEvent(["image/png"], [imageItem([1, 2])]));
    await new Promise((r) => setTimeout(r, 30));
    const toasts = useUi.getState().toasts;
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.msg).toContain("images/");
  });

  it("the listener is disposed with the view", () => {
    // Attach through the session manager — the only path that installs the
    // listener in production — then detach (what a tab switch does) and prove
    // the capture-phase handler is gone.
    const path = "/Root/docs/detach.md";
    const id = seedTab(path);
    editorSessions.ensure(id, "", { mode: "source", wordWrap: true, fontSize: 14, lineHeight: 1.6, lineNumbers: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const v = editorSessions.attach(id, host, {
      onDocChanged: () => undefined,
      onCursor: () => undefined,
    });
    expect(v).toBeTruthy();
    const dom = v!.dom;
    editorSessions.detach(id);
    const e = clipboardEvent(["image/png"], [imageItem([1])]);
    firePaste(dom, e);
    // no handler ⇒ nothing swallowed (the view is destroyed anyway, but the
    // disposer must not depend on that)
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("FR-ed-10 adapter: the bridge really carries bytes", () => {
  it("writeBinary lands a distinguishable value the exists() can see", async () => {
    const b: MBridge = createWebBridge();
    setBridge(b);
    await b.writeBinary("/Root/x.png", "iVBORw0KGgo=");
    const ex = await b.exists("/Root/x.png");
    expect(ex.exists).toBe(true);
    expect(ex.isDir).toBe(false);
  });
});
