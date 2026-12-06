/**
 * M6 gate tests: 「matchAll/repl 单测」 (design doc §9).
 * Pure engine semantics for in-document find/replace (FR-search-01/02).
 */
import { describe, expect, it } from "vitest";
import {
  activeIndex,
  boundaryOk,
  buildRegExp,
  computeReplaceAll,
  computeReplaceOne,
  escapeRegExp,
  expandReplacement,
  isWordChar,
  matchAll,
  nextIndex,
  nthMatch,
  prevIndex,
  DEFAULT_CAP,
  type FindFlags,
} from "../src/search/matchAll.js";

const F = (o: Partial<FindFlags> = {}): FindFlags => ({
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  ...o,
});

const exec = (re: RegExp, s: string): RegExpExecArray => {
  const m = re.exec(s);
  if (!m) throw new Error(`no match for ${re} in ${s}`);
  return m;
};

describe("matchAll — literal mode", () => {
  it("empty pattern never matches and never errors", () => {
    const r = matchAll("hello", "", F());
    expect(r.spans).toEqual([]);
    expect(r.error).toBeUndefined();
    expect(r.total).toBe(0);
  });

  it("finds basic occurrences", () => {
    const r = matchAll("foo bar foo", "foo", F());
    expect(r.spans).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
    ]);
  });

  it("case-insensitive by default", () => {
    const r = matchAll("Foo fOO foo", "foo", F());
    expect(r.total).toBe(3);
  });

  it("caseSensitive:true narrows", () => {
    const r = matchAll("Foo foo FOO", "foo", F({ caseSensitive: true }));
    expect(r.spans).toEqual([{ start: 4, end: 7 }]);
  });

  it("metacharacters are literal in literal mode", () => {
    const r = matchAll("a.c abc", "a.c", F());
    expect(r.spans).toEqual([{ start: 0, end: 3 }]);
    const r2 = matchAll("(parens) x(1)", "(parens)", F());
    expect(r2.spans).toEqual([{ start: 0, end: 8 }]);
  });

  it("escapeRegExp output is safe to embed", () => {
    expect(escapeRegExp("a.*+?^${}()|[]\\")).toBe("a\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\");
  });

  it("matches across lines in a multiline document", () => {
    const doc = "one\ntwo three\nfour two";
    const r = matchAll(doc, "two", F());
    expect(r.spans.map((s) => doc.slice(s.start, s.end))).toEqual(["two", "two"]);
    expect(r.spans[1]!.start).toBe(19);
  });

  it("non-overlapping left-to-right scan (aaa in aaaaa)", () => {
    const r = matchAll("aaaaa", "aaa", F());
    expect(r.spans).toEqual([{ start: 0, end: 3 }]);
  });

  it("empty document yields no matches", () => {
    expect(matchAll("", "x", F()).spans).toEqual([]);
  });

  it("UTF-16 code-unit offsets (emoji surrogates)", () => {
    const doc = "a😀bb"; // 😀 = 2 code units
    const r = matchAll(doc, "b", F());
    expect(r.spans).toEqual([
      { start: 3, end: 4 },
      { start: 4, end: 5 },
    ]);
  });

  it("CJK text finds every occurrence without whole-word", () => {
    const r = matchAll("中文中 中", "中", F());
    expect(r.total).toBe(3);
  });
});

