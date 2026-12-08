/**
 * R-04 DOM-level tests — what the frontmatter block becomes in the preview, and
 * the regression guarantee that a document WITHOUT frontmatter still renders
 * byte-identically (the goldens were captured from the renderer BEFORE the
 * frontmatter change landed; if a golden breaks, the change altered output it
 * had no right to touch).
 */
import { describe, it, expect, beforeEach } from "vitest";

import { renderDoc, renderFullHtml, clearPreviewCache, type PreviewLabels, type PreviewOptions } from "../src/preview/renderer.js";
import { extractOutline } from "../src/editor/md/outline.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };
const ZH: PreviewLabels = {
  copy: "复制",
  copied: "已复制",
  metaSummary: "元信息 · {n} 项",
  metaEmpty: "元信息为空",
};
const WITH_LABELS: PreviewOptions = { ...BASE, labels: ZH };

/* ------------------------------------------------------------------------- */
/* GOLDEN REGRESSION — rendered by the pre-R-04 renderer, verbatim             */
/* ------------------------------------------------------------------------- */
const GOLDEN: Record<string, string> = {
  headings:
    "<h1 id=\"mdh-0\" class=\"mditor-h\">One</h1>\n<p>some text here</p>\n<h2 id=\"mdh-1\" class=\"mditor-h\">Two</h2>\n<h3 id=\"mdh-2\" class=\"mditor-h\">Three</h3>",
  setext: "<h1 id=\"mdh-0\" class=\"mditor-h\">Title</h1>\n<h2 id=\"mdh-1\" class=\"mditor-h\">Sub</h2>\n<p>body</p>",
  "hr-middle": "<p>p1</p>\n<hr>\n<p>p2</p>",
  "hr-bare": "<hr>",
  "list+task":
    "<ul class=\"contains-task-list\">\n<li>a</li>\n<li class=\"task-list-item enabled\"><input class=\"task-list-item-checkbox\" checked=\"\" type=\"checkbox\" tabindex=\"-1\"> b\n<ul>\n<li>c</li>\n</ul>\n</li>\n</ul>\n<ol>\n<li>one</li>\n<li>two</li>\n</ol>",
  table:
    "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>",
  code:
    "<pre class=\"hljs\" data-lang=\"js\"><code class=\"language-js\"><span class=\"hljs-keyword\">const</span> x = <span class=\"hljs-number\">1</span> &lt; <span class=\"hljs-number\">2</span> &amp;&amp; <span class=\"hljs-number\">3</span> &gt; <span class=\"hljs-number\">2</span>;\n</code></pre>",
  quote: "<blockquote>\n<p>quoted\nmore</p>\n</blockquote>",
  "html-escaped": "<p>&lt;b&gt;raw&lt;/b&gt; &amp; &lt;script&gt;alert(1)&lt;/script&gt;</p>",
  footnote:
    "<p>text<sup class=\"footnote-ref\"><a href=\"#fn1\" id=\"fnref1\">[1]</a></sup> more<sup class=\"footnote-ref\"><a href=\"#fn1\" id=\"fnref1:1\">[1:1]</a></sup>.</p>\n<hr class=\"footnotes-sep\">\n<section class=\"footnotes\">\n<ol class=\"footnotes-list\">\n<li id=\"fn1\" class=\"footnote-item\"><p>note here <a href=\"#fnref1\" class=\"footnote-backref\">↩︎</a></p>\n</li>\n</ol>\n</section>",
  img: "<p><img src=\"img/a.png\" alt=\"alt text\" loading=\"lazy\" decoding=\"async\"></p>",
  mixed:
    "<h1 id=\"mdh-0\" class=\"mditor-h\">T</h1>\n<p>text</p>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n<table>\n<thead>\n<tr>\n<th>x</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n</tr>\n</tbody>\n</table>\n<pre class=\"hljs\" data-lang=\"js\"><code class=\"language-js\">code\n</code></pre>\n<blockquote>\n<p>q</p>\n</blockquote>\n<hr>\n<span class=\"katex-display\"><span class=\"katex\"><span class=\"katex-html\" aria-hidden=\"true\"><span class=\"katex-base\"><span class=\"katex-strut\"></span><span class=\"mord mathnormal\">x</span></span></span></span></span>",
};

const CORPUS: Record<string, string> = {
  headings: "# One\n\nsome text here\n\n## Two\n\n### Three\n",
  setext: "Title\n=====\n\nSub\n---\n\nbody\n",
  "hr-middle": "p1\n\n---\n\np2\n",
  "hr-bare": "---\n",
  "list+task": "- a\n- [x] b\n  - c\n\n1. one\n2. two\n",
  table: "| a | b |\n|---|---|\n| 1 | 2 |\n",
  code: "```js\nconst x = 1 < 2 && 3 > 2;\n```\n",
  quote: "> quoted\n> more\n",
  "html-escaped": "<b>raw</b> & <script>alert(1)</script>\n",
  footnote: "text[^a] more[^a].\n\n[^a]: note here\n",
  img: "![alt text](img/a.png)\n",
  mixed: "# T\n\ntext\n\n- a\n- b\n\n| x |\n|---|\n| 1 |\n\n```js\ncode\n```\n\n> q\n\n---\n\n$$\nx\n$$\n",
};

