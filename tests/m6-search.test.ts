/**
 * M6 gate tests: workspace-search pure layer (design doc §9 「Rust search
 * 测试」 companion — the TS reference twin of src-tauri/src/commands/search.rs)
 * plus UTF-16/char helpers and glob filters.
 */
import { describe, expect, it } from "vitest";
import { basename, buildGlobSet, compileGlob, globAllows, splitGlobs } from "../src/search/glob.js";
import { charLength, charToUtf16, sliceChars, utf16ToChar } from "../src/search/utf16.js";
import {
  IGNORE_DIRS,
  PREVIEW_MAX_CHARS,
  previewWindow,
  relIgnored,
  scanFiles,
  scanText,
  type VFile,
} from "../src/search/scanFiles.js";
import type { FindFlags } from "../src/search/matchAll.js";

const F = (o: Partial<FindFlags> = {}): FindFlags => ({
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  ...o,
});

describe("splitGlobs", () => {
  it("splits on spaces, commas, tabs and newlines", () => {
    expect(splitGlobs("*.md, *.txt\tfoo\nbar")).toEqual(["*.md", "*.txt", "foo", "bar"]);
  });
  it("drops empty fragments", () => {
    expect(splitGlobs("  ,,  \t ")).toEqual([]);
  });
});

describe("compileGlob / globAllows", () => {
  it("* stays inside a segment, ** crosses segments", () => {
    const inc = buildGlobSet("*.md");
    expect(globAllows(inc, [], "readme.md")).toBe(true);
    expect(globAllows(inc, [], "docs/readme.md")).toBe(true); // basename match
    expect(globAllows(inc, [], "docs/readme.txt")).toBe(false);
    const deep = buildGlobSet("docs/**/*.md");
    expect(globAllows(deep, [], "docs/a/b/c.md")).toBe(true);
    expect(globAllows(deep, [], "docs/c.md")).toBe(true); // `**/` = zero dirs
    expect(globAllows(deep, [], "src/c.md")).toBe(false);
  });
  it("? matches one non-separator char, case-insensitive", () => {
    const inc = buildGlobSet("a?c.md");
    expect(globAllows(inc, [], "Abc.md")).toBe(true);
    expect(globAllows(inc, [], "ac.md")).toBe(false);
    expect(globAllows(inc, [], "a/c.md")).toBe(false);
  });
  it("brace alternation and character class", () => {
    expect(globAllows(buildGlobSet("*.{md,txt}"), [], "a.txt")).toBe(true);
    expect(globAllows(buildGlobSet("*.{md,txt}"), [], "a.rs")).toBe(false);
    expect(globAllows(buildGlobSet("[ab]*.md"), [], "ax.md")).toBe(true);
    expect(globAllows(buildGlobSet("[!ab]*.md"), [], "ax.md")).toBe(false);
    expect(globAllows(buildGlobSet("[!ab]*.md"), [], "cx.md")).toBe(true);
  });
  it("empty include admits everything; exclude removes", () => {
    expect(globAllows([], [], "anything/at/all.md")).toBe(true);
    const exc = buildGlobSet("node_modules, *.tmp");
    expect(globAllows([], exc, "x/y.md")).toBe(true);
    expect(globAllows([], exc, "x/y.tmp")).toBe(false);
    expect(globAllows([], exc, "a/node_modules/b.md")).toBe(true); // basename rule; IGNORE_DIRS handles dirs
  });
  it("windows separators in patterns are normalized", () => {
    expect(globAllows(buildGlobSet("docs\\*.md"), [], "docs/a.md")).toBe(true);
  });
  it("leading ./ is normalized", () => {
    expect(compileGlob("./x.md")?.source).toBe("^x\\.md$");
  });
  it("invalid pattern compiles to null and is skipped by buildGlobSet", () => {
    expect(compileGlob("[unclosed")).toBeNull();
    const set = buildGlobSet("*[bad, *.md");
    expect(set.length).toBe(1); // only the valid one survived
    expect(globAllows(set, [], "a.md")).toBe(true);
    expect(buildGlobSet("[bad *.md").length).toBe(1); // `[bad` skipped, `*.md` kept
    expect(globAllows(buildGlobSet("[bad *.md"), [], "x.md")).toBe(true);
    expect(globAllows(buildGlobSet("[bad *.md"), [], "x.bad")).toBe(false);
  });
  it("basename helper", () => {
    expect(basename("a/b/c.md")).toBe("c.md");
    expect(basename("c.md")).toBe("c.md");
  });
});

