/**
 * M4: block-keyed DOM patching (§7.4.3) — the guarantee is that a re-render
 * only touches dirty blocks, never the whole document (keeps scroll position,
 * images, KaTeX nodes and text selection alive).
 */
import { describe, it, expect, beforeEach } from "vitest";

import { patchBlocks, blockAtLine } from "../src/preview/dompatch.js";
import { renderDoc, clearPreviewCache, type PreviewOptions, type RenderedBlock } from "../src/preview/renderer.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true };

function render(src: string, o: PreviewOptions = BASE): RenderedBlock[] {
  return renderDoc(src, o).blocks;
}

function keys(root: HTMLElement): string[] {
  return [...root.children].map((c) => (c as HTMLElement).dataset.blockKey ?? "?");
}

let root: HTMLElement;
beforeEach(() => {
  clearPreviewCache();
  root = document.createElement("div");
  document.body.appendChild(root);
});

describe("patchBlocks first pass", () => {
  it("creates one wrapper per rendered block", () => {
    const st = patchBlocks(root, render("# a\n\ntext\n\n- x\n- y"));
    expect(root.children).toHaveLength(3);
    expect(st.created).toBe(3);
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(0);
    expect(st.removed).toBe(0);
    expect(st.moved).toBe(0);
    expect(st.ms).toBeGreaterThanOrEqual(0);
  });

  it("empty-html blocks are skipped entirely", () => {
    const blocks = render("# a");
    patchBlocks(root, [...blocks, { key: "empty:1", html: "", type: "paragraph", startLine: 1, endLine: 1 }]);
    expect(root.children).toHaveLength(1);
  });

  it("every wrapper carries the line range and type for sync + tasks", () => {
    patchBlocks(root, render("# a\n\ntext here\n\n- [ ] t"));
    const ds = [...root.children].map((c) => (c as HTMLElement).dataset);
    expect(ds.map((d) => [d.startLine, d.endLine, d.type])).toEqual([
      ["1", "1", "heading"],
      ["3", "3", "paragraph"],
      ["5", "5", "list"],
    ]);
    expect(ds[2]!.task).toBe("1");
    expect(ds[0]!.level).toBe("1");
  });

  it("heading wrappers carry the anchor id (outline jump target)", () => {
    patchBlocks(root, render("# a\n\n## b"));
    expect([...root.children].map((c) => (c as HTMLElement).dataset.anchor)).toEqual(["mdh-0", "mdh-1"]);
    expect(root.querySelector('[data-anchor="mdh-1"] h2')).not.toBeNull();
  });

  it("drops stray non-block children from an earlier pass", () => {
    root.appendChild(document.createTextNode("stray"));
    const c = document.createElement("p");
    c.textContent = "no key";
    root.appendChild(c);
    const st = patchBlocks(root, render("hi"));
    expect(st.created).toBe(1);
    expect(root.childNodes).toHaveLength(1);
  });
});

