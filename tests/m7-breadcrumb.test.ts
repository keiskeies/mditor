/**
 * FR-nav-02 面包屑 — pure model tests (design doc §4.2 状态栏 / §7.4.2 single truth).
 *
 * The point of these tests is that the breadcrumb is *derived from the outline*,
 * not from the caret and not from its own markdown parse: every assertion about
 * the chain is stated against the same list the Outline panel renders.
 */
import { describe, expect, it } from "vitest";
import {
  BREADCRUMB_MAX_CRUMBS,
  crumbTitle,
  headingCrumb,
  trimCrumb,
  type HeadingCrumb,
} from "../src/panels/breadcrumbModel.js";
import { buildOutlineTree, extractOutline } from "../src/editor/md/outline.js";
import { outlineAncestors } from "../src/editor/md/outlineFollow.js";

/** the fixture used across M4/M6/M7: three H2s under one H1, plus an H3 skip case */
const DOC = [
  "# Chapter One", // mdh-0
  "body",
  "## Section A", // mdh-1
  "more",
  "### Sub A1", // mdh-2
  "## Section B", // mdh-3
  "# Chapter Two", // mdh-4
  "## Section C", // mdh-5
].join("\n");

const items = extractOutline(DOC);

const crumb = (id: string) => headingCrumb(items, id);

describe("heading chain comes from the outline, in document nesting order", () => {
  it("labels the chain from the outermost section down to the active heading", () => {
    expect(crumb("mdh-2").map((c) => c.label)).toEqual(["Chapter One", "Section A", "Sub A1"]);
  });

  it("a top-level heading is a one-crumb chain", () => {
    expect(crumb("mdh-0")).toEqual([{ anchorId: "mdh-0", label: "Chapter One", level: 1, line: 1 }]);
  });

  it("carries the 1-based source line so a click can jump there", () => {
    // mdh-4 = "# Chapter Two" (line 7), mdh-5 = "## Section C" (line 8)
    expect(crumb("mdh-5").map((c) => c.line)).toEqual([7, 8]);
  });

  it("keeps the ATX level so the row can dim deeper sections", () => {
    expect(crumb("mdh-3").map((c) => c.level)).toEqual([1, 2]);
  });

  it("skipped levels (h1 then h3) still nest under the h1, matching the Outline panel", () => {
    const skip = extractOutline("# Top\nx\n### Deep under top\ny");
    expect(headingCrumb(skip, "mdh-1").map((c) => c.label)).toEqual(["Top", "Deep under top"]);
    // identical to what the outline's own tree + ancestor map would reveal
    const tree = buildOutlineTree(skip);
    expect(outlineAncestors(tree).get("mdh-1")).toEqual(["mdh-0"]);
  });

  it("inline markdown is stripped from the label, exactly as the panel shows it", () => {
    const rich = extractOutline("# **Bold** head and `code`\n## ![img](a.png) link [t](u)");
    expect(headingCrumb(rich, "mdh-0").map((c) => c.label)).toEqual(["Bold head and code"]);
    // the H2 sits under the H1, so its row carries both — the panel shows the same
    expect(headingCrumb(rich, "mdh-1").map((c) => c.label)).toEqual(["Bold head and code", "img link t"]);
  });

  it("setext headings participate with the right level", () => {
    const setext = extractOutline("Underline one\n===\nUnderline two\n---\n### nested");
    expect(headingCrumb(setext, "mdh-2").map((c) => [c.label, c.level])).toEqual([
      ["Underline one", 1],
      ["Underline two", 2],
      ["nested", 3],
    ]);
  });
});

describe("nothing to say is not an error", () => {
  it("an empty heading list yields no crumb", () => {
    expect(headingCrumb([], "mdh-0")).toEqual([]);
  });

  it("no active heading yields no crumb", () => {
    expect(headingCrumb(items, null)).toEqual([]);
    expect(headingCrumb(items, "")).toEqual([]);
  });

  it("a heading-only document with no body still reports itself", () => {
    expect(headingCrumb(extractOutline("# Only"), "mdh-0").map((c) => c.label)).toEqual(["Only"]);
  });

  it("an active id the list no longer has yields no crumb (republish renumbers)", () => {
    // this is the normal mid-edit shape: the outline is republished debounced, so
    // the store may still hold an id that the fresh list dropped. A stack trace in
    // the status bar would be the alternative.
    expect(headingCrumb(items.slice(0, 2), "mdh-7")).toEqual([]);
    expect(headingCrumb([], "mdh-7")).toEqual([]);
  });

  it("every crumb it emits is present in the list it was handed (no invented ancestors)", () => {
    // outlineAncestors only ever produces ids from the very list it was handed, so
    // a crumb outside that list is impossible by construction — this pins the
    // invariant rather than exercising the defensive branch.
    for (const list of [items, items.slice(0, 4), extractOutline("# a\n### b\n## c")]) {
      for (const h of list) {
        for (const c of headingCrumb(list, h.anchorId)) {
          expect(list.some((x) => x.anchorId === c.anchorId)).toBe(true);
        }
      }
    }
  });
});

describe("trimming keeps the innermost sections (ruling: where the reader is)", () => {
  const deep: HeadingCrumb[] = Array.from({ length: 8 }, (_, i) => ({
    anchorId: `mdh-${i}`,
    label: `H${i + 1}`,
    level: i + 1,
    line: i + 1,
  }));

  it("a chain that fits is returned unchanged (copy, not the caller's array)", () => {
    const out = trimCrumb(deep.slice(0, 3));
    expect(out.map((c) => c.anchorId)).toEqual(["mdh-0", "mdh-1", "mdh-2"]);
    expect(out).not.toBe(deep.slice(0, 3)); // defensive copy: the row must not alias the store
  });

  it("dropping happens at the outer end and keeps the innermost crumb last", () => {
    const out = trimCrumb(deep);
    expect(out).toHaveLength(BREADCRUMB_MAX_CRUMBS);
    expect(out.map((c) => c.anchorId)).toEqual(["mdh-3", "mdh-4", "mdh-5", "mdh-6", "mdh-7"]);
  });

  it("max < 1 still yields one crumb rather than an empty row", () => {
    expect(trimCrumb(deep, 0)).toHaveLength(1);
    expect(trimCrumb(deep, 0)[0]!.anchorId).toBe("mdh-7");
  });

  it("the default is a whole number the doc and the component agree on", () => {
    expect(BREADCRUMB_MAX_CRUMBS).toBe(5);
  });

  it("title always carries the whole chain, trimmed or not", () => {
    expect(crumbTitle(trimCrumb(deep))).toBe("H4 › H5 › H6 › H7 › H8");
    expect(crumbTitle(deep)).toBe("H1 › H2 › H3 › H4 › H5 › H6 › H7 › H8");
    expect(crumbTitle([])).toBe("");
  });
});

describe("the chain the breadcrumb builds is the chain the outline reveals", () => {
  // §7.4.2 single truth: a breadcrumb that disagrees with the outline panel's
  // active row is a defect. Lock it by construction rather than by two
  // implementations that happen to match today.
  it("every active id in the fixture yields the ancestor map's own chain", () => {
    const map = outlineAncestors(buildOutlineTree(items));
    for (const h of items) {
      const want = [...(map.get(h.anchorId) ?? []), h.anchorId];
      expect(crumb(h.anchorId).map((c) => c.anchorId)).toEqual(want);
    }
  });

  it("a document with no headings publishes an empty outline and an empty crumb", () => {
    const none = extractOutline("just a paragraph\n\n- and a list");
    expect(none).toEqual([]);
    expect(headingCrumb(none, null)).toEqual([]);
  });
});