describe("matchAll — regex mode", () => {
  it("invalid regex yields an error and no spans", () => {
    const r = matchAll("x", "([", F({ regex: true }));
    expect(r.error).toContain("Invalid regular expression");
    expect(r.spans).toEqual([]);
  });

  it("basic regex with classes and alternation", () => {
    const r = matchAll("a1 b2 c3", "[a-c]\\d", F({ regex: true }));
    expect(r.spans.map((s) => s.start)).toEqual([0, 3, 6]);
  });

  it("dot does not cross a newline (no /s)", () => {
    const r = matchAll("ab\ncd", "b.c", F({ regex: true }));
    expect(r.spans).toEqual([]);
  });

  it("^ and $ anchor per line (gm), while dot stays line-local", () => {
    const doc = "line1\nline2\n";
    const startAnchor = matchAll(doc, "^line2", F({ regex: true }));
    expect(startAnchor.spans).toEqual([{ start: 6, end: 11 }]); // line 2 start
    const endAnchor = matchAll(doc, "line1$", F({ regex: true }));
    expect(endAnchor.spans).toEqual([{ start: 0, end: 5 }]);
    expect(matchAll(doc, "e1.l", F({ regex: true })).spans).toEqual([]); // dot ≠ newline
  });

  it("case-insensitive regex mode", () => {
    const r = matchAll("FOO foo", "f.o", F({ regex: true }));
    expect(r.total).toBe(2);
  });

  it("zero-length matches are skipped without looping", () => {
    const r = matchAll("axb", "x*", F({ regex: true }));
    expect(r.spans).toEqual([{ start: 1, end: 2 }]);
  });

  it("dollar sign usable as literal inside regex (escaped)", () => {
    const r = matchAll("cost $5", "\\$\\d", F({ regex: true }));
    expect(r.spans).toEqual([{ start: 5, end: 7 }]);
  });

  it("buildRegExp returns null for invalid, RegExp for valid", () => {
    expect(buildRegExp("[", F({ regex: true }))).toBeNull();
    expect(buildRegExp("ok", F({ regex: true }))).toBeInstanceOf(RegExp);
  });
});

describe("matchAll — whole word (Unicode boundary post-filter)", () => {
  it("ASCII: cat excludes concat but keeps cat. and -cat-", () => {
    const doc = "cat concat. cat. -cat- Cat?";
    const r = matchAll(doc, "cat", F({ wholeWord: true }));
    expect(r.spans.map((s) => doc.slice(s.start, s.end))).toEqual(["cat", "cat", "cat", "Cat"]);
  });

  it("CJK: 「中」 inside 「中文」 is not a whole word", () => {
    expect(matchAll("中文中", "中", F({ wholeWord: true })).spans).toEqual([]);
    const r = matchAll("说 中 文", "中", F({ wholeWord: true }));
    expect(r.spans).toEqual([{ start: 2, end: 3 }]);
  });

  it("underscore is a word char (snake_case excluded)", () => {
    expect(matchAll("my_cat cat", "cat", F({ wholeWord: true })).spans).toEqual([{ start: 7, end: 10 }]);
  });

  it("digits glue: v2 excludes 12v21 style neighbors", () => {
    expect(matchAll("1cat2 cat", "cat", F({ wholeWord: true })).spans).toEqual([{ start: 6, end: 9 }]);
  });

  it("whole word combines with regex mode", () => {
    const doc = "foo1 foobar foo";
    const r = matchAll(doc, "foo", F({ regex: true, wholeWord: true }));
    expect(r.spans).toEqual([{ start: 12, end: 15 }]); // foo1 glued-1, foobar glued-b
  });

  it("boundaryOk + isWordChar primitives", () => {
    expect(isWordChar("中")).toBe(true);
    expect(isWordChar("_")).toBe(true);
    expect(isWordChar(" ")).toBe(false);
    expect(isWordChar(undefined)).toBe(false);
    expect(boundaryOk("a b", 2, 3)).toBe(true);
    expect(boundaryOk("ab", 1, 2)).toBe(false);
  });
});

