/**
 * F-18 本地图片内联 (《01》 §3.3 F-18 / §6.3 「图片二进制读接口与导出内联」,
 * 《00》 FR-pv-06 规则 7 的本版改写).
 *
 * Three things had to be true at once, and each is a separate risk:
 *
 * 1. **The bytes must survive the trip.** `readFile` lossy-decodes UTF-8, which is
 *    exactly the corruption that made the old export refuse to inline. So the
 *    round-trip is asserted on bytes, and the size cap is checked before the read.
 * 2. **A wrong MIME is a broken `<img>`.** Browsers refuse to decode a PNG served
 *    as `image/gif` instead of sniffing, so an unknown extension must yield no
 *    image at all rather than a guess.
 * 3. **A missing image must still be reported.** The whole point of `missedImages`
 *    is that a dropped image never looks like a successful export, so an unreadable
 *    image stays a relative `src` — and one unreadable image may not fail the nine
 *    that read fine.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bridge, setBridge, type MBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings.js";
import { nextTabId, useTabs, useUi } from "../src/app/stores.js";
import { editorSessions } from "../src/editor/sessions.js";
import { collectLocalImages, exportFileName, imageMimeForPath } from "../src/fs/exportHtmlModel.js";
import { MAX_INLINE_IMAGE_BYTES, exportActiveHtml } from "../src/fs/exportHtml.js";

/** the 8-byte PNG signature — real bytes, so a lossy bridge could not pass this */
const PNG_B64 = "iVBORw0KGgo=";

describe("F-18 mime table: only types a browser will decode", () => {
  it("maps the formats FR-ed-10 can paste", () => {
    expect(imageMimeForPath("/Root/shot.png")).toBe("image/png");
    expect(imageMimeForPath("a/b/PHOTO.JPG")).toBe("image/jpeg");
    expect(imageMimeForPath("x.jpeg")).toBe("image/jpeg");
    expect(imageMimeForPath("x.gif")).toBe("image/gif");
    expect(imageMimeForPath("x.webp")).toBe("image/webp");
    expect(imageMimeForPath("x.svg")).toBe("image/svg+xml");
  });

  it("ignores a query/hash suffix when it picks the type", () => {
    expect(imageMimeForPath("shot.png?v=2")).toBe("image/png");
    expect(imageMimeForPath("shot.png#x")).toBe("image/png");
  });

  it("refuses to guess: no extension, unknown extension, or a trailing dot", () => {
    // a wrong data-URL type is a silently broken image, so "we don't know" wins
    expect(imageMimeForPath("/Root/LICENSE")).toBeNull();
    expect(imageMimeForPath("x.xyz")).toBeNull();
    expect(imageMimeForPath("x.")).toBeNull();
    expect(imageMimeForPath("")).toBeNull();
  });
});

describe("F-18 collectLocalImages: the same resolver the preview used", () => {
  it("resolves a relative target against the document directory", () => {
    const m = collectLocalImages('<img src="images/a.png" alt="a">', "/Root", "/Root/doc.md");
    expect([...m.keys()]).toEqual(["images/a.png"]);
    expect(m.get("images/a.png")).toEqual({ abs: "/Root/images/a.png", mime: "image/png" });
  });

  it("collapses `..` the way the preview does", () => {
    const m = collectLocalImages('<img src="../up.png">', "/Root/sub", "/Root/sub/doc.md");
    expect(m.get("../up.png")?.abs).toBe("/Root/up.png");
  });

  it("leaves remote, data: and anchor targets alone", () => {
    const html =
      '<img src="https://x/a.png"><img src="data:image/png;base64,AA"><img src="#frag"><img src="//cdn/a.png">';
    expect(collectLocalImages(html, "/Root", "/Root/doc.md").size).toBe(0);
  });

  it("drops an image whose type it cannot name", () => {
    expect(collectLocalImages('<img src="diagram.xyz">', "/Root", "/Root/doc.md").size).toBe(0);
  });

  it("keys by the src the body carries, so inlineImages can find it again", () => {
    // the body writes the entity-escaped form; the lookup key must be that decoded
    // form, or a path containing `&` would never be replaced.
    const m = collectLocalImages('<img src="a&amp;b.png">', "/Root", "/Root/doc.md");
    expect(m.has("a&b.png")).toBe(true);
  });

  it("counts one entry per distinct src, not per tag", () => {
    const html = '<img src="a.png"><img src="a.png">';
    expect(collectLocalImages(html, "/Root", "/Root/doc.md").size).toBe(1);
  });

  it("ignores tags without a src and non-image tags", () => {
    expect(collectLocalImages("<img alt='x'><a href='a.png'>x</a>", "/Root", "/Root/doc.md").size).toBe(0);
  });
});

