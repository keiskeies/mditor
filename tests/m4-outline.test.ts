/**
 * M4 outline (design doc §7.4.2, FR-nav-01 sidebar outline, FR-nav-02
 * Go-to-Heading groundwork). The headline guarantee of §7.4.2 is that the
 * outline and the rendered DOM share *one* block stream, so anchor ids can never
 * drift — that parity is asserted here end-to-end.
 */
import { describe, it, expect, beforeEach } from "vitest";

import {
  extractOutline,
  outlineFromBlocks,
  buildOutlineTree,
  headingAtLine,
  headingInfo,
  stripMd,
  type Heading,
} from "../src/editor/md/outline.js";
import { splitBlocks } from "../src/preview/blocks.js";
import { renderDoc, clearPreviewCache, type PreviewOptions } from "../src/preview/renderer.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };

beforeEach(() => clearPreviewCache());

describe("stripMd (readable labels for outline / palette)", () => {
  it("links keep their text, images keep their alt", () => {
    expect(stripMd("see [the docs](https://x.dev/y) now")).toBe("see the docs now");
    expect(stripMd("![cat](img.png)")).toBe("cat");
  });

  it("inline code, bold, italic, strike and math lose their markers", () => {
    expect(stripMd("`npm i` is **fast** and _quick_ ~~old~~")).toBe("npm i is fast and quick old");
    expect(stripMd("__also bold__")).toBe("also bold");
    expect(stripMd("$E = mc^2$ rules")).toBe("E = mc^2 rules");
  });

  it("inline html is dropped and whitespace collapses", () => {
    expect(stripMd("a <span class=x>  b\n  c </span>")).toBe("a b c");
  });

  it("a reference-style link degrades to its literal text (no crash)", () => {
    expect(stripMd("[ref][1]")).toBe("ref");
  });
});

describe("headingInfo (atx + setext)", () => {
  it("atx levels 1-6", () => {
    for (let lvl = 1; lvl <= 6; lvl++) {
      const info = headingInfo(`${"#".repeat(lvl)} H${lvl}`);
      expect(info).toEqual({ level: lvl, text: `H${lvl}` });
    }
  });

  it("trailing closing hashes are stripped", () => {
    expect(headingInfo("### Title ###")?.text).toBe("Title");
    expect(headingInfo("## Title ## ")?.text).toBe("Title");
  });

  it("up to 3 leading spaces are still a heading", () => {
    expect(headingInfo("   # Indented")?.level).toBe(1);
  });

  it("setext: = is level 1, - is level 2", () => {
    expect(headingInfo("Title\n===")).toEqual({ level: 1, text: "Title" });
    expect(headingInfo("Title\n---")).toEqual({ level: 2, text: "Title" });
  });

  it("non-headings yield null", () => {
    expect(headingInfo("just text")).toBeNull();
    expect(headingInfo("#nospace")).toBeNull();
    expect(headingInfo("####### seven")).toBeNull();
  });

  it("inline markers are stripped from the label", () => {
    expect(headingInfo("# **Bold** `code` heading")?.text).toBe("Bold code heading");
  });
});

