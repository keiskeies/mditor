/**
 * M4 — block splitter + hash + block cache (design doc §7.4.1, FR-pv-05 basis).
 */
import { describe, expect, it, beforeEach } from "vitest";
import { splitBlocks, hashSrc, sameBlockContent, type BlockType } from "../src/preview/blocks";
import { BlockCache, CACHE_LIMIT } from "../src/preview/cache";

const lf = (s: string): string => s.replace(/\r\n/g, "\n");

function types(text: string): BlockType[] {
  return splitBlocks(lf(text)).map((b) => b.type);
}

function first(text: string): { type: BlockType; startLine: number; endLine: number; src: string } {
  const b = splitBlocks(lf(text))[0];
  if (!b) throw new Error("no blocks");
  return b;
}

describe("hashSrc", () => {
  it("is stable for identical input", () => {
    expect(hashSrc("hello world")).toBe(hashSrc("hello world"));
  });
  it("changes when a single char changes", () => {
    expect(hashSrc("hello world")).not.toBe(hashSrc("hello worlf"));
  });
  it("distinguishes equal-length different content", () => {
    expect(hashSrc("aaaa")).not.toBe(hashSrc("aaab"));
  });
  it("distinguishes different lengths even with the same hash core", () => {
    expect(hashSrc("x")).not.toBe(hashSrc("xx"));
  });
  it("is base36 and carries the length", () => {
    const h = hashSrc("abc");
    expect(h).toMatch(/^[0-9a-z]+:[0-9a-z]+$/);
    expect(h.split(":")[1]).toBe((3).toString(36));
  });
  it("handles the empty string", () => {
    expect(hashSrc("")).toBe("ztntfp:0");
  });
});

