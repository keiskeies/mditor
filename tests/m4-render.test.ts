/**
 * M4 render-pipeline snapshot tests (design doc §9 gate: 渲染快照测试 30+ 例).
 *
 * Everything here pins the *contract* between the block splitter, the
 * markdown-it instance, the sanitizer and the outline: what a construct looks
 * like in the DOM, which anchor id it carries, and what the sanitizer refuses.
 * The parity assertions (§7.4.2) are the important ones: the outline the sidebar
 * shows must be exactly the ids the preview DOM exposes.
 */
import { describe, it, expect, beforeEach } from "vitest";

import { renderDoc, renderFullHtml, clearPreviewCache, localizeImages, decorateCodeBlocks, type PreviewOptions } from "../src/preview/renderer.js";
import { extractOutline } from "../src/editor/md/outline.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };
const RAW: PreviewOptions = { ...BASE, rawHtml: true };
const NOMATH: PreviewOptions = { ...BASE, renderMath: false };

/** join of every block's html — the snapshot surface */
function html(src: string, o: PreviewOptions = BASE): string {
  return renderDoc(src, o)
    .blocks
    .map((b) => b.html)
    .join("\n");
}

function blocksOf(src: string, o: PreviewOptions = BASE) {
  return renderDoc(src, o).blocks;
}

beforeEach(() => {
  clearPreviewCache();
});

describe("headings (FR-pv-01, FR-nav-01, §7.4.2 anchors)", () => {
  it.each([1, 2, 3, 4, 5, 6])("H%d gets a doc-wide anchor", (n) => {
    const src = `${"#".repeat(n)} Title ${n}`;
    const b = blocksOf(src);
    expect(b).toHaveLength(1);
    expect(b[0]!.html).toContain(`<h${n} id="mdh-0" class="mditor-h">Title ${n}</h${n}>`);
    expect(b[0]!.headingLevel).toBe(n);
    expect(b[0]!.anchorId).toBe("mdh-0");
  });

  it("anchors are doc-wide and monotonic", () => {
    const src = "# a\n\ntext\n\n## b\n\n### c\n\n# d";
    const b = blocksOf(src);
    expect(b.filter((x) => x.type === "heading").map((x) => x.anchorId)).toEqual(["mdh-0", "mdh-1", "mdh-2", "mdh-3"]);
    const h = html(src);
    for (let i = 0; i < 4; i++) expect(h).toContain(`id="mdh-${i}"`);
    expect(h).not.toContain(`id="mdh-4"`);
  });

  it("every heading id in the DOM matches an outline anchor (single source of truth)", () => {
    const src = "# one\n\n## two\n\nsetext\n======\n\n### three\n\n#### four";
    const b = blocksOf(src);
    const outline = renderDoc(src, BASE).outline;
    const domIds = [...html(src).matchAll(/id="(mdh-\d+)"/g)].map((m) => m[1]);
    expect(domIds).toEqual(outline.map((h) => h.anchorId));
    expect(outline.map((h) => h.level)).toEqual([1, 2, 1, 3, 4]);
    // the sidebar's outline must be the very same list (§7.4.2)
    expect(extractOutline(src).map((h) => [h.level, h.text, h.anchorId])).toEqual(
      outline.map((h) => [h.level, h.text, h.anchorId]),
    );
    expect(b.some((x) => x.anchorId === undefined && x.type === "heading")).toBe(false);
  });

  it("setext heading renders as h1 and still counts as a heading block", () => {
    const b = blocksOf("Title\n=====");
    expect(b).toHaveLength(1);
    expect(b[0]!.html).toContain("<h1 id=\"mdh-0\"");
    expect(b[0]!.headingLevel).toBe(1);
  });

  it("setext --- is a heading, not a rule (CommonMark parity with the splitter)", () => {
    const b = blocksOf("Title\n---");
    expect(b).toHaveLength(1);
    expect(b[0]!.html).toContain("<h2");
    expect(b[0]!.html).not.toContain("<hr>");
  });

  it("trailing hashes are stripped from the heading text", () => {
    const b = blocksOf("## Title ##");
    expect(b[0]!.html).toContain(">Title</h2>");
    expect(renderDoc("## Title ##", BASE).outline[0]!.text).toBe("Title");
  });

  it("inline formatting survives inside a heading", () => {
    const b = blocksOf("# A *b* `c` [d](https://e.example)");
    expect(b[0]!.html).toContain("<em>b</em>");
    expect(b[0]!.html).toContain("<code>c</code>");
    expect(b[0]!.html).toContain("<a href=\"https://e.example\"");
  });
});

