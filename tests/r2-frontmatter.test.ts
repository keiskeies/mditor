/**
 * R-04 unit tests — the frontmatter *splitting* rule (preview/blocks.ts).
 *
 * The rule (documented in blocks.ts#findFrontmatter):
 *   opener  = the very FIRST line, exactly `---` (trailing whitespace ok)
 *   closer  = any LATER line, exactly `---` or `...` (trailing whitespace ok)
 *   unclosed = NOT frontmatter — the document renders normally (never swallow)
 *
 * These pins also protect the two older contracts the rule must not break:
 * a bare `---` is still `hr` (m4-blocks) and `title: x` + `---` outside a
 * frontmatter range is still setext heading territory.
 */
import { describe, it, expect } from "vitest";

import { splitBlocks, findFrontmatter, findFrontmatterLines, countFrontmatterKeys } from "../src/preview/blocks.js";
import { stripFrontmatter } from "../src/fs/exportHtmlModel.js";

const types = (src: string): string[] => splitBlocks(src).map((b) => b.type);

describe("frontmatter detection (R-04)", () => {
  it("top `---` with a later `---` is one frontmatter block", () => {
    const blocks = splitBlocks("---\ntitle: x\ntags: [a]\n---\n\n# H\n");
    expect(blocks[0]!.type).toBe("frontmatter");
    expect(blocks[0]!.startLine).toBe(1);
    expect(blocks[0]!.endLine).toBe(4);
    expect(blocks[0]!.src).toBe("---\ntitle: x\ntags: [a]\n---");
  });

  it("`...` closes the block (YAML's second terminator)", () => {
    expect(types("---\ntitle: x\n...\n\n# H\n")).toEqual(["frontmatter", "blank", "heading", "blank"]);
  });

  it("the closer may sit directly on the next line: empty frontmatter", () => {
    const blocks = splitBlocks("---\n---\n\n# H\n");
    expect(blocks[0]!.type).toBe("frontmatter");
    expect(blocks[0]!.endLine).toBe(2);
    expect(countFrontmatterKeys(blocks[0]!.src.split("\n").slice(1, -1).join("\n"))).toBe(0);
  });

  it("the opener must be the FIRST line — a mid-document `---` stays hr", () => {
    // m4-blocks pins `p\n\n---` to ["paragraph","blank","hr"]; the frontmatter
    // rule must not touch it. (`t` + `---` on the next line is the *other* old
    // contract: setext promotion, also pinned there.)
    expect(types("p\n\n---\n\nt\n---")).toEqual(["paragraph", "blank", "hr", "blank", "heading"]);
  });

  it("a bare `---` document stays hr (no closer on a later line)", () => {
    // mirrors m4-blocks' `types("---") === ["hr"]` pin (the trailing-newline
    // variant just adds the usual trailing blank block)
    expect(types("---")).toEqual(["hr"]);
    expect(types("---\n")).toEqual(["hr", "blank"]);
    expect(findFrontmatter("---\n")).toBeNull();
  });

  it("unclosed fence is NOT frontmatter — never swallow the document", () => {
    const src = "---\ntitle: x\n\n# still renders\n\n- list\n";
    expect(findFrontmatter(src)).toBeNull();
    const t = types(src);
    expect(t).toContain("heading");
    expect(t).toContain("list");
    expect(t[0]).toBe("hr"); // the stray opener renders as the harmless <hr>
  });

  it("the closer cannot be the opener line itself (closer must be LATER)", () => {
    // a single `---` line cannot close itself
    expect(findFrontmatterLines(() => "---", 1)).toBeNull();
  });

  it("CRLF documents are detected (the CR rides in `\\s*$`)", () => {
    const blocks = splitBlocks("---\r\ntitle: x\r\n---\r\n\r\n# H\r\n");
    expect(blocks[0]!.type).toBe("frontmatter");
    expect(blocks[0]!.endLine).toBe(3);
  });

  it("trailing spaces around the fences are tolerated; an indented closer is not a closer", () => {
    expect(splitBlocks("--- \ntitle: x\n--- \n\n# H\n")[0]!.type).toBe("frontmatter");
    // leading spaces before the closing `---` = content, keep scanning; unclosed here
    expect(splitBlocks("---\n  ---\nbody\n")[0]!.type).toBe("hr");
  });

  it("`title: x` inside frontmatter is never a setext heading", () => {
    // pre-R-04 this source rendered a fake <h2>title: x</h2> + <hr>
    const t = types("---\ntitle: x\n---\n");
    expect(t).toEqual(["frontmatter", "blank"]);
  });
});

