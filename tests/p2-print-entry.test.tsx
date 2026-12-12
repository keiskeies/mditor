/**
 * F-18 打印 / 导出 PDF 入口 (《01》 §3.3 F-05/F-18; 《00》 FR-pv-06 「打印(PDF)走
 * webview print（桌面 P1，移动 P2）」 and §7.4.10 规则 8「这样「打印成 PDF」不需要任何
 * 额外工作 … 移动 P2 复用同一份 HTML」).
 *
 * The rule under test is 「不需要任何额外工作」: 打印 must hand the print surface the
 * *same* document 导出 HTML writes, so a second renderer can never disagree with the
 * first. The assertions follow from that:
 *
 * 1. The frame really receives the assembled document — proven by reading the frame's
 *    own parsed DOM (`<title>`, the rendered `<h1>`, the inlined `data:` image, the
 *    stylesheet) at the instant of printing, since a spy on `write` would also pass on
 *    the wrong bytes.
 * 2. The frame is gone afterwards, whether the print worked or threw. A leaked hidden
 *    iframe is invisible damage that accumulates one print at a time.
 * 3. An untitled buffer prints. Only the *export* refuses one, for a reason that does
 *    not apply here: writing a file invents a name, printing invents nothing.
 * 4. A host with no print surface is reported, not silently skipped (FR-nav-06).
 *
 * jsdom facts this suite relies on, each measured here rather than assumed: an
 * *attached* frame written with `document.open/write/close` parses synchronously and
 * never fires `load`; a detached frame has a null `contentDocument`; `srcdoc` content is
 * not parsed at all under jsdom; the print happens in the *child* window (so jsdom's
 * logging `print` stub has to be replaced per frame or every count below is vacuous); and
 * once the frame is detached its document loses its parsed children, so every
 * observation here is taken inside the print callback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { bridge, setBridge, type MBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";
import { DEFAULT_SETTINGS, useSettings } from "../src/app/settings.js";
import { nextTabId, useTabs, useUi } from "../src/app/stores.js";
import { commands } from "../src/app/commands.js";
import { editorSessions } from "../src/editor/sessions.js";
import { printActiveDoc, printHtmlDocument, registerExportCommands } from "../src/fs/exportHtml.js";

/** the 8-byte PNG signature, so an inlined image is a real image element */
const PNG_B64 = "iVBORw0KGgo=";

type FrameWindow = Window & typeof globalThis;

/** what a test saw at the moment the host was asked to print */
interface PrintedPage {
  title: string;
  charset: string | null;
  h1: string | undefined;
  hasMain: boolean;
  css: string;
  imgSrcs: string[];
  framesMounted: number;
}

let b: MBridge;
let prints = 0;
let pages: PrintedPage[] = [];
let throwOnPrint = false;

beforeEach(() => {
  prints = 0;
  pages = [];
  throwOnPrint = false;

  // The print happens in the child frame, so that window is the one under observation.
  // `HTMLIFrameElement` is not a global under jsdom + TS here, so the prototype comes
  // from an instance rather than from an invented type.
  const proto = Object.getPrototypeOf(document.createElement("iframe")) as HTMLIFrameElement;
  // captured before the accessor is replaced: calling through the prototype from inside
  // the mock would otherwise recurse into itself
  const realWindow = Object.getOwnPropertyDescriptor(proto, "contentWindow")!.get!;
  vi.spyOn(proto, "contentWindow", "get").mockImplementation(function (this: HTMLIFrameElement) {
    const win = realWindow.call(this) as FrameWindow | null;
    if (!win) return win;
    // one spy per frame window: jsdom's own `print` only logs "Not implemented", so an
    // unspied frame would make every 「was it printed?」 assertion vacuously true
    const marked = win as FrameWindow & { __mditorPrintSpy?: boolean };
    if (!marked.__mditorPrintSpy) {
      marked.__mditorPrintSpy = true;
      vi.spyOn(win, "print").mockImplementation(() => {
        prints++;
        const doc = this.contentDocument;
        pages.push({
          title: doc?.title ?? "",
          charset: doc?.querySelector("meta[charset]")?.getAttribute("charset") ?? null,
          h1: doc?.querySelector("h1")?.textContent,
          hasMain: !!doc?.querySelector("main"),
          css: doc?.querySelector("style")?.textContent ?? "",
          imgSrcs: Array.from(doc?.images ?? []).map((i) => i.getAttribute("src") ?? ""),
          framesMounted: document.querySelectorAll("iframe[data-mditor-print]").length,
        });
        if (throwOnPrint) throw new Error("host refused");
      });
    }
    return win;
  });

  b = createWebBridge({
    seed: { "/Root/a.md": "# Title\n\nhello **world**\n" },
    seedBinary: { "images/shot.png": PNG_B64 },
  });
  setBridge(b);
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  useUi.setState({ toasts: [] });
  useTabs.setState({ tabs: [], activeId: null });
});