describe("splitBlocks — coverage of the block vocabulary", () => {
  it("empty doc -> no blocks", () => {
    expect(splitBlocks("")).toEqual([]);
  });

  it("single paragraph spans its lines", () => {
    const b = first("one\ntwo\nthree");
    expect(b.type).toBe("paragraph");
    expect(b.startLine).toBe(1);
    expect(b.endLine).toBe(3);
  });

  it("ATX headings H1..H6 are separate one-line blocks", () => {
    const src = ["# a", "## b", "### c", "#### d", "##### e", "###### f"].join("\n");
    const bs = splitBlocks(src);
    expect(bs).toHaveLength(6);
    expect(bs.every((b) => b.type === "heading")).toBe(true);
    expect(bs.map((b) => b.startLine)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("heading with trailing hashes is one heading block", () => {
    expect(first("# Title #").type).toBe("heading");
  });

  it("setext H1 (=== underline) is one heading block of 2 lines", () => {
    const b = first("Title\n===");
    expect(b.type).toBe("heading");
    expect(b.endLine).toBe(2);
  });

  it("setext H2 (--- underline) is a heading, not an hr", () => {
    const b = first("Title\n---");
    expect(b.type).toBe("heading");
    expect(b.endLine).toBe(2);
  });

  it("hr variants (* * *, ---, ___)", () => {
    expect(types("---")).toEqual(["hr"]);
    expect(types("***")).toEqual(["hr"]);
    expect(types("* * *")).toEqual(["hr"]);
    expect(types("___")).toEqual(["hr"]);
  });

  it("fenced code with info string, and inner blank lines stay inside", () => {
    const b = first("```js\nconst a = 1;\n\nconst b = 2;\n```");
    expect(b.type).toBe("code");
    expect(b.endLine).toBe(5);
  });

  it("tilde fences close on matching length", () => {
    const b = first("~~~\na\n~~~");
    expect(b.type).toBe("code");
    expect(b.endLine).toBe(3);
  });

  it("unclosed fence runs to end of doc", () => {
    const b = first("```\na\nb");
    expect(b.type).toBe("code");
    expect(b.endLine).toBe(3);
  });

  it("code fence inside a paragraph terminates the paragraph", () => {
    const t = types("text\n```\ncode\n```");
    expect(t).toEqual(["paragraph", "code"]);
  });

  it("blockquote keeps lazy continuation lines", () => {
    const b = first("> quoted\nstill quoted");
    expect(b.type).toBe("quote");
    expect(b.endLine).toBe(2);
  });

  it("blockquote stops at a blank line", () => {
    const t = types("> one\n\n> two");
    expect(t).toEqual(["quote", "blank", "quote"]);
  });

  it("nested + unordered + task items are ONE list block", () => {
    const b = first("- a\n  - b\n- [ ] task\n- [x] done");
    expect(b.type).toBe("list");
    expect(b.endLine).toBe(4);
  });

  it("loose list (blank line + next item) stays one block", () => {
    const b = first("- one\n\n- two");
    expect(b.type).toBe("list");
    expect(b.endLine).toBe(3);
  });

  it("ordered lists (1. and 1))", () => {
    expect(first("1. a\n2. b").type).toBe("list");
    expect(first("1) a\n2) b").type).toBe("list");
  });

  it("list followed by a heading ends at the blank line", () => {
    const t = types("- a\n\n# H");
    expect(t).toEqual(["list", "blank", "heading"]);
  });

  it("table block = header + separator + body rows", () => {
    const b = first("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(b.type).toBe("table");
    expect(b.endLine).toBe(3);
  });

  it("table with alignment markers", () => {
    expect(first("| a | b |\n|:---|---:|\n| 1 | 2 |").type).toBe("table");
  });

  it("paragraph containing a pipe is NOT a table when no separator follows", () => {
    const t = types("a | b\nc | d");
    expect(t).toEqual(["paragraph"]);
  });

  it("html block runs to the blank line", () => {
    const b = first("<div>\n  <p>x</p>\n</div>");
    expect(b.type).toBe("html");
    expect(b.endLine).toBe(3);
  });

  it("$$ math block is its own unit", () => {
    const b = first("$$\n\\int_0^1 x dx\n$$");
    expect(b.type).toBe("math");
    expect(b.endLine).toBe(3);
  });

  it("single-line $$x$$ math block", () => {
    const b = first("$$x^2$$");
    expect(b.type).toBe("math");
    expect(b.endLine).toBe(1);
  });

  // Regression (found in the packaged exe, not in jsdom): the closing `$$` of a
  // one-line block sits on the opening line, and the multi-line scan started at
  // i+1, so it treated the block as unclosed and consumed the whole rest of the
  // document. Footnotes, the tail paragraph and images simply vanished.
  it("single-line $$x$$ does not swallow the rest of the document", () => {
    const src = "$$e^{i\\pi}+1=0$$\n\n最后一段。\n\n![img](a.png)";
    const bs = splitBlocks(lf(src));
    expect(bs.map((b) => b.type)).toEqual(["math", "blank", "paragraph", "blank", "paragraph"]);
    expect(bs.find((b) => b.type === "paragraph")!.src).toBe("最后一段。");
    // the math block is exactly its own line
    const math = bs.find((b) => b.type === "math")!;
    expect([math.startLine, math.endLine]).toEqual([1, 1]);
  });

  it("unclosed $$ still runs to end of document (like an unclosed fence)", () => {
    const bs = splitBlocks(lf("$$\nx\n\nmore"));
    expect(bs.map((b) => b.type)).toEqual(["math"]);
    expect(bs[0]!.endLine).toBe(4);
  });

  it("$$x$$ inside a paragraph still terminates the paragraph", () => {
    expect(types("p\n$$x$$")).toEqual(["paragraph", "math"]);
  });

  it("footnote definition + indented continuation", () => {
    const b = first("[^1]: the note\n    continued");
    expect(b.type).toBe("fndef");
    expect(b.endLine).toBe(2);
  });

  it("blank runs collapse to one blank block", () => {
    const b = first("\n\n\n");
    expect(b.type).toBe("blank");
    // 3 newlines = 4 empty lines, and every line must belong to a block
    expect(b.endLine).toBe(4);
  });

  it("paragraph terminates at a heading / hr / quote / list", () => {
    expect(types("p\n# h")).toEqual(["paragraph", "heading"]);
    expect(types("p\n\n---")).toEqual(["paragraph", "blank", "hr"]);
    expect(types("p\n> q")).toEqual(["paragraph", "quote"]);
    expect(types("p\n- l")).toEqual(["paragraph", "list"]);
    expect(types("p\n$$")).toEqual(["paragraph", "math"]);
    expect(types("p\n[^1]: n")).toEqual(["paragraph", "fndef"]);
  });

  it("CommonMark: paragraph + --- IS a setext heading (matches markdown-it)", () => {
    expect(types("p\n---")).toEqual(["heading"]);
    expect(types("p\n===")).toEqual(["heading"]);
  });
});

describe("splitBlocks — invariants", () => {
  const docs: [string, string][] = [
    ["mixed", "# T\n\ntext\n\n- a\n- b\n\n| x |\n|---|\n| 1 |\n\n```js\ncode\n```\n\n> q\n\n---\n\n$$\nx\n$$"],
    ["oneline-math", "# T\n\n$$e^{i\\pi}+1=0$$\n\n[^1] note\n\nlast para\n\n![i](a.png)\n\n[^1]: def"],
    ["loose", "para one\nstill one\n\n## H\n\n1. a\n\n2. b\n\n<div>\nhtml\n</div>"],
    ["edges", "\n\n\n# only heading\n"],
  ];

  for (const [name, src] of docs) {
    it(`${name}: every line belongs to exactly one block`, () => {
      const bs = splitBlocks(lf(src));
      const covered = new Set<number>();
      let prevEnd = 0;
      for (const b of bs) {
        expect(b.startLine).toBe(prevEnd + 1); // contiguous, ordered
        for (let l = b.startLine; l <= b.endLine; l++) {
          expect(covered.has(l)).toBe(false);
          covered.add(l);
        }
        prevEnd = b.endLine;
      }
      const lineCount = lf(src).split("\n").length;
      expect(covered.size).toBe(lineCount);
    });

    it(`${name}: block src reconstitutes the doc exactly`, () => {
      const bs = splitBlocks(lf(src));
      expect(bs.map((b) => b.src).join("\n")).toBe(lf(src));
    });

    it(`${name}: hash matches its own src`, () => {
      for (const b of splitBlocks(lf(src))) expect(b.hash).toBe(hashSrc(b.src));
    });
  }

  it("1-based lines are stable across CRLF input once normalized", () => {
    const a = splitBlocks(lf("# a\r\n\r\ntext"));
    const b = splitBlocks("# a\n\ntext");
    expect(a.map((x) => x.type)).toEqual(b.map((x) => x.type));
    expect(a.map((x) => x.hash)).toEqual(b.map((x) => x.hash));
  });
});

describe("splitBlocks — incremental behaviour (FR-pv-05 basis)", () => {
  const base = [
    "# Title",
    "",
    "The quick brown fox jumps over the lazy dog.",
    "",
    "- item one",
    "- item two",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "| a | b |",
    "| --- | --- |",
    "| 1 | 2 |",
  ].join("\n");

  it("editing one word dirties exactly one block", () => {
    const before = splitBlocks(base);
    const after = splitBlocks(base.replace("brown", "red"));
    expect(before).toHaveLength(after.length);
    const dirty = after.filter((b, i) => !sameBlockContent(b, before[i]!));
    expect(dirty).toHaveLength(1);
    expect(dirty[0]!.type).toBe("paragraph");
  });

  it("appending a paragraph dirties only the tail (and the blank separator)", () => {
    const before = splitBlocks(base);
    const after = splitBlocks(base + "\n\nNew tail paragraph.");
    const clean = after.filter((b, i) => before[i] && sameBlockContent(b, before[i]!));
    expect(clean.length).toBe(before.length);
    const extra = after.slice(before.length);
    expect(extra.map((b) => b.type)).toEqual(["blank", "paragraph"]);
  });

  it("deleting a block shrinks the list and keeps the rest identical", () => {
    const before = splitBlocks(base);
    const after = splitBlocks(base.replace(/- item one\n- item two\n\n/, ""));
    expect(after.length).toBeLessThan(before.length);
    const codeIdx = after.findIndex((b) => b.type === "code");
    const codeBefore = before.findIndex((b) => b.type === "code");
    expect(after[codeIdx]!.hash).toBe(before[codeBefore]!.hash);
  });
});

describe("BlockCache (LRU)", () => {
  let c: BlockCache<{ v: number }>;
  beforeEach(() => {
    c = new BlockCache<{ v: number }>(4);
  });

  it("get returns the stored entry", () => {
    c.set("a", { v: 1 });
    expect(c.get("a")).toEqual({ v: 1 });
    expect(c.has("a")).toBe(true);
  });

  it("has() does not mutate order but get() refreshes recency", () => {
    c.set("a", { v: 1 });
    c.set("b", { v: 2 });
    c.set("c", { v: 3 });
    c.set("d", { v: 4 });
    expect(c.get("a")).toEqual({ v: 1 }); // a becomes newest
    c.set("e", { v: 5 }); // evicts b (oldest)
    expect(c.has("b")).toBe(false);
    expect(c.has("a")).toBe(true);
  });

  it("evicts the least recently used entry beyond capacity", () => {
    for (let i = 0; i < 6; i++) c.set("k" + i, { v: i });
    expect(c.size()).toBe(4);
    expect(c.has("k0")).toBe(false);
    expect(c.has("k1")).toBe(false);
    expect(c.has("k5")).toBe(true);
  });

  it("re-setting an existing key updates and refreshes it", () => {
    c.set("a", { v: 1 });
    c.set("b", { v: 2 });
    c.set("c", { v: 3 });
    c.set("d", { v: 4 });
    c.set("a", { v: 9 });
    c.set("e", { v: 5 });
    expect(c.get("a")).toEqual({ v: 9 });
    expect(c.has("b")).toBe(false);
  });

  it("clear empties the cache", () => {
    c.set("a", { v: 1 });
    c.clear();
    expect(c.size()).toBe(0);
    expect(c.get("a")).toBeUndefined();
  });

  it("default capacity is the design-doc limit (400)", () => {
    expect(CACHE_LIMIT).toBe(400);
    const d = new BlockCache<{ v: number }>();
    for (let i = 0; i < CACHE_LIMIT + 5; i++) d.set("k" + i, { v: i });
    expect(d.size()).toBe(CACHE_LIMIT);
    expect(d.has("k0")).toBe(false);
    expect(d.has("k" + (CACHE_LIMIT + 4))).toBe(true);
  });
});