describe("utf16 <-> char helpers", () => {
  it("BMP coordinates coincide", () => {
    const s = "中文 abc"; // 6 characters (7 UTF-16 units, all BMP)
    expect(charLength(s)).toBe(6);
    expect(utf16ToChar(s, 3)).toBe(3);
    expect(charToUtf16(s, 6)).toBe(s.length);
    expect(charToUtf16(s, 99)).toBe(s.length);
  });
  it("astral pairs count as one char but two code units", () => {
    const s = "😀😀x"; // 4 + 1 code units
    expect(s.length).toBe(5);
    expect(charLength(s)).toBe(3);
    expect(utf16ToChar(s, 4)).toBe(2);
    expect(charToUtf16(s, 2)).toBe(4);
    expect(charToUtf16(s, 99)).toBe(5);
    expect(sliceChars(s, 1, 2)).toBe("😀");
    expect(sliceChars(s, 0, 3)).toBe(s);
  });
  it("empty string and zero/negative index", () => {
    expect(charLength("")).toBe(0);
    expect(charToUtf16("abc", 0)).toBe(0);
    expect(charToUtf16("abc", -3)).toBe(0);
  });
});

describe("previewWindow (240-char centered window)", () => {
  it("short lines pass through untouched", () => {
    const r = previewWindow("hello world", 6, 5);
    expect(r.preview).toBe("hello world");
    expect(r.matchStart).toBe(6);
  });
  it("long lines are cut around the match", () => {
    const line = "x".repeat(500);
    const r = previewWindow(line, 300, 3);
    expect(r.preview.length).toBe(PREVIEW_MAX_CHARS);
    expect(r.matchStart).toBeGreaterThan(0);
    expect(r.preview.slice(r.matchStart, r.matchStart + 3)).toBe("xxx");
  });
  it("match near the start keeps the window anchored left", () => {
    const line = "y".repeat(500);
    const r = previewWindow(line, 2, 3);
    expect(r.preview.length).toBe(PREVIEW_MAX_CHARS);
    expect(r.matchStart).toBe(2);
  });
  it("match near the end shifts the window left by exactly the deficit", () => {
    const line = "z".repeat(500);
    const r = previewWindow(line, 498, 2);
    expect(r.preview.length).toBe(PREVIEW_MAX_CHARS);
    expect(r.preview.slice(r.matchStart, r.matchStart + 2)).toBe("zz");
    expect(r.matchStart).toBe(238); // 240 window, match ends at window end
  });
  it("counts chars, not code units", () => {
    const line = "😀".repeat(300);
    const r = previewWindow(line, 299, 1);
    expect([...r.preview].length).toBe(PREVIEW_MAX_CHARS);
  });
});

describe("IGNORE_DIRS / relIgnored", () => {
  it("any path segment in the set prunes the file", () => {
    expect(relIgnored("node_modules/x.md")).toBe(true);
    expect(relIgnored("docs/.git/x.md")).toBe(true);
    expect(relIgnored("src/app.md")).toBe(false);
    expect(IGNORE_DIRS.has("target")).toBe(true);
  });
});