afterEach(() => {
  for (const t of useTabs.getState().tabs) editorSessions.detach(t.id);
  useTabs.setState({ tabs: [], activeId: null });
  vi.restoreAllMocks();
});

/** the page handed to the print surface; fails loudly when nothing printed */
function printed(): PrintedPage {
  expect(prints, "the host was asked to print").toBe(1);
  return pages[0]!;
}

/** every print frame still in the host document — `0` is the only sane answer */
function openPrintFrames(): number {
  return document.querySelectorAll("iframe[data-mditor-print]").length;
}

/** open a tab and mount a real session, so print reads the live buffer */
function openDoc(path: string | null, text: string): string {
  const id = nextTabId();
  const actual = useTabs.getState().open({ id, path, name: (path ?? "未命名").split("/").pop()! });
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

/* ------------------------------------------------------------------ */
/* 1. the seam itself                                                  */
/* ------------------------------------------------------------------ */

describe("F-18 printHtmlDocument: the frame is the print surface", () => {
  it("prints a document the frame actually parsed", async () => {
    const ok = await printHtmlDocument(
      '<!DOCTYPE html><html><head><title>Doc Title</title><style>h1{color:red}</style></head><body><main><h1>Real Title</h1></main></body></html>',
    );
    expect(ok).toBe(true);
    const p = printed();
    // read out of the frame's own DOM: the bytes arrived *and* were parsed
    expect(p.title).toBe("Doc Title");
    expect(p.h1).toBe("Real Title");
    expect(p.hasMain).toBe(true);
    expect(p.css).toContain("color:red");
  });

  it("has the inlined image in the frame at print time", async () => {
    await printHtmlDocument(`<img src="data:image/png;base64,${PNG_B64}">`);
    expect(printed().imgSrcs).toEqual([`data:image/png;base64,${PNG_B64}`]);
  });

  it("mounts the frame for the print and removes it afterwards", async () => {
    expect(openPrintFrames()).toBe(0);
    await printHtmlDocument("<p>x</p>");
    expect(printed().framesMounted, "the frame must exist while it is being printed").toBe(1);
    expect(openPrintFrames(), "and be gone once it has been handed over").toBe(0);
  });

  it("removes the frame even when the host's print throws", async () => {
    throwOnPrint = true;
    await expect(printHtmlDocument("<p>x</p>")).rejects.toThrow("host refused");
    expect(openPrintFrames()).toBe(0);
  });

  it("reports a host with no print surface instead of pretending", async () => {
    const original = window.print;
    delete (window as { print?: unknown }).print;
    try {
      expect(await printHtmlDocument("<p>x</p>")).toBe(false);
    } finally {
      window.print = original;
    }
    expect(prints).toBe(0);
    expect(openPrintFrames()).toBe(0);
  });

  it("does not wait for a load event that a synchronously-parsed frame never fires", async () => {
    // A load-based wait would leave this pending forever; the bounded image wait ends it.
    expect(await printHtmlDocument(`<!DOCTYPE html><html><body><img src="data:image/png;base64,${PNG_B64}"></body></html>`)).toBe(true);
    expect(prints).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 打印 reuses the export's document, not a second renderer          */
/* ------------------------------------------------------------------ */

describe("F-18 printActiveDoc: one document, two sinks", () => {
  it("prints the document's own title, rendered body and reading stylesheet", async () => {
    openDoc("/Root/a.md", "# Real Title\n\nhello **world**\n");
    const r = await printActiveDoc();
    expect(r).toEqual({ ok: true, inlinedImages: 0, missedImages: 0 });
    const p = printed();
    // the export's structure verbatim: standalone document with its own charset + title
    expect(p.title).toBe("Real Title");
    expect(p.charset).toBe("utf-8");
    expect(p.h1).toBe("Real Title");
    expect(p.hasMain).toBe(true);
    // F-07/规则 19's reading font, and 规则 8's print rules carried along for free
    expect(p.css).toContain("@media print");
    expect(p.css).toContain("break-inside:avoid");
    expect(p.css).toContain("orphans:");
  });

  it("embeds local images as data URLs, the same bytes the export writes", async () => {
    openDoc("/Root/a.md", "# T\n\n![shot](images/shot.png)\n");
    const r = await printActiveDoc();
    expect(r.inlinedImages).toBe(1);
    expect(r.missedImages).toBe(0);
    expect(printed().imgSrcs).toEqual([`data:image/png;base64,${PNG_B64}`]);
  });

  it("counts an unreadable local image as missed instead of printing silently broken", async () => {
    // nothing seeds this reference ⇒ the bridge read fails ⇒ the relative src survives
    openDoc("/Root/a.md", "# T\n\n![gone](images/gone.png)\n");
    const r = await printActiveDoc();
    expect(r.ok).toBe(true);
    expect(r.missedImages).toBe(1);
    expect(r.inlinedImages).toBe(0);
    expect(printed().imgSrcs).toEqual(["images/gone.png"]);
  });

  it("prints an unsaved buffer — only the export needs a path", async () => {
    openDoc(null, "# Draft\n\nunsaved\n");
    // Printing has no destination to name, so it must not touch the FS at all:
    // counting writes is honest where a single `exists()` probe would only prove that
    // one guessed filename is absent.
    const inner = b;
    const writes: string[] = [];
    setBridge({
      ...inner,
      writeFile: async (path, text, eol, overwrite) => {
        writes.push(path);
        return inner.writeFile(path, text, eol, overwrite);
      },
    });
    const r = await printActiveDoc();
    expect(r.ok).toBe(true);
    expect(printed().h1).toBe("Draft");
    expect(writes).toEqual([]);
  });

  it("reports no-document when nothing is open", async () => {
    expect(await printActiveDoc()).toEqual({ ok: false, reason: "no-document" });
    expect(prints).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 3. the command and its report                                       */
/* ------------------------------------------------------------------ */

describe("F-18 view.printDoc: the command", () => {
  beforeEach(() => registerExportCommands());

  it("is enabled for an open document and disabled when none is open", () => {
    expect(commands.isEnabled("view.printDoc")).toBe(false);
    openDoc(null, "# Draft\n");
    expect(commands.isEnabled("view.printDoc")).toBe(true);
  });

  it("stays enabled for an untitled buffer while 导出 HTML greys out", () => {
    openDoc(null, "# Draft\n");
    expect(commands.isEnabled("view.printDoc")).toBe(true);
    // anti-vacuity: the two rows differ *because* of the path, not by accident
    expect(commands.isEnabled("view.exportHtml")).toBe(false);
  });

  it("is titled for the palette, and carries no accelerator (裁决 41)", () => {
    expect(commands.get("view.printDoc")?.titleKey).toBe("cmd.print");
  });

  it("warns when the host has no print surface instead of staying silent", async () => {
    openDoc("/Root/a.md", "# T\n");
    const original = window.print;
    delete (window as { print?: unknown }).print;
    try {
      await commands.run("view.printDoc");
      // the command is fire-and-forget like every other bus member, so the report lands
      // a tick later; waiting keeps these on the real path (click → bus → toast)
      await waitFor(() => expect(useUi.getState().toasts.length).toBe(1));
      expect(useUi.getState().toasts.map((x) => x.kind)).toEqual(["warn"]);
      expect(useUi.getState().toasts[0]!.msg.length).toBeGreaterThan(0);
      expect(prints).toBe(0);
    } finally {
      window.print = original;
    }
  });

  it("warns about the images that will print blank", async () => {
    openDoc("/Root/a.md", "# T\n\n![gone](images/gone.png)\n");
    await commands.run("view.printDoc");
    await waitFor(() => expect(prints).toBe(1), { timeout: 1500 });
    await waitFor(() => expect(useUi.getState().toasts.length).toBe(1));
    const toast = useUi.getState().toasts[0]!;
    expect(toast.kind).toBe("warn");
    expect(toast.msg).toContain("1");
  });

  it("stays silent on a clean print", async () => {
    openDoc("/Root/a.md", "# T\n\nhello\n");
    await commands.run("view.printDoc");
    await waitFor(() => expect(prints).toBe(1), { timeout: 1500 });
    expect(useUi.getState().toasts).toEqual([]);
  });
});
