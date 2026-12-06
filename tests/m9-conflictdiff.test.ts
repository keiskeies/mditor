/**
 * M9 slice 4 — FR-file-09 compare: unit tests for the pure `diffLines` model.
 *
 * The model is what the side-by-side panel renders, and it is also what a future
 * "apply theirs / apply mine" merge UI would build on, so its contracts are:
 * (a) `same` rows keep both panes in lock-step; (b) `add`/`del` are packed and
 * never interleaved with `same`; (c) the diff of two equal texts is a run of
 * `same` rows only; (d) the diff of "" vs something is a clean `add` run.
 *
 * Line semantics (frozen in the model, asserted here): `splitLines` is a plain
 * `split(/\r?\n/)`, so a trailing newline yields a trailing empty line. That is
 * deliberate — a file that ends with a blank line is different from one that
 * does not, and the diff must show that difference rather than swallow it.
 */
import { describe, expect, it } from "vitest";
import { diffLines, diffChangeCount, type DiffRow } from "../src/fs/diffLines";

/** only the pane columns that carry content for each row kind */
function summary(rows: DiffRow[]): string[] {
  return rows.map((r) => {
    if (r.type === "same") return `=${r.left}`;
    if (r.type === "add") return `+${r.right}`;
    return `-${r.left}`;
  });
}

describe("diffLines: the alignment contract", () => {
  it("equal texts align as a run of same rows, with zero changes", () => {
    const rows = diffLines("a\nb\nc", "a\nb\nc");
    expect(rows.map((r) => r.left)).toEqual(["a", "b", "c"]);
    expect(rows.every((r) => r.type === "same")).toBe(true);
    expect(rows.map((r) => r.right)).toEqual(["a", "b", "c"]);
    expect(diffChangeCount(rows)).toBe(0);
  });

  it("an equal pair with a trailing newline still aligns, including the empty tail", () => {
    // both sides end with a newline, so the last element of the split is ""
    const rows = diffLines("a\nb\n", "a\nb\n");
    expect(rows.map((r) => r.left)).toEqual(["a", "b", ""]);
    expect(rows.every((r) => r.type === "same")).toBe(true);
    expect(diffChangeCount(rows)).toBe(0);
  });

  it("an inserted middle line is a single add row between the same runs", () => {
    const rows = diffLines("a\nb\nc", "a\nx\nb\nc");
    expect(summary(rows)).toEqual(["=a", "+x", "=b", "=c"]);
    expect(diffChangeCount(rows)).toBe(1);
  });

  it("a removed middle line is a single del row", () => {
    const rows = diffLines("a\nx\nb\nc", "a\nb\nc");
    expect(summary(rows)).toEqual(["=a", "-x", "=b", "=c"]);
    expect(diffChangeCount(rows)).toBe(1);
  });

  it("a replaced line reads as one add plus one del block", () => {
    const rows = diffLines("a\nold\nc", "a\nnew\nc");
    // the disk gained "new" and the local still holds "old" — one add block and
    // one del block; the equal lines stay `same` on either side
    expect(summary(rows)).toEqual(["=a", "+new", "-old", "=c"]);
    expect(diffChangeCount(rows)).toBe(2);
  });

  it("the local side empty vs a non-empty disk is a pure add block", () => {
    const rows = diffLines("", "one\ntwo");
    // consecutive adds pack into a single block row
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("add");
    expect(rows[0]!.right).toBe("one\ntwo");
    expect(rows.every((r) => r.type === "add")).toBe(true);
  });

  it("the disk side empty vs a non-empty local is a pure del block", () => {
    const rows = diffLines("one\ntwo", "");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("del");
    expect(rows[0]!.left).toBe("one\ntwo");
    expect(rows.every((r) => r.type === "del")).toBe(true);
  });

  it("both sides empty is an empty diff, zero changes", () => {
    const rows = diffLines("", "");
    expect(rows).toEqual([]);
    expect(diffChangeCount(rows)).toBe(0);
  });

  it("CRLF and LF inputs align to the same rows (line ending is not content)", () => {
    const l1 = diffLines("a\r\nb\r\nc", "a\nb\nc");
    expect(l1.every((r) => r.type === "same")).toBe(true);
    expect(diffChangeCount(l1)).toBe(0);
  });

  it("trailing newline is content: 'a\\nb\\n' vs 'a\\nb' differ by one del of ''", () => {
    // the local (first arg) ends with a newline → last split element is ""; the
    // disk does not, so that empty tail is a del on the local side
    const rows = diffLines("a\nb\n", "a\nb");
    expect(rows).toHaveLength(3);
    expect(summary(rows)).toEqual(["=a", "=b", "-"]);
    expect(diffChangeCount(rows)).toBe(1);
  });

  it("the trailing-newline difference is symmetric: disk-only tail is an add", () => {
    const rows = diffLines("a\nb", "a\nb\n");
    expect(summary(rows)).toEqual(["=a", "=b", "+"]);
    expect(diffChangeCount(rows)).toBe(1);
  });

  it("a pure insertion at the very start packs into one add row", () => {
    const rows = diffLines("b\nc", "a\nb\nc");
    expect(summary(rows)).toEqual(["+a", "=b", "=c"]);
  });

  it("a pure insertion at the very end packs into one add row", () => {
    const rows = diffLines("a\nb", "a\nb\nc");
    expect(summary(rows)).toEqual(["=a", "=b", "+c"]);
  });

  it("a larger document diff stays aligned and bounded (no interleaving)", () => {
    const left = ["1", "2", "3", "4", "5", "6", "7", "8"].join("\n");
    const right = ["1", "9", "3", "4", "5", "6", "X", "8"].join("\n");
    const rows = diffLines(left, right);
    // every row is one of the three kinds, and add/del never appear on both
    // panes at once
    for (const r of rows) {
      if (r.type === "same") expect(r.left === r.right).toBe(true);
      if (r.type === "add") expect(r.left).toBe("");
      if (r.type === "del") expect(r.right).toBe("");
    }
    // the equal lines survived and are still `same`
    expect(rows.some((r) => r.type === "same" && r.left === "3")).toBe(true);
    expect(rows.some((r) => r.type === "same" && r.left === "4")).toBe(true);
    expect(rows.some((r) => r.type === "same" && r.left === "8")).toBe(true);
    // the changed ones are del/add, not silently swallowed
    expect(rows.some((r) => r.type === "del" && r.left.includes("2"))).toBe(true);
    expect(rows.some((r) => r.type === "add" && r.right.includes("9"))).toBe(true);
  });
});