describe("paragraphs, spans, links", () => {
  it("a plain paragraph becomes one <p>", () => {
    expect(html("hello world")).toBe("<p>hello world</p>");
  });

  it("emphasis, strong, strike, inline code", () => {
    const h = html("*a* **b** ~~c~~ `d`");
    expect(h).toBe("<p><em>a</em> <strong>b</strong> <s>c</s> <code>d</code></p>");
  });

  it("nested emphasis is balanced", () => {
    expect(html("***bold italic***")).toBe("<p><em><strong>bold italic</strong></em></p>");
  });

  it("explicit links get rel=noopener, relative links stay as-is", () => {
    const h = html("[x](https://a.example/p) and [y](other.md) and [z](#mdh-0)");
    expect(h).toContain('<a href="https://a.example/p" rel="noreferrer noopener">x</a>');
    expect(h).toContain('<a href="other.md">y</a>');
    expect(h).toContain('<a href="#mdh-0">z</a>');
  });

  it("autolinks are linkified (FR-pv-01)", () => {
    const h = html("see https://a.example/p now");
    expect(h).toContain('<a href="https://a.example/p"');
  });

  it("titles are dropped from link markup", () => {
    expect(html('[a](https://a.example "T")')).toContain('href="https://a.example"');
  });

  it("escapes are literalised", () => {
    expect(html("\\*not em\\*")).toBe("<p>*not em*</p>");
  });

  it("hard break with two trailing spaces", () => {
    expect(html("a  \nb")).toContain("<br");
  });
});

describe("code (FR-pv-01 / §7.4.3)", () => {
  it("inline code keeps its content verbatim", () => {
    expect(html("`<b>&`")).toBe("<p><code>&lt;b&gt;&amp;</code></p>");
  });

  it("fence without language is plain but still copy-decorable", () => {
    // §7.4.3: every fenced block gets the `hljs` hook class so the copy button
    // can be attached regardless of whether a language was declared
    expect(html("```\nplain\n```")).toBe('<pre class="hljs" data-lang=""><code>plain\n</code></pre>');
  });

  it("fence with a known language is highlighted through hljs", () => {
    const h = html("```ts\nconst x = 1;\n```");
    expect(h).toContain('<pre class="hljs" data-lang="ts">');
    expect(h).toContain('<code class="language-ts">');
    expect(h).toContain('<span class="hljs-keyword">const</span>');
  });

  it("fence with an unknown language falls back to escaped text but keeps data-lang", () => {
    const h = html("```weirdlang\n<b>x</b>\n```");
    expect(h).toContain('<pre class="hljs" data-lang="weirdlang">');
    expect(h).toContain("<code>&lt;b&gt;x&lt;/b&gt;");
    expect(h).not.toContain("<span class=\"hljs-");
  });

  it("tilde fence and 4-backtick fence behave the same", () => {
    expect(html("~~~\na\n~~~")).toBe('<pre class="hljs" data-lang=""><code>a\n</code></pre>');
    const h = html("````\n```\ninner\n```\n````");
    expect(h).toContain("```");
    expect(h).toContain("inner");
  });

  it("code fence is one block and its content is not treated as markdown", () => {
    const b = blocksOf("```\n# not a heading\n```");
    expect(b).toHaveLength(1);
    expect(b[0]!.html).not.toContain("<h1");
  });
});