describe("scanText — per-line parity with the Rust scanner", () => {
  it("reports 1-based line and 0-based char column", () => {
    const r = scanText("a.md", "alpha\nbeta gamma\ndelta beta", "beta", F(), 100, 0);
    expect(r.hits).toEqual([
      { file: "a.md", line: 2, col: 0, preview: "beta gamma", matchStart: 0, matchLen: 4 },
      { file: "a.md", line: 3, col: 6, preview: "delta beta", matchStart: 6, matchLen: 4 },
    ]);
  });
  it("columns are chars across astral pairs (4 code units before `cat`, 3 chars)", () => {
    const r = scanText("a.md", "😀😀 cat", "cat", F(), 100, 0);
    expect(r.hits[0]!.col).toBe(3); // 2 emoji + 1 space = 3 chars
    expect(r.hits[0]!.matchStart).toBe(3);
    // offsets are CHAR units: the renderer must slice in char space too
    const h = r.hits[0]!;
    expect(sliceChars(h.preview, h.matchStart, h.matchStart + h.matchLen)).toBe("cat");
  });
  it("crlf files: trailing \\r never leaks into the preview", () => {
    const r = scanText("a.md", "one\r\ntwo", "one", F(), 100, 0);
    expect(r.hits[0]!.preview).toBe("one");
  });
  it("case-sensitive flag narrows matches", () => {
    expect(scanText("a.md", "Cat cat", "cat", F({ caseSensitive: true }), 100, 0).hits.length).toBe(1);
    expect(scanText("a.md", "Cat cat", "cat", F(), 100, 0).hits.length).toBe(2);
  });
  it("whole word uses the same boundary rule", () => {
    expect(scanText("a.md", "cat concat cat", "cat", F({ wholeWord: true }), 100, 0).hits.length).toBe(2);
    expect(scanText("a.md", "中文中", "中", F({ wholeWord: true }), 100, 0).hits.length).toBe(0);
  });
  it("regex mode with groups; invalid regex reports an error", () => {
    const ok = scanText("a.md", "x1 y2", "[a-z]\\d", F({ regex: true }), 100, 0);
    expect(ok.hits.map((h) => h.col)).toEqual([0, 3]);
    const bad = scanText("a.md", "x", "(", F({ regex: true }), 100, 0);
    expect(bad.error).toContain("Invalid regular expression");
    expect(bad.hits).toEqual([]);
  });
  it("^ and $ anchor per line (matches the per-line scan)", () => {
    const r = scanText("a.md", "one\ntwo", "^two", F({ regex: true }), 100, 0);
    expect(r.hits[0]!.line).toBe(2);
  });
  it("multi-file maxHits honours the running count and flags truncation", () => {
    const first = scanText("a.md", "x\nx\nx", "x", F(), 2, 0);
    expect(first.hits.length).toBe(2);
    const second = scanText("b.md", "x", "x", F(), 2, 2);
    expect(second.hits).toEqual([]);
    expect(second.truncated).toBe(true);
  });
});

describe("scanFiles — dir walking over virtual files", () => {
  const files: VFile[] = [
    { rel: "docs/a.md", text: "# Title\nfoo bar\n" },
    { rel: "docs/b.txt", text: "foo baz\n" },
    { rel: "node_modules/junk.md", text: "foo\n" },
    { rel: "docs/sub/c.md", text: "no match here\n" },
  ];

  it("respects include and exclude globs", () => {
    const r = scanFiles(files, { query: "foo", flags: F(), include: "*.md" });
    expect(r.hits.map((h) => h.file)).toEqual(["docs/a.md"]); // node_modules pruned
    const r2 = scanFiles(files, { query: "foo", flags: F(), exclude: "docs/*" });
    expect(r2.hits).toEqual([]);
  });
  it("skips ignored dirs and counts only scanned files", () => {
    const r = scanFiles(files, { query: "foo", flags: F() });
    expect(r.filesScanned).toBe(3);
    expect(r.hits.length).toBe(2);
  });
  it("cancels via onFile=false and reports cancelled", () => {
    const r = scanFiles(files, { query: "foo", flags: F(), onFile: () => false });
    expect(r.cancelled).toBe(true);
    expect(r.hits).toEqual([]);
  });
  it("maxHits caps with truncated", () => {
    const big: VFile[] = [{ rel: "x.md", text: "a\na\na\na" }];
    const r = scanFiles(big, { query: "a", flags: F(), maxHits: 2 });
    expect(r.hits.length).toBe(2);
    expect(r.truncated).toBe(true);
  });
  it("invalid regex surfaces without scanning hits", () => {
    const r = scanFiles(files, { query: "[", flags: F({ regex: true }) });
    expect(r.error).toContain("Invalid regular expression");
  });
  it("empty query yields nothing rather than matching everywhere", () => {
    const r = scanFiles(files, { query: "", flags: F() });
    expect(r.hits).toEqual([]);
  });
});