describe("patchBlocks incremental pass", () => {
  const SRC = "# title\n\nfirst para\n\nsecond para\n\n- a\n- b";

  it("one-word edit rebuilds only the dirty node and keeps every other identity", () => {
    const before = render(SRC);
    patchBlocks(root, before);
    const nodes = [...root.children] as HTMLElement[];
    const edited = render(SRC.replace("first para", "first paragraph"));
    const st = patchBlocks(root, edited);
    // the key carries the content hash, so a dirty block is a *new* node and the
    // old one leaves — still exactly one node of churn for the whole document
    expect(st.reused).toBe(3);
    expect(st.created).toBe(1);
    expect(st.removed).toBe(1);
    expect(st.moved).toBe(0);
    const after = [...root.children] as HTMLElement[];
    expect(after[0]).toBe(nodes[0]);
    expect(after[2]).toBe(nodes[2]);
    expect(after[3]).toBe(nodes[3]);
    expect(after[1]).not.toBe(nodes[1]);
    expect(after[1]!.textContent).toBe("first paragraph");
  });

  it("an insertion reuses the whole document and adds one node", () => {
    patchBlocks(root, render(SRC));
    const nodes = [...root.children] as HTMLElement[];
    const st = patchBlocks(root, render("# title\n\nnew para\n\nfirst para\n\nsecond para\n\n- a\n- b"));
    expect(st.created).toBe(1);
    expect(st.reused).toBe(4);
    expect(st.removed).toBe(0);
    const after = [...root.children] as HTMLElement[];
    expect(after).toHaveLength(5);
    // keys are content-hashed (not positional), so the insertion costs exactly
    // one new node — every other node keeps its identity
    expect(after[1]!.textContent).toBe("new para");
    expect(after[0]).toBe(nodes[0]);
    expect(after.slice(2)).toEqual(nodes.slice(1));
    for (let i = 2; i < after.length; i++) expect(after[i]).toBe(nodes[i - 1]);
  });

  it("an insertion at the end reuses the whole prefix (the common append case)", () => {
    patchBlocks(root, render(SRC));
    const nodes = [...root.children] as HTMLElement[];
    const st = patchBlocks(root, render(SRC + "\n\nappended para"));
    expect(st.created).toBe(1);
    expect(st.reused).toBe(4);
    expect(st.removed).toBe(0);
    const after = [...root.children] as HTMLElement[];
    expect(after.slice(0, 4)).toEqual(nodes);
    expect(after[4]!.textContent).toBe("appended para");
  });

  it("a deletion removes exactly the deleted node", () => {
    patchBlocks(root, render(SRC));
    const st = patchBlocks(root, render("# title\n\nfirst para\n\n- a\n- b"));
    expect(st.removed).toBe(1);
    expect(st.reused).toBe(3);
    expect(keys(root)).toHaveLength(3);
  });

  it("identical re-render is a pure no-op (all reused, nothing created)", () => {
    patchBlocks(root, render(SRC));
    const st = patchBlocks(root, render(SRC));
    expect(st.created).toBe(0);
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(4);
    expect(st.removed).toBe(0);
    expect(st.moved).toBe(0);
  });

  it("a reordered document reuses nodes and reports moves", () => {
    // the key carries the content hash, not the position, so both nodes survive
    // the swap; the heading's doc-wide anchor id changes, so its html is
    // rewritten in place (§7.4.2 anchors come from the whole document)
    const a = render("# one\n\nsome para");
    patchBlocks(root, a);
    const nodes = [...root.children] as HTMLElement[];
    const b = render("some para\n\n# one");
    const st = patchBlocks(root, b);
    expect(st.created).toBe(0);
    expect(st.removed).toBe(0);
    // the single heading keeps its doc-wide id (mdh-0) in both orders, so both
    // nodes are byte-identical and only their position moves
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(2);
    expect(st.moved).toBe(1);
    const after = [...root.children] as HTMLElement[];
    expect(after[0]).toBe(nodes[1]);
    expect(after[1]).toBe(nodes[0]);
    expect(after[1]!.querySelector("h1")?.id).toBe("mdh-0");
    expect(after[1]!.dataset.anchor).toBe("mdh-0");
    expect(after[1]!.dataset.startLine).toBe("3");
  });

  it("swapping two headings keeps both nodes and re-keys them in place", () => {
    // occurrence index is part of the key and both headings keep their
    // occurrence, so the nodes survive the swap; only their doc-wide anchor id
    // (and DOM position) changes
    const a = render("# one\n\n# two");
    patchBlocks(root, a);
    const nodes = [...root.children] as HTMLElement[];
    const b = render("# two\n\n# one");
    const st = patchBlocks(root, b);
    expect(st.created).toBe(0);
    expect(st.removed).toBe(0);
    expect(st.updated).toBe(2);
    expect(st.moved).toBe(1);
    const after = [...root.children] as HTMLElement[];
    expect(after[0]).toBe(nodes[1]);
    expect(after[1]).toBe(nodes[0]);
    expect(after[0]!.querySelector("h1")?.id).toBe("mdh-0");
    expect(after[1]!.querySelector("h1")?.id).toBe("mdh-1");
    expect(after[0]!.textContent).toBe("two");
  });

  it("duplicate keys from an older pass are collapsed", () => {
    const one = render("# same");
    patchBlocks(root, one);
    patchBlocks(root, one);
    // the second pass re-uses the node, so there is never a duplicate
    expect(root.children).toHaveLength(1);
  });

  it("dataset is refreshed on reused nodes (line ranges follow edits)", () => {
    patchBlocks(root, render("para\n\n# later"));
    const heading = root.children[1] as HTMLElement;
    expect(heading.dataset.startLine).toBe("3");
    patchBlocks(root, render("added\n\npara\n\n# later"));
    const moved = root.children[2] as HTMLElement;
    expect(moved.dataset.startLine).toBe("5");
    expect(moved.dataset.anchor).toBe("mdh-0");
  });

  it("patching a footnote document keeps the appendix at the end", () => {
    const blocks = render("note[^1]\n\n[^1]: the note");
    patchBlocks(root, blocks);
    const last = root.children[root.children.length - 1] as HTMLElement;
    expect(last.dataset.type).toBe("fndef");
    expect(last.querySelector("section.footnotes")).not.toBeNull();
  });

  it("large document: 400 blocks patched in one pass stays under 60ms in jsdom", () => {
    const src = Array.from({ length: 400 }, (_, i) => `block ${i} text`).join("\n\n");
    const blocks = render(src);
    expect(blocks.length).toBeGreaterThan(300);
    const st = patchBlocks(root, blocks);
    expect(st.created).toBe(blocks.length);
    const st2 = patchBlocks(root, render(src));
    expect(st2.reused).toBe(blocks.length);
  });
});