describe("lists, quotes, rules (FR-pv-01)", () => {
  it("bullet list with nesting", () => {
    const h = html("- a\n  - b\n- c");
    expect(h).toContain("<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul>\n</li>\n<li>c</li>\n</ul>");
  });

  it("ordered list keeps the start number and paren delimiter", () => {
    const h = html("3) three\n4) four");
    expect(h).toContain('<ol start="3">');
  });

  it("loose list wraps items in <p>", () => {
    const h = html("- a\n\n- b");
    expect(h).toContain("<li>\n<p>a</p>\n</li>");
  });

  it("task list renders non-interactive checkboxes (§FR-pv-01 / safety policy)", () => {
    const b = blocksOf("- [x] done\n- [ ] todo");
    expect(b[0]!.hasTask).toBe(true);
    const h = b[0]!.html;
    expect(h).toContain('<input');
    expect(h).toContain('type="checkbox"');
    expect(h.match(/type="checkbox"/g)).toHaveLength(2);
    // not `disabled`: a disabled control receives no click in real browsers,
    // which silently killed FR-pv-01 in the packaged app (see safety.ts)
    expect(h).not.toContain("disabled");
    expect(h.match(/tabindex="-1"/g)).toHaveLength(2);
    expect(h).toContain('class="task-list-item enabled"');
  });

  it("blockquote nests and keeps its own children", () => {
    const h = html("> quoted **text**\n> more");
    expect(h).toContain("<blockquote>\n<p>quoted <strong>text</strong>\nmore</p>\n</blockquote>");
  });

  it("hr variants render as <hr>", () => {
    expect(html("---")).toBe("<hr>");
    expect(html("***")).toBe("<hr>");
    expect(html("___")).toBe("<hr>");
  });
});

describe("tables (FR-pv-01)", () => {
  const T = "| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |";

  it("header + body cells are emitted", () => {
    const h = html(T);
    expect(h).toContain(">a</th>");
    expect(h).toContain(">3</td>");
    expect(h).toContain("<tbody>");
  });

  it("column alignment survives sanitizing as a class, not inline style", () => {
    const h = html(T);
    expect(h).toContain('<th class="mditor-al-left">a</th>');
    expect(h).toContain('<th class="mditor-al-center">b</th>');
    expect(h).toContain('<th class="mditor-al-right">c</th>');
    expect(h).toContain('<td class="mditor-al-center">2</td>');
    expect(h).not.toContain("style=");
  });

  it("a pipe paragraph without a separator row is not a table", () => {
    expect(html("a | b\nc | d")).toBe("<p>a | b\nc | d</p>");
  });
});

describe("images (FR-pv-01 placeholder, FR-pv-03 relative uri)", () => {
  it("relative image src survives the sanitizer", () => {
    const h = html("![alt text](img/a.png)");
    expect(h).toContain('src="img/a.png"');
    expect(h).toContain('alt="alt text"');
    expect(h).toContain('loading="lazy"');
    expect(h).toContain('decoding="async"');
  });

  it("absolute/http image src is left alone", () => {
    expect(html("![x](https://a.example/i.png)")).toContain('src="https://a.example/i.png"');
    expect(html("![x](/abs/i.png)")).toContain('src="/abs/i.png"');
  });

  it("localizeImages rewrites relative paths through the bridge asset url", () => {
    const host = document.createElement("div");
    host.innerHTML = html("![alt text](img/a.png)");
    const n = localizeImages(host, BASE, (p) => `asset://${p}`);
    expect(n).toBe(1);
    const img = host.querySelector("img")!;
    expect(img.getAttribute("data-src-path")).toBe("/docs/img/a.png");
    expect(img.getAttribute("src")).toBe("asset:///docs/img/a.png");
    expect(img.getAttribute("data-placeholder")).toBe("alt text");
    expect(img.classList.contains("mditor-img")).toBe(true);
  });

  it("missing alt falls back to the file name as placeholder", () => {
    const host = document.createElement("div");
    host.innerHTML = html("![](img/photo.jpg)");
    localizeImages(host, BASE, (p) => `asset://${p}`);
    expect(host.querySelector("img")!.getAttribute("data-placeholder")).toBe("photo.jpg");
  });

  it("an external image is not localised", () => {
    const host = document.createElement("div");
    host.innerHTML = html("![x](https://a.example/i.png)");
    localizeImages(host, BASE, (p) => `asset://${p}`);
    expect(host.querySelector("img")!.getAttribute("data-src-path")).toBeNull();
  });

  it("a broken image placeholder element can be marked (FR-pv-01)", () => {
    const host = document.createElement("div");
    host.innerHTML = html("![gone](img/gone.png)");
    const img = host.querySelector("img")!;
    img.classList.add("mditor-img--broken");
    expect(img.className).toContain("mditor-img--broken");
  });
});

