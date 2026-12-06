/**
 * M4 §7.4.1 incremental-path invariants that the bench can only imply:
 *
 *  1. render options are part of the cache / DOM key, so toggling rawHtml or
 *     renderMath can never be served stale markup (FR-pv-04 / FR-pv-02);
 *  2. post-processing (image localisation, code copy button) is scoped to the
 *     blocks a pass actually touched — not to the whole document;
 *  3. attribute writes are elided for clean nodes and refreshed when a block's
 *     line range moves, while its children (and therefore its rendered state)
 *     stay alive;
 *  4. the cache adapts its capacity to the document instead of evicting its own
 *     blocks (§7.4.1).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { patchBlocks } from "../src/preview/dompatch.js";
import { renderDoc, clearPreviewCache, optionsKey, type PreviewOptions } from "../src/preview/renderer.js";
import { previewPipeline } from "../src/preview/pipeline.js";
import { blockCache, CACHE_LIMIT } from "../src/preview/cache.js";

const RAW_OFF: PreviewOptions = { rawHtml: false, renderMath: false };
const RAW_ON: PreviewOptions = { rawHtml: true, renderMath: false };
const MATH_ON: PreviewOptions = { rawHtml: false, renderMath: true };

let root: HTMLElement;
let assetCalls: string[];
let copyTexts: string[];

beforeEach(() => {
  clearPreviewCache();
  blockCache.clear();
  assetCalls = [];
  copyTexts = [];
  const web = createWebBridge({ seed: {} });
  setBridge({
    ...web,
    assetUrl: (p: string) => {
      assetCalls.push(p);
      return web.assetUrl(p);
    },
    copyText: (t: string) => {
      copyTexts.push(t);
      return Promise.resolve();
    },
  });
  root = document.createElement("div");
  document.body.appendChild(root);
  previewPipeline.attachRoot(root, "/docs");
});

afterEach(() => {
  previewPipeline.detachRoot();
  previewPipeline.reset();
  root.remove();
});

const childAt = (i: number): HTMLElement => root.children[i] as HTMLElement;

describe("render options are part of the cache and DOM key (§7.4.1)", () => {
  it("optionsKey distinguishes every option combination", () => {
    const keys = new Set([RAW_OFF, RAW_ON, MATH_ON, { rawHtml: true, renderMath: true }].map((o) => optionsKey(o)));
    expect(keys.size).toBe(4);
  });

  it("the same source under different options yields different block keys", () => {
    const src = "text with <span class=\"raw\">markup</span>";
    const off = renderDoc(src, RAW_OFF).blocks;
    const on = renderDoc(src, RAW_ON).blocks;
    expect(off.map((b) => b.key)).not.toEqual(on.map((b) => b.key));
    expect(off[0]!.html).not.toContain("<span");
    expect(on[0]!.html).toContain("<span");
  });

  it("toggling rawHtml re-renders rather than replaying cached markup (FR-pv-04)", () => {
    const src = "para\n\n<span class=\"raw\">x</span>";
    previewPipeline.render(src, RAW_OFF);
    expect(root.querySelector("span.raw")).toBeNull();
    previewPipeline.render(src, RAW_ON);
    const span = root.querySelector("span.raw");
    expect(span).not.toBeNull();
    expect(span?.textContent).toBe("x");
    // and back again: the escaped form comes back, no stale node survives
    previewPipeline.render(src, RAW_OFF);
    expect(root.querySelector("span.raw")).toBeNull();
    expect(root.textContent).toContain("<span");
  });

  it("toggling renderMath re-renders the math block (FR-pv-02)", () => {
    const src = "$$e^{i\\pi}+1=0$$";
    previewPipeline.render(src, { ...RAW_OFF });
    const withoutMath = root.textContent ?? "";
    previewPipeline.render(src, MATH_ON);
    const withMath = root.textContent ?? "";
    expect(withMath).not.toBe(withoutMath);
    expect(root.querySelector(".katex")).not.toBeNull();
    // stats: the second pass re-rendered the block, it did not hit the cache
    expect(previewPipeline.stats.rendered).toBe(1);
  });

  it("an unchanged option set re-hits the cache across renders", () => {
    const src = "para one\n\n# head\n\n```js\nlet x = 1;\n```\n";
    previewPipeline.render(src, RAW_OFF);
    const first = previewPipeline.stats;
    previewPipeline.render(src, RAW_OFF);
    const second = previewPipeline.stats;
    expect(first.rendered).toBe(first.blocks);
    expect(second.rendered).toBe(0);
    expect(second.cached).toBe(first.blocks);
  });
});

describe("post-processing is scoped to touched blocks (§7.4.1)", () => {
  it("patchBlocks reports exactly the nodes it created or rewrote", () => {
    const src = "one\n\ntwo\n\nthree\n\nfour";
    const first = patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    expect(first.touched).toHaveLength(4);
    const edited = renderDoc(src.replace("two", "TWO"), RAW_OFF).blocks;
    const second = patchBlocks(root, edited);
    expect(second.touched).toHaveLength(1);
    expect(second.touched[0]).toBe(childAt(1));
  });

  it("images in untouched blocks are not re-localized on an edit", () => {
    const src = "![a](img/a.png)\n\npara b\n\n![c](img/c.png)";
    previewPipeline.render(src, RAW_OFF);
    expect(assetCalls).toEqual(["/docs/img/a.png", "/docs/img/c.png"]);
    // an edit in the middle paragraph must not touch either image
    assetCalls = [];
    previewPipeline.render(src.replace("para b", "para B"), RAW_OFF);
    expect(assetCalls).toEqual([]);
    // and both images keep their decorated state
    const imgs = root.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    for (const img of imgs) expect(img.getAttribute("data-src-path")).toMatch(/^\/docs\/img\//);
  });

  it("code copy buttons survive a re-render of other blocks and are not re-added", () => {
    const src = "```js\nlet a = 1;\n```\n\npara\n\n```ts\nlet b = 2;\n```";
    previewPipeline.render(src, RAW_OFF);
    expect(root.querySelectorAll("button.mditor-copy")).toHaveLength(2);
    previewPipeline.render(src.replace("para", "PARA"), RAW_OFF);
    // still exactly two (the idempotency guard would catch a duplicate, but the
    // point of the scoping is that the clean blocks are never visited at all)
    expect(root.querySelectorAll("button.mditor-copy")).toHaveLength(2);
    const btn = root.querySelector("button.mditor-copy") as HTMLButtonElement;
    btn.click();
    expect(copyTexts).toEqual(["let a = 1;\n"]);
  });

  it("a rebuilt block gets its decorations again (image url + copy button)", () => {
    const src = "para\n\n![a](img/a.png)\n\n```js\nx\n```";
    previewPipeline.render(src, RAW_OFF);
    const before = childAt(1);
    expect(before.querySelector("img")?.getAttribute("data-src-path")).toBe("/docs/img/a.png");
    // editing the image's own alt rewrites that block only
    previewPipeline.render(src.replace("![a]", "![A]"), RAW_OFF);
    const after = childAt(1);
    expect(after).not.toBe(before);
    expect(after.querySelector("img")?.getAttribute("data-src-path")).toBe("/docs/img/a.png");
    expect(after.querySelector("img")?.classList.contains("mditor-img")).toBe(true);
    expect(root.querySelectorAll("button.mditor-copy")).toHaveLength(1);
  });
});

describe("signature-gated attribute writes (cheap re-use)", () => {
  it("a clean re-render writes no attributes and reuses every node", () => {
    const src = "# head\n\npara\n\n- one\n- two";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const before = [...root.children] as HTMLElement[];
    const st = patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    expect(st.reused).toBe(before.length);
    expect(st.updated).toBe(0);
    expect(st.moved).toBe(0);
    expect([...root.children]).toEqual(before);
  });

  it("inserting a block shifts the line ranges below it while the markup stays", () => {
    const src = "para one\n\npara two";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const paraTwo = childAt(1);
    const inner = paraTwo.firstElementChild;
    expect(paraTwo.dataset.startLine).toBe("3");
    const st = patchBlocks(root, renderDoc("INSERTED\n\n" + src, RAW_OFF).blocks);
    // three blocks now; the old node survived at a new index
    expect(st.created).toBe(1);
    expect(st.updated).toBe(0); // no innerHTML rewrite: the markup is identical
    expect(st.reused).toBe(2);
    const moved = childAt(2);
    expect(moved).toBe(paraTwo);
    expect(moved.dataset.startLine).toBe("5"); // attributes followed the shift
    expect(moved.firstElementChild).toBe(inner); // children never rebuilt
  });

  it("a heading anchor that renumbers rewrites only that heading", () => {
    const src = "# one\n\nbody";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    expect(root.querySelector("h1")?.id).toBe("mdh-0");
    const st = patchBlocks(root, renderDoc("# zero\n\n" + src, RAW_OFF).blocks);
    expect(st.created).toBe(1);
    expect(st.updated).toBe(1); // the "# one" heading: new doc-wide anchor id
    expect(st.reused).toBe(1);
    const ids = [...root.querySelectorAll("h1")].map((h) => h.id);
    expect(ids).toEqual(["mdh-0", "mdh-1"]);
    const anchors = [...root.children].map((c) => (c as HTMLElement).dataset.anchor);
    // children: [new "# zero" heading, renumbered "# one" heading, body block]
    expect(anchors[0]).toBe("mdh-0");
    expect(anchors[1]).toBe("mdh-1");
    expect(anchors[2]).toBeUndefined();
  });

  it("post-processing never invalidates a block's signature", () => {
    // this is why the patch compares written signatures rather than innerHTML:
    // image urls and copy buttons are added *after* the markup was written, so a
    // markup comparison would mark every decorated block dirty on every pass.
    const src = "![a](img/a.png)\n\n```js\nlet x = 1;\n```\n\npara";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const st = patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(3);
    expect(st.touched).toHaveLength(0);
  });

  it("pasting a duplicate block rebuilds only the new occurrence", () => {
    // the DOM key carries the ordinal among *identical* blocks, so both copies
    // keep the key they already had at that ordinal: the insertion costs exactly
    // one new node and the existing copy's node is untouched
    const src = "same\n\nother";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const survivor = childAt(0);
    const st = patchBlocks(root, renderDoc("same\n\nsame\n\nother", RAW_OFF).blocks);
    expect(st.created).toBe(1);
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(2);
    const after = [...root.children] as HTMLElement[];
    expect(after[0]).toBe(survivor);
    expect(after).toHaveLength(3);
  });

  it("deleting one of three identical blocks removes exactly one node", () => {
    // occurrence ordinals are prefix-stable, so removing a copy keeps every
    // remaining copy's key: no re-render at all, which is why a paste-then-undo
    // of repeated content costs nothing beyond the single block that changed
    const src = "dup\n\ndup\n\ndup\n\ntail";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const st = patchBlocks(root, renderDoc("dup\n\ndup\n\ntail", RAW_OFF).blocks);
    expect(st.removed).toBe(1);
    expect(st.created).toBe(0);
    expect(st.updated).toBe(0);
    expect(st.reused).toBe(3);
    expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["dup", "dup", "tail"]);
  });

  it("touched nodes are exactly the ones whose markup changed", () => {
    const src = "keep\n\nchange me\n\nkeep too";
    patchBlocks(root, renderDoc(src, RAW_OFF).blocks);
    const st = patchBlocks(root, renderDoc(src.replace("change me", "changed"), RAW_OFF).blocks);
    expect(st.touched.map((el) => el.textContent)).toEqual(["changed"]);
    expect(st.reused).toBe(2);
  });
});

describe("cache capacity adapts to the document (§7.4.1)", () => {
  it("a document larger than the LRU floor keeps all of its own blocks", () => {
    const src = Array.from({ length: CACHE_LIMIT + 120 }, (_, i) => `unique block ${i}`).join("\n\n");
    previewPipeline.render(src, RAW_OFF);
    const first = previewPipeline.stats;
    expect(first.blocks).toBeGreaterThan(CACHE_LIMIT);
    // every block survived its own pass, so the cache holds them all ...
    expect(blockCache.size()).toBe(first.blocks);
    // ... and the second pass re-renders nothing
    previewPipeline.render(src, RAW_OFF);
    expect(previewPipeline.stats.rendered).toBe(0);
    expect(previewPipeline.stats.cached).toBe(first.blocks);
  });

  it("a much larger document is still bounded by the hard cap and stays incremental", () => {
    const src = Array.from({ length: 2000 }, (_, i) => `paragraph number ${i} with words`).join("\n\n");
    previewPipeline.render(src, RAW_OFF);
    const first = previewPipeline.stats;
    expect(first.blocks).toBeGreaterThan(1800);
    expect(blockCache.capacityValue()).toBeLessThanOrEqual(4000);
    previewPipeline.render(src.replace("paragraph number 1000", "PARA 1000"), RAW_OFF);
    expect(previewPipeline.stats.rendered).toBe(1);
  });
});