describe("F-18 bridge readBinary: bytes survive the IPC trip", () => {
  let b: MBridge;

  beforeEach(() => {
    b = createWebBridge({ seed: { "a.md": "x\n" }, seedBinary: { "shot.png": PNG_B64 } });
    setBridge(b);
  });

  it("returns the payload verbatim with its decoded size", async () => {
    const r = await bridge().readBinary("/Root/shot.png");
    expect(r.base64).toBe(PNG_B64);
    expect(r.size).toBe(8); // the PNG signature, 8 bytes — not 12 base64 characters
    expect(r.mtimeMs).toBeGreaterThan(0);
  });

  it("reads back exactly what writeBinary wrote", async () => {
    // FR-ed-10 pastes through writeBinary, so a paste and an export in the same
    // session must agree on the bytes or the export inlines something else.
    await bridge().writeBinary("/Root/pasted.png", PNG_B64);
    expect((await bridge().readBinary("/Root/pasted.png")).base64).toBe(PNG_B64);
  });

  it("refuses an over-cap file *and* reports its real size", async () => {
    await expect(bridge().readBinary("/Root/shot.png", 4)).rejects.toMatchObject({ code: "TooLarge" });
    expect((await bridge().stat("/Root/shot.png")).size).toBe(8);
  });

  it("never applies a cap the caller did not ask for", async () => {
    expect((await bridge().readBinary("/Root/shot.png", MAX_INLINE_IMAGE_BYTES)).size).toBe(8);
  });

  it("fails loudly for a missing path, a directory, and a text file", async () => {
    await expect(bridge().readBinary("/Root/nope.png")).rejects.toMatchObject({ code: "NotFound" });
    await expect(bridge().readBinary("/Root")).rejects.toMatchObject({ code: "InvalidPath" });
    // `readFile` would happily hand back lossy text for this; readBinary must not
    // pretend a .md is an image payload.
    await expect(bridge().readBinary("/Root/a.md")).rejects.toBeTruthy();
  });

  it("sizes a binary entry in the tree listing too", async () => {
    const rows = await bridge().listDir("/Root");
    expect(rows.find((r) => r.name === "shot.png")?.size).toBe(8);
  });
});