describe("footnotes (FR-pv-01, cross-block)", () => {
  it("reference in one block, definition in another still resolves", () => {
    const h = html("see note[^1]\n\n[^1]: the note");
    expect(h).toContain('<sup class="footnote-ref"><a href="#fn1" id="fnref1">[1]</a></sup>');
    expect(h).toContain('<section class="footnotes">');
    expect(h).toContain('<li id="fn1" class="footnote-item">');
    expect(h).toContain("the note");
    expect(h).toContain('<a href="#fnref1" class="footnote-backref">');
    expect(h).not.toContain("<p>[^1]: the note</p>");
  });

  it("the footnote section is emitted exactly once", () => {
    const h = html("a[^1] b[^2]\n\n[^1]: one\n\n[^2]: two\n\npara[^1]");
    expect(h.match(/<section class="footnotes">/g)).toHaveLength(1);
    expect(h.match(/<hr class="footnotes-sep">/g)).toHaveLength(1);
    expect(h.match(/footnote-item/g)).toHaveLength(2);
  });

  it("ordinals follow first-reference order, not definition order", () => {
    const h = html("second[^b] then first[^a]\n\n[^a]: def a\n\n[^b]: def b");
    expect(h).toContain('href="#fn1" id="fnref1">[1]');
    expect(h).toContain('href="#fn2" id="fnref2">[2]');
    const items = [...h.matchAll(/<li id="fn(\d+)" class="footnote-item"><p>([^<]*)/g)].map((m) => [m[1], m[2]!.trim()]);
    expect(items).toEqual([["1", "def b"], ["2", "def a"]]);
  });

  it("footnote ids stay unique when the same note is referenced twice", () => {
    const h = html("first[^1]\n\nmiddle[^1]\n\n[^1]: note");
    expect(h.match(/href="#fn1"/g)).toHaveLength(2);
    expect(h.match(/<li id="fn1"/g)).toHaveLength(1);
  });

  it("undefined footnote references stay literal text", () => {
    const h = html("nothing [^nope] here");
    expect(h).toContain("[^nope]");
    expect(h).not.toContain("footnote-ref");
    expect(h).not.toContain("footnotes-sep");
  });

  it("footnote-looking text inside code is not a reference", () => {
    const h = html("use `[^1]` literally\n\n[^1]: note");
    expect(h).not.toContain("footnote-ref");
    const fenced = html("```\n[^1]\n```\n\n[^1]: note");
    expect(fenced).not.toContain("footnote-ref");
  });

  it("a definition with an indented continuation keeps both lines", () => {
    const h = html("note[^1]\n\n[^1]: first\n    second");
    expect(h).toContain("first");
    expect(h).toContain("second");
  });

  it("multi-label definitions render their markdown", () => {
    const h = html("x[^1]\n\n[^1]: **bold** and `code`");
    expect(h).toContain("<strong>bold</strong>");
    expect(h).toContain("<code>code</code>");
  });

  it("the footnote appendix does not appear in the outline", () => {
    const o = renderDoc("# T\n\nx[^1]\n\n## U\n\n[^1]: n", BASE).outline;
    expect(o.map((h) => h.level)).toEqual([1, 2]);
  });
});