describe("extractOutline (FR-nav-01)", () => {
  it("lists every heading in document order with its source line", () => {
    const o = extractOutline("# a\n\ntext\n\n## b\n\n### c\n");
    expect(o.map((h) => [h.level, h.text, h.line])).toEqual([
      [1, "a", 1],
      [2, "b", 5],
      [3, "c", 7],
    ]);
  });

  it("anchors are assigned doc-wide, in order", () => {
    expect(extractOutline("# a\n\n## b\n\n# c").map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1", "mdh-2"]);
  });

  it("an empty heading gets a placeholder label", () => {
    expect(extractOutline("#   ")[0]?.text).toBe("(untitled)");
  });

  it("setext headings are recognised with the CommonMark level", () => {
    const o = extractOutline("Title\n=====\n\nSub\n---\n");
    expect(o.map((h) => [h.level, h.text, h.line])).toEqual([
      [1, "Title", 1],
      [2, "Sub", 4],
    ]);
  });

  it("a # inside a fenced code block is not a heading", () => {
    expect(extractOutline("```\n# fake\n```")).toEqual([]);
    expect(extractOutline("~~~\n# fake\n~~~")).toEqual([]);
    expect(extractOutline("    # indented code")).toEqual([]);
  });

  it("a heading inside a blockquote is part of the quote block, not the outline", () => {
    // the outline is block-level; markdown-it renders ># x as a heading inside
    // the quote, and quote blocks are navigated as a unit
    expect(extractOutline("> # quoted\n")).toEqual([]);
  });

  it("a table row beginning with # is not a heading", () => {
    expect(extractOutline("| a | b |\n| - | - |\n| # | x |")).toEqual([]);
  });

  it("footnote definitions never appear as headings", () => {
    expect(extractOutline("x[^a]\n\n[^a]: note").map((h) => h.text)).toEqual([]);
  });

  it("empty document => empty outline", () => {
    expect(extractOutline("")).toEqual([]);
    expect(extractOutline("\n\n\n")).toEqual([]);
  });

  it("duplicate headings get distinct anchors and keep their text", () => {
    const o = extractOutline("## Same\n\n## Same");
    expect(o.map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1"]);
    expect(o.every((h) => h.text === "Same")).toBe(true);
  });
});

describe("§7.4.2 parity — outline anchors === DOM anchors", () => {
  const SRC = [
    "# One",
    "",
    "para",
    "",
    "## Two `code`",
    "",
    "Setext",
    "------",
    "",
    "```",
    "# not a heading",
    "```",
    "",
    "### Three [link](http://x.dev)",
    "",
    "ref[^1]",
    "",
    "[^1]: a note",
  ].join("\n");

  it("the outline ids and the rendered heading ids are identical, in order", () => {
    const r = renderDoc(SRC, BASE);
    const domIds = r.blocks
      .filter((b) => b.type === "heading")
      .map((b) => b.anchorId);
    expect(domIds).toEqual(extractOutline(SRC).map((h) => h.anchorId));
    expect(domIds).toEqual(["mdh-0", "mdh-1", "mdh-2", "mdh-3"]);
  });

  it("the id inside the html matches the block anchorId", () => {
    const r = renderDoc(SRC, BASE);
    for (const b of r.blocks.filter((x) => x.type === "heading")) {
      expect(b.html).toContain(`id="${b.anchorId}"`);
    }
  });

  it("headings before / after a footnote block keep stable numbering", () => {
    const r = renderDoc("# A\n\nx[^1]\n\n# B\n\n[^1]: n", BASE);
    expect(r.outline.map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1"]);
    expect(r.blocks.filter((b) => b.type === "heading").map((b) => b.anchorId)).toEqual(["mdh-0", "mdh-1"]);
  });

  it("a virtual window still numbers anchors against the *whole* document", () => {
    const src = Array.from({ length: 40 }, (_, i) => `# H${i + 1}`).join("\n\n");
    const full = renderDoc(src, BASE).outline;
    const win = renderDoc(src, BASE, { fromLine: 15, toLine: 17, lineHeightPx: 20 });
    expect(full).toHaveLength(40);
    // headings inside the window carry the same ids as in the full render
    const inWin = win.blocks.filter((b) => b.type === "heading");
    expect(inWin.length).toBeGreaterThan(0);
    for (const b of inWin) {
      expect(full.some((h) => h.anchorId === b.anchorId && h.line === b.startLine)).toBe(true);
    }
    // and the windowed pass still publishes the complete outline (§7.4.2)
    expect(win.outline).toEqual(full);
  });

  it("outlineFromBlocks consumes the splitter directly (no second parse)", () => {
    expect(outlineFromBlocks(splitBlocks(SRC))).toEqual(extractOutline(SRC));
  });
});

describe("buildOutlineTree (FR-nav-01 nesting)", () => {
  const h = (level: number, text: string, line = 1): Heading => ({ level, text, line, anchorId: `mdh-${text}` });

  it("nests strictly by level", () => {
    const tree = buildOutlineTree([h(1, "a"), h(2, "b"), h(3, "c"), h(2, "d")]);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.children.map((n) => n.text)).toEqual(["b", "d"]);
    expect(tree[0]!.children[0]!.children.map((n) => n.text)).toEqual(["c"]);
  });

  it("several h1s are siblings", () => {
    expect(buildOutlineTree([h(1, "a"), h(1, "b")]).map((n) => n.text)).toEqual(["a", "b"]);
  });

  it("a level skip does not lose nodes", () => {
    const tree = buildOutlineTree([h(1, "a"), h(4, "d")]);
    expect(tree[0]!.children[0]!.text).toBe("d");
  });

  it("a document starting deep keeps the deep heading as a root", () => {
    expect(buildOutlineTree([h(3, "x"), h(1, "y")]).map((n) => n.text)).toEqual(["x", "y"]);
  });

  it("an h1 after a deep chain closes back to the top level", () => {
    const tree = buildOutlineTree([h(1, "a"), h(2, "b"), h(3, "c"), h(1, "z")]);
    expect(tree.map((n) => n.text)).toEqual(["a", "z"]);
  });

  it("empty list => empty tree", () => {
    expect(buildOutlineTree([])).toEqual([]);
  });

  it("carries anchorId / line through for jumping", () => {
    const tree = buildOutlineTree(extractOutline("# a\n\n## b"));
    expect(tree[0]).toMatchObject({ anchorId: "mdh-0", line: 1, text: "a" });
    expect(tree[0]!.children[0]).toMatchObject({ anchorId: "mdh-1", line: 3, text: "b" });
  });
});

describe("headingAtLine (active-item highlight)", () => {
  const list = extractOutline("# a\n\ntext\n\n## b\n\nmore\n\n### c");

  it("null before the first heading", () => {
    expect(headingAtLine(list, 0)).toBeNull();
  });

  it("the heading itself when the line is its own", () => {
    expect(headingAtLine(list, 1)?.anchorId).toBe("mdh-0");
    expect(headingAtLine(list, 5)?.anchorId).toBe("mdh-1");
  });

  it("the nearest heading above a body line", () => {
    expect(headingAtLine(list, 3)?.anchorId).toBe("mdh-0");
    expect(headingAtLine(list, 7)?.anchorId).toBe("mdh-1");
    expect(headingAtLine(list, 999)?.anchorId).toBe("mdh-2");
  });

  it("empty outline => null", () => {
    expect(headingAtLine([], 5)).toBeNull();
  });
});