describe("top-level key counting (summary `{n}`)", () => {
  it("counts indent-0 `name:` mapping lines only", () => {
    const body = [
      "title: hello", // 1
      "# a comment: not a key", // 0
      "", // 0
      "tags:", // 1
      "  - one", // 0 (nested list item)
      "  - two", // 0
      "nested:", // 1
      "  inner: x", // 0 (indented)
      "  deep.inner: y", // 0 (indented)
      "draft: true", // 1
      "- top-level list item: no", // 0 (list marker, not a mapping key)
      "123: numeric-ish", // 0 (keys must start with an identifier char)
      "a.b-c_1: dotted", // 1
    ].join("\n");
    expect(countFrontmatterKeys(body)).toBe(5);
  });

  it("fences and blanks alone count zero", () => {
    expect(countFrontmatterKeys("")).toBe(0);
    expect(countFrontmatterKeys("\n\n# just a comment\n")).toBe(0);
  });
});

describe("findFrontmatter line ranges", () => {
  it("returns inclusive 0-based fences; null when absent", () => {
    expect(findFrontmatter("---\na: 1\n---\nrest")).toEqual({ startLine: 0, endLine: 2 });
    expect(findFrontmatter("# H\n---\n---")).toBeNull();
    expect(findFrontmatter("")).toBeNull();
  });

  it("the accessor core agrees with the text wrapper (editor pre-pass path)", () => {
    const lines = ["---", "a: 1", "..."];
    expect(findFrontmatterLines((i) => lines[i]!, lines.length)).toEqual({ startLine: 0, endLine: 2 });
  });
});

/**
 * 《03》§5.4 验收「导出 HTML 无 frontmatter 文本」. The exporter calls this
 * function, so the acceptance lives here rather than in a hand-written string —
 * and it must agree with the preview's split, not define a second rule: the same
 * `findFrontmatter` decides what is metadata on all three surfaces.
 */
describe("export strip (exportHtmlModel.stripFrontmatter)", () => {
  it("drops both fences and the body, keeping the rest byte-for-byte", () => {
    expect(stripFrontmatter("---\na: 1\n---\n\n# H\n")).toBe("\n# H\n");
  });

  it("the `...` closer strips the same range the preview boxes", () => {
    expect(stripFrontmatter("---\na: 1\n...\nbody\n")).toBe("body\n");
  });

  it("unclosed fences stay — never swallow a document on the way out", () => {
    const src = "---\na: 1\n\nstill prose\n";
    expect(stripFrontmatter(src)).toBe(src);
  });

  it("a mid-document `---` is prose: nothing is stripped", () => {
    const src = "# H\n\n---\n\ntitle: x\n";
    expect(stripFrontmatter(src)).toBe(src);
  });

  it("CRLF documents strip too (the CR rides in the line split)", () => {
    expect(stripFrontmatter("---\r\na: 1\r\n---\r\n\r\n# H\r\n")).toBe("\r\n# H\r\n");
  });

  it("a frontmatter-only document yields empty content, not the fences", () => {
    expect(stripFrontmatter("---\na: 1\n---\n")).toBe("");
  });

  it("the exporter actually routes the buffer through it before rendering", async () => {
    // The six cases above prove what a strip means; this proves the export path
    // uses it. Without this half, a refactor could drop the call and every
    // assertion above would stay green while the acceptance went false.
    const src = (await import("../src/fs/exportHtml.ts?raw")).default as string;
    expect(src).toContain("renderFullHtml(stripFrontmatter(text)");
    expect(src).toContain('from "./exportHtmlModel.js"');
  });
});
