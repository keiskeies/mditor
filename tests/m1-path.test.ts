import { describe, it, expect } from "vitest";
import { basename, dirname, extname, joinPath, isMarkdownPath, displayPath, normKey, prettyName } from "../src/fs/pathUtil";
import { fuzzyMatch, fuzzyFilter } from "../src/fs/fuzzy";

describe("pathUtil", () => {
  it("basename/dirname/extname across separators", () => {
    expect(basename("C:\\a\\b\\README.md")).toBe("README.md");
    expect(basename("/a/b/c.txt")).toBe("c.txt");
    expect(dirname("C:\\a\\b\\c.md")).toBe("C:\\a\\b");
    expect(dirname("/a/b.md")).toBe("/a");
    expect(extname("x.MD")).toBe("md");
    expect(extname("noext")).toBe("");
    expect(extname(".hidden")).toBe("");
  });
  it("joinPath preserves separator style", () => {
    expect(joinPath("C:\\root", "sub/a.md")).toBe("C:\\root\\sub/a.md");
    expect(joinPath("/root/", "a.md")).toBe("/root/a.md");
  });
  it("markdown ext filter respects settings", () => {
    expect(isMarkdownPath("a.md", ["md", "txt"])).toBe(true);
    expect(isMarkdownPath("a.png", ["md", "txt"])).toBe(false);
    expect(isMarkdownPath("a.MD", ["md"])).toBe(true);
  });
  it("displayPath truncates head preserving tail", () => {
    const d = displayPath("C:\\Users\\someone\\documents\\notes\\longlonglong\\file.md", 30);
    expect(d.length).toBeLessThanOrEqual(31);
    expect(d.endsWith("file.md")).toBe(true);
    expect(d.startsWith("…")).toBe(true);
  });
  it("normKey case-insensitive on windows", () => {
    expect(normKey("C:\\A\\B\\", "windows")).toBe("c:/a/b");
    expect(normKey("/A/B", "linux")).toBe("/A/B");
  });
  it("prettyName keeps untitled names", () => {
    expect(prettyName("C:/x/untitled3")).toBe("untitled3");
    expect(prettyName("C:/x/a.md")).toBe("a.md");
  });
});

describe("fuzzy", () => {
  it("subsequence required", () => {
    expect(fuzzyMatch("xyz", "abc")).toBeNull();
    expect(fuzzyMatch("", "abc")).toEqual({ score: 0, indices: [] });
  });
  it("matches and returns indices in order", () => {
    const m = fuzzyMatch("rde", "README.md");
    expect(m).not.toBeNull();
    const idx = m!.indices;
    for (let i = 1; i < idx.length; i++) expect(idx[i]!).toBeGreaterThan(idx[i - 1]!);
    const letters = idx.map((i) => "README.md"[i]);
    expect(letters.join("").toLowerCase()).toBe("rde");
  });
  it("word boundary scores higher than mid-word", () => {
    const boundary = fuzzyMatch("md", "my-doc.md")!;
    const mid = fuzzyMatch("md", "comdty")!;
    expect(boundary.score).toBeGreaterThan(mid.score);
  });
  it("contiguous scores higher than scattered", () => {
    const cont = fuzzyMatch("abc", "xxabc")!;
    const scat = fuzzyMatch("abc", "axbxc")!;
    expect(cont.score).toBeGreaterThan(scat.score);
  });
  it("case-insensitive", () => {
    expect(fuzzyMatch("README", "readme.md")).not.toBeNull();
    expect(fuzzyMatch("readme", "README.MD")).not.toBeNull();
  });
  it("filter sorts by score and applies limit", () => {
    const items = ["docs/markdown-guide.md", "md-notes.md", "readme.md", "src/mditor.ts", "misc.md"];
    const res = fuzzyFilter("md", items, (s) => s, 3);
    expect(res.length).toBe(3);
    for (let i = 1; i < res.length; i++) expect(res[i - 1]!.match.score).toBeGreaterThanOrEqual(res[i]!.match.score);
    expect(res.map((r) => r.item)).toContain("md-notes.md");
  });
  it("path separator is a word boundary bonus source", () => {
    const m1 = fuzzyMatch("ph", "docs/photography.md")!;
    const m2 = fuzzyMatch("ph", "eph.md")!;
    expect(m1.score).toBeGreaterThan(m2.score);
  });
});
