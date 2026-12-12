/**
 * 「纯文本编辑」language resolution (src/editor/language.ts).
 *
 * This pins the 2026-12-09 regression the §5.2.3 layout probe caught: the
 * async native-language loader consults `@codemirror/language-data`, whose
 * tables ship a plain-CommonMark "Markdown" description matching every `*.md`
 * file. Loading it into the doc-surface compartment replaced the product's own
 * GFM `markdownSurface()` (tables + md formatting keymap + fenced-info
 * completion) with a parser that has no GFM Table node — so live mode silently
 * lost its table alignment decoration for every on-disk Markdown file. jsdom
 * unit tests never saw it (they don't attach views / run `applyLanguage`);
 * only the real-Chromium probe measured the missing `md-live-table` lines.
 *
 * The contract: `languageForPath` must resolve `*.md`/`*.markdown` to *null* —
 * the kernel owns Markdown, the loader never displaces it. Other known
 * syntaxes still resolve, so `.js` → JavaScript keeps working.
 */
import { describe, it, expect } from "vitest";
import { languageForPath, languageNameForPath } from "../src/editor/language.js";

describe("languageForPath resolver (「纯文本编辑」)", () => {
  it("a Markdown path never resolves through the data table — the kernel owns Markdown", () => {
    for (const p of ["/Root/welcome.md", "/Root/README.md", "/Root/a.MD"]) {
      expect(languageForPath(p), `${p} must not load the data table's Markdown`).toBeNull();
    }
    // un-suffixed dotted names the tables know do resolve — but never to Markdown
    expect(languageForPath("/Root/Dockerfile")?.name).toBe("Dockerfile");
  });

  it("known non-Markdown syntaxes still resolve so the async loader works", () => {
    expect(languageForPath("/a.js")?.name).toBe("JavaScript");
    expect(languageForPath("/a.json")?.name).toBe("JSON");
    expect(languageForPath("/a.py")?.name).toBe("Python");
  });

  it("unknown extensions resolve to null → plain text", () => {
    expect(languageForPath("/a.xyzxy")).toBeNull();
    expect(languageForPath("/noext")).toBeNull();
  });
});

describe("languageNameForPath (statusbar 语言 cell)", () => {
  it("a Markdown path (or untitled) reads Markdown through the product verdict, not the table", () => {
    expect(languageNameForPath("/Root/a.md", ["md"])).toBe("Markdown");
    expect(languageNameForPath(null, ["md"])).toBe("Markdown");
  });
  it("a known non-Markdown file reads its language name", () => {
    expect(languageNameForPath("/Root/app.js", ["md"])).toBe("JavaScript");
  });
  it("an unknown file reads null → 纯文本", () => {
    expect(languageNameForPath("/Root/a.xyzxy", ["md"])).toBeNull();
  });
});