beforeEach(() => {
  clearPreviewCache();
});

describe("regression guard — non-frontmatter docs render byte-identically", () => {
  for (const [name, src] of Object.entries(CORPUS)) {
    it(`${name}: byte-identical to the pre-R-04 renderer`, () => {
      expect(renderFullHtml(src, BASE)).toBe(GOLDEN[name]);
    });
  }
});

describe("the metadata block (R-04)", () => {
  const FM = "---\ntitle: x\ntags: [a]\n---\n\n# H\n";

  it("emits <details class=\"mditor-meta\"> — no <hr>, no fake <h2> for `title: x`", () => {
    const h = renderFullHtml(FM, BASE);
    expect(h).toContain("<details class=\"mditor-meta\">");
    expect(h).toContain("<summary>Metadata · 2 entries</summary>"); // EN fallback labels
    expect(h).not.toContain("<hr");
    expect(h).not.toContain("<h2");
    // the YAML survives verbatim (escaped) inside a <pre>
    expect(h).toContain("<pre>---\ntitle: x\ntags: [a]\n---</pre>");
  });

  it("summary comes from injected labels (`{n}` substituted per key count)", () => {
    const h = renderFullHtml(FM, WITH_LABELS);
    expect(h).toContain("<summary>元信息 · 2 项</summary>");
    expect(h).not.toContain("Metadata");
  });

  it("zero keys -> metaEmpty", () => {
    expect(renderFullHtml("---\n---\n\n# H\n", WITH_LABELS)).toContain("<summary>元信息为空</summary>");
    expect(renderFullHtml("---\n---\n", BASE)).toContain("<summary>Empty metadata</summary>");
  });

  it("the YAML body is escaped inert — no live markup, even before DOMPurify's second line of defense", () => {
    const h = renderFullHtml("---\ntitle: <b>&x</b>\n---\n", BASE);
    expect(h).toContain("<pre>---\ntitle: &lt;b&gt;&amp;x&lt;/b&gt;\n---</pre>");
    const host = document.createElement("div");
    host.innerHTML = h;
    expect(host.querySelector("details.mditor-meta b")).toBeNull();
    expect(host.querySelector("details.mditor-meta script")).toBeNull();
  });

  it("`...` terminator renders the same box", () => {
    const h = renderFullHtml("---\ntitle: x\n...\n\n# H\n", BASE);
    expect(h).toContain("<details class=\"mditor-meta\">");
    expect(h).toContain("<pre>---\ntitle: x\n...</pre>");
  });

  it("unclosed fence keeps the old rendering: <hr> then normal content", () => {
    const h = renderFullHtml("---\ntitle: x\n\n# H\n", BASE);
    expect(h).not.toContain("mditor-meta");
    expect(h).toContain("<hr>");
    expect(h).toContain("<h1");
  });

  it("CRLF source renders the box (the CR is data, not markup)", () => {
    const h = renderFullHtml("---\r\ntitle: x\r\n---\r\n\r\n# H\r\n", WITH_LABELS);
    expect(h).toContain("<summary>元信息 · 1 项</summary>");
  });

  it("the block carries the frontmatter type through the patch surface", () => {
    const blocks = renderDoc(FM, BASE).blocks;
    expect(blocks[0]!.type).toBe("frontmatter");
    expect(blocks[0]!.key).toContain("frontmatter:");
  });
});

describe("the outline cannot see the metadata (double insurance)", () => {
  it("frontmatter lines never enter the outline; anchors still start at mdh-0", () => {
    const src = "---\ntitle: x\ndate: 2026\n---\n\n# Real\n\n## Sub\n";
    const outline = extractOutline(src);
    expect(outline.map((h) => h.text)).toEqual(["Real", "Sub"]);
    expect(outline[0]!.line).toBe(6); // 1-4 fences+body, 5 blank, 6 heading
    expect(outline.map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1"]);
  });

  it("a setext-looking body (`title` + `---`) yields nothing on its own", () => {
    expect(extractOutline("---\ntitle\n---\n")).toEqual([]);
  });

  it("without frontmatter the outline is untouched, setext included", () => {
    const heads = extractOutline("Title\n=====\n\nSub\n---\n\nbody\n");
    expect(heads.map((h) => [h.level, h.text])).toEqual([[1, "Title"], [2, "Sub"]]);
  });
});