describe("matchAll — cap / truncation", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`).join(" ");

  it("spans cap at the limit and truncated flips past it", () => {
    const r = matchAll(many(50), "x", F(), 10);
    expect(r.spans.length).toBe(10);
    expect(r.truncated).toBe(true);
  });

  it("exactly cap matches stay untruncated", () => {
    const r = matchAll(many(10), "x", F(), 10);
    expect(r.spans.length).toBe(10);
    expect(r.truncated).toBe(false);
    expect(r.total).toBe(10);
  });

  it("default cap is 10k (FR-search-04 alignment)", () => {
    expect(DEFAULT_CAP).toBe(10_000);
  });
});

describe("navigation indices", () => {
  const spans = [
    { start: 0, end: 3 },
    { start: 5, end: 8 },
    { start: 12, end: 14 },
  ];

  it("nextIndex before/at a span returns it", () => {
    expect(nextIndex(spans, 0)).toBe(0);
    expect(nextIndex(spans, 4)).toBe(1);
  });

  it("nextIndex past the end wraps to 0", () => {
    expect(nextIndex(spans, 999)).toBe(0);
  });

  it("nextIndex from inside a span goes to the next one", () => {
    // spans start at 0, 5, 12 — from pos 6 (inside span1) the next start>=6 is span2
    expect(nextIndex(spans, 6)).toBe(2);
    expect(nextIndex(spans, 7)).toBe(2);
    expect(nextIndex(spans, 5)).toBe(1); // exactly at a span start re-selects it
  });

  it("prevIndex before all wraps to the last", () => {
    expect(prevIndex(spans, -5)).toBe(2);
  });

  it("prevIndex at/after a span start returns it", () => {
    expect(prevIndex(spans, 5)).toBe(1);
    expect(prevIndex(spans, 13)).toBe(2);
  });

  it("empty list navigates nowhere (-1)", () => {
    expect(nextIndex([], 3)).toBe(-1);
    expect(prevIndex([], 3)).toBe(-1);
    expect(activeIndex([], 0)).toBe(-1);
  });

  it("activeIndex finds the span covering the caret (inclusive edges)", () => {
    expect(activeIndex(spans, 5)).toBe(1);
    expect(activeIndex(spans, 8)).toBe(1); // caret at span end
    expect(activeIndex(spans, 9)).toBe(-1);
  });
});

describe("expandReplacement — $ forms (FR-search-02 capture groups)", () => {
  it("literal mode: $ stays text", () => {
    expect(expandReplacement("$1-$&", exec(/x/, "x"), false)).toBe("$1-$&");
  });

  it("$& and $0 insert the whole match", () => {
    expect(expandReplacement("[$&][$0]", exec(/ab/, "ab"), true)).toBe("[ab][ab]");
  });

  it("$1..$9 insert groups", () => {
    const m = exec(/(\w+)@(\w+)/, "bob@site");
    expect(expandReplacement("$2 at $1", m, true)).toBe("site at bob");
  });

  it("$10 is a two-digit group number when group 10 exists", () => {
    const re = new RegExp(
      "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)",
      "g",
    );
    const m = exec(re, "abcdefghijk");
    expect(expandReplacement("$10$11", m, true)).toBe("jk");
    // without enough groups the digits stay literal
    const m2 = exec(/(a)(b)/, "ab");
    expect(expandReplacement("$10", m2, true)).toBe("$10");
  });

  it("unmatched optional group expands to empty", () => {
    const m = exec(/(a)?(b)/, "b");
    expect(expandReplacement("$1-$2", m, true)).toBe("-b");
  });

  it("$$ yields a literal $", () => {
    expect(expandReplacement("$${x}", exec(/x/, "x"), true)).toBe("$${x}".replace("$$", "$"));
  });

  it("$<name> uses named groups", () => {
    const m = exec(/(?<who>\w+)!(\w)/, "hi!A");
    expect(expandReplacement("<$<who>>", m, true)).toBe("<hi>");
  });

  it("malformed $ forms stay literal", () => {
    expect(expandReplacement("a$", exec(/a/, "a"), true)).toBe("a$");
    expect(expandReplacement("$a", exec(/a/, "a"), true)).toBe("$a");
    expect(expandReplacement("$<noclose", exec(/a/, "a"), true)).toBe("$<noclose");
  });
});

describe("computeReplaceAll", () => {
  it("literal replace-all produces one change per match", () => {
    const r = computeReplaceAll("aXbXc", "X", "Y", F());
    expect(r.count).toBe(2);
    expect(r.changes).toEqual([
      { from: 1, to: 2, insert: "Y" },
      { from: 3, to: 4, insert: "Y" },
    ]);
  });

  it("regex replace-all expands groups", () => {
    const r = computeReplaceAll("bob@x ann@y", "(\\w+)@(\\w)", "$2.$1", F({ regex: true }));
    expect(r.changes.map((c) => c.insert)).toEqual(["x.bob", "y.ann"]);
  });

  it("whole-word filter applies to replacement too", () => {
    const r = computeReplaceAll("cat concat", "cat", "dog", F({ wholeWord: true }));
    expect(r.changes).toEqual([{ from: 0, to: 3, insert: "dog" }]);
  });

  it("empty replacement deletes matches", () => {
    const r = computeReplaceAll("1-2-3", "-", "", F());
    expect(r.changes).toEqual([
      { from: 1, to: 2, insert: "" },
      { from: 3, to: 4, insert: "" },
    ]);
  });

  it("zero-length regex matches are never replaced", () => {
    const r = computeReplaceAll("abc", "x*", "-", F({ regex: true }));
    expect(r.count).toBe(0);
  });

  it("cap truncates with the flag (one cap-full batch)", () => {
    const doc = Array(50).fill("x").join(" ");
    const r = computeReplaceAll(doc, "x", "y", F(), 10);
    expect(r.changes.length).toBe(10);
    expect(r.truncated).toBe(true);
  });

  it("invalid regex returns error, no changes", () => {
    const r = computeReplaceAll("x", "(", "y", F({ regex: true }));
    expect(r.error).toContain("Invalid regular expression");
    expect(r.changes).toEqual([]);
  });

  it("empty pattern is a no-op", () => {
    expect(computeReplaceAll("abc", "", "z", F()).changes).toEqual([]);
  });

  it("changes stay in ascending, non-overlapping order", () => {
    const r = computeReplaceAll("aaaa", "aa", "b", F());
    expect(r.changes.map((c) => c.from)).toEqual([0, 2]);
  });

  it("$ forms are literal when regex mode is off", () => {
    const r = computeReplaceAll("axa", "x", "$1$", F());
    expect(r.changes[0]!.insert).toBe("$1$");
  });
});

describe("computeReplaceOne + nthMatch", () => {
  it("replaces the selected match index only", () => {
    const c = computeReplaceOne("foo foo foo", "foo", "qux", F(), 1);
    expect(c).toEqual({ from: 4, to: 7, insert: "qux" });
  });

  it("regex mode expands groups for that match", () => {
    const c = computeReplaceOne("a-1 b-2", "(\\w)-(\\d)", "$2$1", F({ regex: true }), 1);
    expect(c).toEqual({ from: 4, to: 7, insert: "2b" });
  });

  it("out-of-range index and empty pattern yield null", () => {
    expect(computeReplaceOne("x", "x", "y", F(), 5)).toBeNull();
    expect(computeReplaceOne("x", "", "y", F(), 0)).toBeNull();
    expect(computeReplaceOne("x", "(", "y", F({ regex: true }), 0)).toBeNull();
  });

  it("whole-word filtering shifts the indices consistently", () => {
    // "cat concat cat": whole-word matches are #0 (pos0) and #1 (pos11)
    const c = computeReplaceOne("cat concat cat", "cat", "dog", F({ wholeWord: true }), 1);
    expect(c).toEqual({ from: 11, to: 14, insert: "dog" });
  });

  it("nthMatch agrees with the filtered span list", () => {
    const re = buildRegExp("cat", F({ wholeWord: true }))!;
    const doc = "cat concat cat";
    expect(nthMatch(re, doc, 0, true)!.index).toBe(0);
    expect(nthMatch(re, doc, 1, true)!.index).toBe(11);
    expect(nthMatch(re, doc, 2, true)).toBeNull();
  });
});