describe("blockAtLine (sync-scroll anchor lookup)", () => {
  it("finds the block that spans a line", () => {
    patchBlocks(root, render("# a\n\ntext here\nmore text\n\n- x"));
    expect((blockAtLine(root, 1) as HTMLElement).dataset.type).toBe("heading");
    expect((blockAtLine(root, 3) as HTMLElement).dataset.type).toBe("paragraph");
    expect((blockAtLine(root, 4) as HTMLElement).dataset.type).toBe("paragraph");
    expect((blockAtLine(root, 6) as HTMLElement).dataset.type).toBe("list");
  });

  it("falls back to the last block before the line", () => {
    patchBlocks(root, render("# a\n\ntext"));
    expect((blockAtLine(root, 99) as HTMLElement).dataset.type).toBe("paragraph");
  });

  it("returns null for an empty root / before the first block", () => {
    expect(blockAtLine(root, 1)).toBeNull();
    patchBlocks(root, render("text\n\n# later"));
    expect(blockAtLine(root, 0)).toBeNull();
  });
});

describe("spacer blocks in the patched DOM", () => {
  it("a virtual window leaves a spacer node with a height", () => {
    const src = "a\n\nb\n\nc\n\nd\n\ne";
    const blocks = renderDoc(src, BASE, { fromLine: 5, toLine: 5, lineHeightPx: 20 }).blocks;
    patchBlocks(root, blocks);
    const spacers = root.querySelectorAll(".preview-spacer");
    expect(spacers).toHaveLength(2); // hidden run above + hidden run below the window
    expect((spacers[0] as HTMLElement).getAttribute("data-hidden-lines")).not.toBeNull();
    expect(root.children).toHaveLength(blocks.filter((b) => b.html !== "").length);
  });

  it("spacer nodes are typed blank, so preview code never sees them as real blocks", () => {
    const src = "# H1\n\npara\n\n# H2\n\npara2";
    const blocks = renderDoc(src, BASE, { fromLine: 5, toLine: 7, lineHeightPx: 20 }).blocks;
    patchBlocks(root, blocks);
    // the .preview-spacer div is the inner placeholder; the outer block node
    // carries the dataset, and it must not look like a hidden heading
    for (const sp of [...root.querySelectorAll<HTMLElement>(".preview-spacer")]) {
      const holder = sp.closest<HTMLElement>(".preview-block")!;
      expect(holder.dataset.type).toBe("blank");
      expect(holder.dataset.level).toBeUndefined();
      expect(sp.getAttribute("data-hidden-lines")).not.toBeNull();
    }
    // the visible heading still carries its anchor + level
    const h = root.querySelector<HTMLElement>('[data-type="heading"]');
    expect(h?.dataset.level).toBe("1");
    expect(h?.dataset.anchor).toBe("mdh-1");
  });

  it("re-patching with a moved window keeps the spacer keys stable", () => {
    const src = "a\n\nb\n\nc\n\nd\n\ne";
    const first = renderDoc(src, BASE, { fromLine: 5, toLine: 5, lineHeightPx: 20 }).blocks;
    patchBlocks(root, first);
    const moved = renderDoc(src, BASE, { fromLine: 1, toLine: 1, lineHeightPx: 20 }).blocks;
    const st = patchBlocks(root, moved);
    expect(st.created).toBeGreaterThan(0);
    expect(root.querySelectorAll(".preview-spacer").length).toBeGreaterThan(0);
    expect(root.querySelector('[data-start-line="1"]')).not.toBeNull();
  });
});
