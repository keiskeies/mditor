/**
 * M9 slice 3 — FR-pv-06 导出 HTML: the pure model.
 *
 * The export's promise is "one self-contained file that opens anywhere". These
 * tests pin the parts of that promise a human can actually check: the file name,
 * the escaping, the inlining, and the fact that the sheet is inline rather than
 * linked.
 */
import { describe, expect, it } from "vitest";
import {
  buildHtmlDocument,
  builtinCss,
  escapeHtml,
  exportFileName,
  exportPath,
  inlineImages,
  sanitizeStem,
} from "../src/fs/exportHtmlModel.js";

const doc = (over: Partial<Parameters<typeof buildHtmlDocument>[0]> = {}) =>
  buildHtmlDocument({ bodyHtml: "<p>hi</p>", title: "T", ...over });

describe("FR-pv-06 model: the filename", () => {
  it("is the document's own stem, not a tool-branded prefix", () => {
    // the spec's `mditor.xxx.html` marker would leak the tool into every export
    expect(exportFileName("/ws/notes/report.md", "ignored")).toBe("report.html");
    expect(exportFileName("C:\\ws\\a b.md", "ignored")).toBe("a b.html");
    // a multi-dot stem keeps everything but the last extension
    expect(exportFileName("/ws/v1.2.notes.md", "x")).toBe("v1.2.notes.html");
  });

  it("falls back to a sanitized title for an untitled buffer", () => {
    expect(exportFileName(null, "My Notes")).toBe("My Notes.html");
    // illegal-on-Windows characters must not reach the filesystem
    expect(exportFileName(null, 'a/b:c*d?e"f<g>h|i')).toBe("abcdefghi.html");
    // and an empty title still yields a usable name
    expect(exportFileName(null, "   ")).toBe("untitled.html");
  });

  it("sanitizeStem collapses whitespace and caps the length", () => {
    expect(sanitizeStem("a   b\n\tc")).toBe("a b c");
    expect(sanitizeStem("x".repeat(200)).length).toBeLessThanOrEqual(80);
    // trailing dots are illegal on Windows and look like a truncated extension
    expect(sanitizeStem("name...")).toBe("name");
  });

  it("writes beside the document", () => {
    expect(exportPath("/ws/notes/a.md", "a.html")).toBe("/ws/notes/a.html");
    expect(exportPath("C:\\ws\\a.md", "a.html")).toBe("C:/ws/a.html");
    // a bare filename has no directory to prepend
    expect(exportPath("a.md", "a.html")).toBe("a.html");
  });
});