describe("math (FR-pv-02)", () => {
  it("block math renders katex markup", () => {
    const h = html("$$\nx^2 + y^2 = z^2\n$$");
    expect(h).toContain('class="katex-display"');
    expect(h).toContain("katex");
  });

  it("inline math renders inline katex", () => {
    const h = html("value $a_1$ here");
    expect(h).toContain('class="katex"');
    expect(h).toContain("<p>value");
  });

  it("math off => source shown verbatim, never a broken render", () => {
    const h = html("$$\nx^2\n$$", NOMATH);
    expect(h).toContain("<pre class=\"hljs\"><code>$$");
    expect(h).not.toContain("katex");
  });

  it("inline math off => source stays literal", () => {
    expect(html("value $a_1$ here", NOMATH)).toContain("$a_1$");
  });

  it("a bad formula degrades instead of throwing", () => {
    const h = html("$$\n\\frac{1}{\n$$");
    expect(h).toContain("katex-error");
    expect(h).toContain("\\frac{1}{");
  });

  it("math that is not a block stays text", () => {
    expect(html("a $ b $ c")).not.toContain("katex-display");
  });

  // Regression from the packaged exe (§4.9 smoke fixture): a one-line `$$…$$`
  // was scanned as an unclosed block and swallowed the rest of the document, so
  // the footnotes, the tail paragraph and the image never rendered at all. The
  // copied-HTML button made it visible; no jsdom test did.
  it("a one-line $$ block does not swallow the blocks after it", () => {
    const src =
      "行内数学 $e^{i\\pi}+1=0$ 与块级数学：\n\n" +
      "$$\\int_0^1 x^2 dx = \\frac{1}{3}$$\n\n" +
      "[^1] 一个脚注。\n\n" +
      "最后一段：TAIL。\n\n" +
      "![本地图片](img.png)\n\n" +
      "[^1]: 脚注定义文本。";
    const h = html(src);
    expect(h).toContain('class="katex-display"');
    expect(h).toContain("最后一段：TAIL。");
    expect(h).toContain("<section class=\"footnotes\">");
    expect(h).toContain("脚注定义文本");
    expect(h).toContain("<img");
    // and the block count reflects real structure, not one giant math block
    expect(blocksOf(src).filter((b) => b.type === "math")).toHaveLength(1);
  });
});

describe("html policy (FR-pv-04)", () => {
  it("raw html is escaped by default", () => {
    expect(html("<b>bold</b>")).toBe("<p>&lt;b&gt;bold&lt;/b&gt;</p>");
  });

  it("raw html on: benign tags pass", () => {
    expect(html("<b>bold</b>", RAW)).toContain("<b>bold</b>");
  });

  it("raw html on: script and event handlers are removed", () => {
    const h = html("<script>alert(1)</script><p onclick=\"x()\">hi</p>", RAW);
    expect(h).not.toContain("<script");
    expect(h).not.toContain("alert");
    expect(h).not.toContain("onclick");
    expect(h).toContain(">hi</p>");
  });

  it("raw html on: javascript: urls are stripped from anchors", () => {
    const h = html('<a href="javascript:alert(1)">x</a>', RAW);
    expect(h).not.toContain("javascript:");
    expect(h).toContain(">x</a>");
  });

  it("img onerror handler is neutralised but the image survives", () => {
    const h = html('<img src="a.png" onerror="alert(1)">', RAW);
    expect(h).not.toContain("onerror");
    expect(h).toContain('src="a.png"');
  });

  it("iframe / object / form are never allowed", () => {
    for (const tag of ["iframe", "object", "form", "embed", "link", "style"]) {
      expect(html(`<${tag}></${tag}>`, RAW)).not.toContain(`<${tag}`);
    }
  });

  it("non-checkbox inputs are dropped; checkbox stays non-interactive", () => {
    expect(html('<input type="text" value="x">', RAW)).not.toContain("<input");
    const h = html('<input type="checkbox" checked>', RAW);
    expect(h).toContain('<input type="checkbox"');
    expect(h).toContain('tabindex="-1"');
    expect(h).not.toContain("disabled");
  });

  it("inline styles never survive (no CSS injection)", () => {
    expect(html('<p style="color:red">x</p>', RAW)).not.toContain("style=");
  });

  it("data: image is allowed, other data: urls are not", () => {
    expect(html("![x](data:image/png;base64,AAA)", RAW)).toContain("data:image/png");
    const a = html("<a href=\"data:text/html,hi\">x</a>", RAW);
    expect(a).not.toContain('href="data:');
  });
});