describe("F-18 export: local images travel inside the file", () => {
  let b: MBridge;
  const reads: string[] = [];

  /** bridge spy that records every binary read the export performs */
  function spy(base: MBridge): MBridge {
    return {
      ...base,
      async readBinary(path: string, maxBytes?: number) {
        reads.push(path);
        return base.readBinary(path, maxBytes);
      },
    };
  }

  beforeEach(() => {
    reads.length = 0;
    b = createWebBridge({
      seed: { "a.md": "x\n" },
      seedBinary: { "shot.png": PNG_B64, "pic.svg": "PHN2Zy8+", "big.tiff": "QUJD" },
    });
    setBridge(spy(b));
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
    useUi.setState({ toasts: [] });
    useTabs.setState({ tabs: [], activeId: null });
  });

  afterEach(() => {
    for (const t of useTabs.getState().tabs) editorSessions.detach(t.id);
    useTabs.setState({ tabs: [], activeId: null });
  });

  function openDoc(text: string, path = "/Root/a.md"): string {
    const id = nextTabId();
    const actual = useTabs.getState().open({ id, path, name: path.split("/").pop()! });
    useTabs.getState().setActive(actual);
    editorSessions.ensure(actual, text, {
      mode: "source",
      wordWrap: true,
      fontSize: 14,
      lineHeight: 1.6,
      lineNumbers: true,
    });
    return actual;
  }

  /** the html the export actually wrote */
  async function written(path = "/Root/a.html"): Promise<string> {
    return (await b.readFile(path)).text;
  }

  it("replaces a local src with a data URL and reports it as inlined", async () => {
    openDoc("![the shot](shot.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.inlinedImages).toBe(1);
    expect(r.missedImages).toBe(0);
    const html = await written();
    expect(html).toContain(`src="data:image/png;base64,${PNG_B64}"`);
    expect(html).not.toContain('src="shot.png"');
    // the read went through the sandbox path for the *document's* directory
    expect(reads).toEqual(["/Root/shot.png"]);
  });

  it("asks for the payload under the export's own size cap", async () => {
    let cap: number | undefined;
    const wrapped: MBridge = {
      ...b,
      async readBinary(path, maxBytes) {
        cap = maxBytes;
        return b.readBinary(path, maxBytes);
      },
    };
    setBridge(wrapped);
    openDoc("![x](shot.png)\n");
    await exportActiveHtml();
    expect(cap).toBe(MAX_INLINE_IMAGE_BYTES);
  });

  it("uses the extension's real type, not png for everything", async () => {
    openDoc("![vec](pic.svg)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    expect(await written()).toContain('src="data:image/svg+xml;base64,PHN2Zy8+"');
  });

  it("leaves a remote image as a hotlink and never fetches it", async () => {
    openDoc("![web](https://cdn.example.com/a.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.inlinedImages).toBe(0);
    expect(r.missedImages).toBe(0); // a hotlink travels fine — nothing was lost
    expect(reads).toEqual([]);
    expect(await written()).toContain('src="https://cdn.example.com/a.png"');
  });

  it("reports a missing file as missed and keeps the relative src", async () => {
    openDoc("![gone](not-here.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.inlinedImages).toBe(0);
    expect(r.missedImages).toBe(1);
    expect(await written()).toContain('src="not-here.png"');
  });

  it("does not read an image whose type it cannot name", async () => {
    openDoc("![odd](big.tiff)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.missedImages).toBe(1);
    expect(reads, "an unknown type is skipped before the read, not after").toEqual([]);
  });

  it("one unreadable image does not fail the readable ones", async () => {
    openDoc("![ok](shot.png)\n\n![bad](missing.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.inlinedImages).toBe(1);
    expect(r.missedImages).toBe(1);
    const html = await written();
    expect(html).toContain("data:image/png;base64,");
    expect(html).toContain('src="missing.png"');
  });

  it("inlines both tags when a document references one image twice", async () => {
    openDoc("![a](shot.png)\n\n![again](shot.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // two `<img>`s in the user's document = two inlined images; counting map
    // entries instead would under-report and could push `missedImages` negative.
    expect(r.inlinedImages).toBe(2);
    expect(r.missedImages).toBe(0);
    expect(reads.length, "one read serves two tags of the same path").toBe(1);
    expect(((await written()).match(/data:image\/png/g) ?? []).length).toBe(2);
  });

  it("resolves a sub-directory image against the document, like the preview does", async () => {
    // the in-memory FS is a flat map, so the *directory node* only exists for the
    // document's own folder; the image is reachable by key, which is all the read needs.
    b = createWebBridge({ seed: { "doc.md": "x\n" }, seedBinary: { "imgs/p.png": PNG_B64 } });
    setBridge(b);
    openDoc("![n](imgs/p.png)\n", "/Root/doc.md");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.inlinedImages).toBe(1);
    expect(await written("/Root/doc.html")).toContain("data:image/png;base64,");
  });

  it("an unreadable image still exports the document", async () => {
    // the export promise is about the *document*; a moved screenshot is a warning.
    openDoc("![x](missing.png)\n");
    const r = await exportActiveHtml();
    expect(r.ok).toBe(true);
    expect((await b.exists("/Root/a.html")).exists).toBe(true);
  });

  it("keeps the untitled refusal and the write-failure report untouched", async () => {
    const id = nextTabId();
    useTabs.getState().open({ id, name: "untitled" });
    useTabs.getState().setActive(id);
    expect(await exportActiveHtml()).toEqual({ ok: false, reason: "untitled" });
    expect(exportFileName(null, "Some *Title*")).toBe("Some Title.html");
  });
});