describe("FR-pv-06 model: escaping", () => {
  it("escapes the five dangerous characters", () => {
    expect(escapeHtml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&#39;");
    // and does not double-escape an ampersand it produced itself
    expect(escapeHtml("a & b")).toBe("a &amp; b");
  });

  it("a title with markup cannot break out of <title>", () => {
    const html = doc({ title: `</title><script>alert(1)</script>` });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;/title&gt;");
  });
});

describe("FR-pv-06 model: self-containment", () => {
  it("ships the stylesheet inline, never as a <link>", () => {
    const html = doc();
    expect(html).toContain("<style>");
    expect(html).not.toContain("<link");
    // no network reference of any kind may appear in the sheet
    expect(html).not.toMatch(/@import|url\(\s*https?:/i);
  });

  it("declares the charset before any content, so CJK decodes first", () => {
    const html = doc({ bodyHtml: "<p>中文</p>", title: "中文标题" });
    const charset = html.indexOf('<meta charset="utf-8">');
    const body = html.indexOf("<body>");
    expect(charset).toBeGreaterThan(-1);
    expect(charset).toBeLessThan(body);
    // and the CJK really is in the output
    expect(html).toContain("中文标题");
    expect(html).toContain("<p>中文</p>");
  });

  it("carries the print rules, so 打印/PDF needs no extra work", () => {
    const html = doc();
    expect(html).toContain("@media print");
    expect(html).toContain("@page");
    expect(html).toContain("break-inside:avoid");
    expect(html).toContain("break-after:avoid");
    expect(html).toContain("orphans:");
    expect(html).toContain("widows:");
  });

  it("the two themes produce different sheets", () => {
    const dark = builtinCss("dark");
    const light = builtinCss("light");
    expect(dark).not.toBe(light);
    // both must stay self-contained
    for (const css of [dark, light]) expect(css).not.toMatch(/@import|https?:/);
    // dark really is darker than light
    expect(dark).toContain("color-scheme:dark");
    expect(light).toContain("color-scheme:light");
  });

  it("a supplied stylesheet is appended after the built-in one", () => {
    const html = doc({ css: ".x{color:red}" });
    // the user's rules must win, so they come last
    expect(html.indexOf("color-scheme")).toBeLessThan(html.indexOf(".x{color:red}"));
  });

  it("the footer only exists when a timestamp is supplied", () => {
    // a deterministic test cannot assert a timestamp it did not set
    expect(doc()).not.toContain("<footer>");
    expect(doc({ generatedAt: "2026-10-26T00:00:00Z" })).toContain("<footer>2026-10-26T00:00:00Z</footer>");
  });
});

describe("FR-pv-06 model: image inlining", () => {
  const png = { mime: "image/png", base64: "iVBORw0KGgo=" };

  it("replaces a known relative src with a data URL", () => {
    const r = inlineImages('<p><img src="images/a.png" alt="a"></p>', new Map([["images/a.png", png]]));
    expect(r.inlined).toBe(1);
    expect(r.missed).toBe(0);
    expect(r.html).toContain("src=\"data:image/png;base64,iVBORw0KGgo=\"");
    expect(r.html).not.toContain("images/a.png");
  });

  it("leaves remote and already-inlined images alone", () => {
    const remote = '<img src="https://example.com/a.png">';
    const data = '<img src="data:image/png;base64,AAA=">';
    const r = inlineImages(remote + data, new Map([["https://example.com/a.png", png]]));
    expect(r.inlined).toBe(0);
    // a remote image still renders for the reader; inlining it would need a fetch
    expect(r.html).toBe(remote + data);
  });

  it("counts a local image it has no bytes for as missed, not as done", () => {
    const r = inlineImages('<img src="images/gone.png">', new Map());
    expect(r.inlined).toBe(0);
    expect(r.missed).toBe(1);
    // the src stays: a broken relative path is at least diagnosable
    expect(r.html).toContain("images/gone.png");
  });

  it("handles single quotes and entity-escaped ampersands", () => {
    const r = inlineImages("<img src='images/a.png'>", new Map([["images/a.png", png]]));
    expect(r.inlined).toBe(1);
    const amp = inlineImages('<img src="a&amp;b.png">', new Map([["a&b.png", png]]));
    expect(amp.inlined).toBe(1);
  });

  it("leaves non-img tags untouched", () => {
    const html = '<a href="images/a.png">link</a>';
    expect(inlineImages(html, new Map([["images/a.png", png]])).html).toBe(html);
  });

  it("buildHtmlDocument inlines what it is given", () => {
    const html = doc({ bodyHtml: '<img src="images/a.png">', images: new Map([["images/a.png", png]]) });
    expect(html).toContain("data:image/png;base64,iVBORw0KGgo=");
  });
});

describe("FR-pv-06 model: the document skeleton", () => {
  it("is a complete standalone document", () => {
    const html = doc();
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    for (const tag of ["<html", "<head>", "</head>", "<body>", "</body>", "</html>"]) expect(html).toContain(tag);
  });

  it("puts the body inside <main>, so the measure rule applies", () => {
    const html = doc({ bodyHtml: "<p>x</p>" });
    expect(html).toMatch(/<main>[\s\S]*<p>x<\/p>[\s\S]*<\/main>/);
  });
});