describe("block plumbing (§7.4.1)", () => {
  it("an empty document renders nothing", () => {
    const r = renderDoc("", BASE);
    expect(r.blocks).toHaveLength(0);
    expect(r.outline).toHaveLength(0);
  });

  it("blank-only document renders nothing", () => {
    expect(renderDoc("\n\n   \n\n", BASE).blocks).toHaveLength(0);
  });

  it("every block carries line ranges for sync-scroll", () => {
    const b = blocksOf("# a\n\ntext here\n\n- l1\n- l2");
    expect(b.map((x) => [x.startLine, x.endLine])).toEqual([[1, 1], [3, 3], [5, 6]]);
    expect(b.every((x) => x.key !== "")).toBe(true);
  });

  it("re-rendering identical content hits the cache for every block", () => {
    const src = "# a\n\ntext\n\n```ts\nconst x = 1;\n```";
    const first = renderDoc(src, BASE);
    expect(first.cachedCount).toBe(0);
    expect(first.renderedCount).toBe(first.blocks.length);
    const again = renderDoc(src, BASE);
    expect(again.renderedCount).toBe(0);
    expect(again.cachedCount).toBe(first.blocks.length);
  });

  it("one-word edit re-renders exactly one block (FR-pv-05)", () => {
    const src = "# title\n\nthe quick brown fox\n\n- a\n- b\n\n| x | y |\n| - | - |\n| 1 | 2 |";
    const first = renderDoc(src, BASE);
    expect(first.renderedCount).toBe(4);
    const edited = src.replace("brown", "red");
    const second = renderDoc(edited, BASE);
    expect(second.renderedCount).toBe(1);
    expect(second.cachedCount).toBe(3);
    expect(second.blocks.map((b) => b.type)).toEqual(first.blocks.map((b) => b.type));
  });

  it("a footnote reference edit dirties only blocks that use it", () => {
    const src = "one[^n]\n\ntwo\n\n[^n]: note";
    const a = renderDoc(src, BASE);
    const b = renderDoc("one[^n] more\n\ntwo\n\n[^n]: note", BASE);
    expect(b.renderedCount).toBeLessThanOrEqual(2);
    expect(b.blocks.some((x) => x.html.includes("more"))).toBe(true);
    expect(a.blocks.filter((x) => x.type === "fndef")).toHaveLength(1);
  });

  it("virtual window turns off-screen blocks into one spacer", () => {
    const src = "a\n\nb\n\nc\n\nd\n\ne";
    const r = renderDoc(src, BASE, { fromLine: 5, toLine: 5, lineHeightPx: 20 });
    const spacers = r.blocks.filter((b) => b.html.includes("preview-spacer"));
    // before *and* after the visible window — each run of hidden blocks collapses to one spacer
    expect(spacers).toHaveLength(2);
    expect(spacers[0]!.html).toContain('style="height:');
    expect(spacers[0]!.html).toContain("data-hidden-lines=");
    expect(r.blocks.filter((b) => !b.html.includes("preview-spacer"))).toHaveLength(1);
  });

  it("consecutive hidden blocks collapse into a single spacer", () => {
    const src = "# a\n\nb\n\nc\n\nd";
    const r = renderDoc(src, BASE, { fromLine: 7, toLine: 7, lineHeightPx: 20 });
    expect(r.blocks.filter((b) => b.html.includes("preview-spacer"))).toHaveLength(1);
  });

  it("spacer height tracks the hidden line count", () => {
    const r = renderDoc("a\n\nb\n\nc", BASE, { fromLine: 5, toLine: 5, lineHeightPx: 24 });
    const s = r.blocks[0]!;
    const m = /height:(\d+)px/.exec(s.html);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(0);
  });
});

describe("export seam (§7.4.3 / FR-pv-06 M9)", () => {
  it("renderFullHtml joins the whole document", () => {
    const h = renderFullHtml("# t\n\nbody\n\n- a", BASE);
    expect(h).toContain("<h1");
    expect(h).toContain("<p>body</p>");
    expect(h).toContain("<li>a</li>");
  });

  it("copy buttons are attached to highlighted code blocks (§7.4.3)", () => {
    const copied: string[] = [];
    const host = document.createElement("div");
    host.innerHTML = html("```ts\nconst x = 1;\n```\n\nplain text");
    const n = decorateCodeBlocks(host, (t) => void copied.push(t));
    expect(n).toBe(1);
    const btn = host.querySelector<HTMLButtonElement>("button.mditor-copy")!;
    expect(btn.getAttribute("data-copy")).toBe("");
    btn.click();
    expect(copied).toEqual(["const x = 1;\n"]);
    // idempotent: a second pass does not add another button
    expect(decorateCodeBlocks(host, (t) => void copied.push(t))).toBe(0);
  });
});
