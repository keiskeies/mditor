/**
 * F-06 DOM 契约 — 表格的滚动包裹层与「列名：值」标签（《01》§3.2 F-06 / §5.2.2）。
 *
 * 窄栏里表格有两种活法：宽容器横向滚动，窄容器堆成卡片并把列名印在每张卡上。列名不可能
 * 靠 CSS 无中生有（`content: attr(…)` 需要一个属性），而它又不属于渲染产物 —— 块缓存按内容
 * 键、`patchBlocks` 按 `data-sig` 复用节点，`sanitize()` 还会剥掉 `style`（FR-pv-04），所以
 * 它和 `localizeImages`、`decorateCodeBlocks` 一样只能是**装饰**：挂在 `stats.touched` 上，
 * 渲染产物一个字都不改。
 *
 * 本文件因此同时验收两件事：
 *   1. 装饰器本身（包裹、打标、幂等、嵌套表不重复包）；
 *   2. 它接进 `PreviewPipeline` 之后仍然成立 —— 复用块不重复包，重写块必重新包，
 *      而 `renderFullHtml()` 与导出的单文件永远拿不到 `.table-scroll`。
 *
 * 宽度阈值与样式形状在 tests/p1-preview-reading-contract.test.ts；容器查询本身 jsdom 算不出来，
 * 归《01》§6.5 的 Playwright 层。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import {
  renderDoc,
  renderFullHtml,
  decorateTables,
  clearPreviewCache,
  type PreviewOptions,
} from "../src/preview/renderer.js";
import { PreviewPipeline } from "../src/preview/pipeline.js";
import { setBridge } from "../src/bridge/index.js";
import { createWebBridge } from "../src/bridge/web.js";

const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };

/** Render a markdown source into a detached block host, like `patchBlocks` would produce. */
function mount(src: string, o: PreviewOptions = BASE): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = renderDoc(src, o)
    .blocks
    .map((b) => b.html)
    .join("\n");
  return host;
}

const T3 = "| 构件 | 说明 | 数量 |\n| :-- | :-: | --: |\n| 构造 | 建 | 1 |\n| 拆解 | 拆 | 2 |";

beforeEach(() => {
  clearPreviewCache();
});

describe("decorateTables wraps each table for horizontal scrolling", () => {
  it("moves the table into a .table-scroll box", () => {
    const host = mount(T3);
    expect(host.querySelector(".table-scroll")).toBeNull(); // render output is wrapper-free
    expect(decorateTables(host)).toBe(1);
    const wrap = host.querySelector("div.table-scroll");
    expect(wrap).not.toBeNull();
    expect(wrap!.parentElement).toBe(host);
    expect(wrap!.querySelector("table")).not.toBeNull();
    // the wrapper replaces the table in the flow — it must not be appended after it
    expect([...host.children].map((c) => c.className)).toEqual(["table-scroll"]);
  });

  it("keeps the alignment classes the sanitizer produced", () => {
    // FR-pv-04: alignment arrives as a class, never inline style. Decoration must not
    // rewrite the cells, or the 「列名：值」 label would arrive with the alignment lost.
    const host = mount(T3);
    decorateTables(host);
    expect(host.querySelector("td.mditor-al-left")?.textContent).toBe("构造");
    expect(host.querySelector("td.mditor-al-center")?.textContent).toBe("建");
    expect(host.querySelector("td.mditor-al-right")?.textContent).toBe("1");
    expect(host.innerHTML).not.toContain("style=");
  });

  it("is idempotent: a second pass finds the tables already wrapped", () => {
    // §7.4.1 — the decorators run per touched block, and a reused block is *not* touched.
    // So re-running must be a no-arg-safe no-op, otherwise an unchanged table would gain
    // a wrapper per patch and the scroll box would nest.
    const host = mount(T3);
    expect(decorateTables(host)).toBe(1);
    const first = host.querySelector(".table-scroll");
    expect(decorateTables(host)).toBe(0);
    expect(decorateTables(host)).toBe(0);
    expect(host.querySelectorAll(".table-scroll")).toHaveLength(1);
    expect(host.querySelector(".table-scroll")).toBe(first);
  });

  it("wraps every table in the block, each in its own box", () => {
    const host = mount(`${T3}\n\n左 | 右\n| - | - |\n| a | b |`);
    expect(host.querySelectorAll("table")).toHaveLength(2);
    expect(decorateTables(host)).toBe(2);
    expect(host.querySelectorAll(":scope > .table-scroll")).toHaveLength(2);
    for (const w of host.querySelectorAll(".table-scroll")) expect(w.querySelectorAll("table")).toHaveLength(1);
  });

  it("does not double-wrap a table nested inside another table's cell", () => {
    // Markdown cannot nest a pipe table, but raw HTML can (`rawHtml: true`). The guard is
    // `parent.closest(".table-scroll")`, which also means an outer table's *own* wrapper
    // must never be counted as the nested table's.
    const host = document.createElement("div");
    host.innerHTML =
      "<table><tbody><tr><td>outer<table><tbody><tr><td>inner</td></tr></tbody></table></td></tr></tbody></table>";
    expect(decorateTables(host)).toBe(1);
    expect(host.querySelectorAll(":scope > .table-scroll")).toHaveLength(1);
    expect(host.querySelectorAll(".table-scroll")).toHaveLength(1);
    expect(host.querySelectorAll("table")).toHaveLength(2);
  });
});

describe("decorateTables stamps the 列名 onto each body cell", () => {
  /** Every body row's `data-md-col`, as the stacked-card CSS reads it. */
  const labels = (host: Element): string[][] =>
    [...host.querySelectorAll("tbody > tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.getAttribute("data-md-col") ?? ""),
    );

  it("gives every cell the text of its own header", () => {
    const host = mount(T3);
    decorateTables(host);
    expect(labels(host)).toEqual([
      ["构件", "说明", "数量"],
      ["构件", "说明", "数量"],
    ]);
  });

  it("labels the header row's cells nothing", () => {
    // The stacked band hides `thead`; printing a label on a `th` too would double the name.
    const host = mount(T3);
    decorateTables(host);
    for (const th of host.querySelectorAll("th")) expect(th.hasAttribute("data-md-col")).toBe(false);
  });

  it("drops inline markup from a column name", () => {
    // 「列名：值」 is painted with `content:`, which cannot render markup — a name copied
    // from `innerHTML` would print the tags on every card.
    const host = mount("| **说明** | 数量 |\n| :-: | :-: |\n| a | 1 |");
    decorateTables(host);
    expect(labels(host)).toEqual([["说明", "数量"]]);
  });

  it("collapses whitespace runs and trims a column name", () => {
    const host = document.createElement("div");
    host.innerHTML =
      "<table><thead><tr><th>  甲\n   乙  </th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>";
    decorateTables(host);
    expect(host.querySelector("td")!.getAttribute("data-md-col")).toBe("甲 乙");
  });

  it("leaves a cell without a matching header unlabelled", () => {
    // A ragged row (more cells than headers) must fall into the CSS's
    // `td:not([data-md-col])::before{content:none}` branch, not print 「：」.
    const host = document.createElement("div");
    host.innerHTML =
      "<table><thead><tr><th>甲</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>";
    decorateTables(host);
    const cells = [...host.querySelectorAll("td")];
    expect(cells[0]!.getAttribute("data-md-col")).toBe("甲");
    expect(cells[1]!.hasAttribute("data-md-col")).toBe(false);
  });

  it("skips the labels entirely when the header row is blank", () => {
    // `|   |   |` is legal GFM. A card reading 「： 值」 is worse than no label, and the
    // stylesheet already has a `data-md-col=""` branch for it.
    const host = mount("|  |  |\n| :-: | :-: |\n| a | b |");
    decorateTables(host);
    expect(host.querySelectorAll(".table-scroll")).toHaveLength(1); // scroll box still needed
    for (const td of host.querySelectorAll("td")) expect(td.hasAttribute("data-md-col")).toBe(false);
  });

  it("survives a table with no thead at all", () => {
    const host = document.createElement("div");
    host.innerHTML = "<table><tbody><tr><td>only</td></tr></tbody></table>";
    expect(decorateTables(host)).toBe(1);
    expect(host.querySelector(".table-scroll table")).not.toBeNull();
    expect(host.querySelector("td")!.hasAttribute("data-md-col")).toBe(false);
  });
});

describe("the table decoration stays out of the rendered output", () => {
  it("leaves the block html and the export seam wrapper-free", () => {
    // The cache is keyed by content and shared with `renderFullHtml()` / M9 export
    // (FR-pv-06). A wrapper written into `b.html` would leak a preview-only concern —
    // and, worse, a *cached* block would carry a stale one into the exported file.
    const before = renderDoc(T3, BASE).blocks.map((b) => b.html).join("\n");
    const host = document.createElement("div");
    host.innerHTML = before;
    decorateTables(host);
    const after = renderDoc(T3, BASE).blocks.map((b) => b.html).join("\n");
    expect(after).toBe(before);
    expect(after).not.toContain("table-scroll");
    expect(renderFullHtml(T3, BASE)).not.toContain("table-scroll");
    expect(renderFullHtml(T3, BASE)).not.toContain("data-md-col");
  });
});

describe("the decorator inside PreviewPipeline", () => {
  const DOC = "# Title\n\nfirst para\n\n| 构件 | 数量 |\n| :-- | --: |\n| 构造 | 1 |\n| 拆解 | 2 |\n\nlast para";

  let p: PreviewPipeline;
  let root: HTMLElement;

  beforeEach(() => {
    setBridge(createWebBridge({ seed: {} }));
    p = new PreviewPipeline();
    root = document.createElement("div");
    p.attachRoot(root, "/docs");
  });

  afterEach(() => {
    p.cancel();
  });

  /** Every `.table-scroll` in the root — one per table, never nested. */
  const boxes = (): HTMLDivElement[] => [...root.querySelectorAll<HTMLDivElement>(".table-scroll")];

  it("wraps the table as the blocks land in the DOM", () => {
    p.render(DOC, BASE);
    expect(boxes()).toHaveLength(1);
    const block = root.querySelector(".preview-block:has(table)");
    expect(block?.firstElementChild?.className).toBe("table-scroll");
    expect([...(block?.querySelectorAll("td[data-md-col]") ?? [])].map((td) => td.getAttribute("data-md-col")))
      .toEqual(["构件", "数量", "构件", "数量"]);
  });

  it("reuses the block without re-wrapping on an identical render", () => {
    p.render(DOC, BASE);
    p.render(DOC, BASE);
    expect(p.stats.cached).toBe(4);
    expect(p.stats.patch?.created).toBe(0);
    expect(p.stats.patch?.reused).toBe(4);
    expect(boxes()).toHaveLength(1);
    expect(root.querySelectorAll("table")).toHaveLength(1);
  });

  it("leaves an untouched table block decorated and unwrapped-again", () => {
    // FR-pv-05: the edit rewrites one block, and decorators run only on touched ones. The
    // table block is not touched — so its wrapper must survive purely because reuse keeps
    // the node. If reuse ever started rewriting innerHTML, this is where the wrapper dies.
    p.render(DOC, BASE);
    const block = root.querySelector(".preview-block:has(table)");
    p.render(DOC.replace("first para", "first paragraph"), BASE);
    expect(p.stats.rendered).toBe(1);
    // `key` is a content hash, so the edited paragraph is a *new* block: created here,
    // and the stale one removed — `updated` stays 0 because that counter is for a node
    // whose key survived while its markup did not (an anchor shift).
    expect(p.stats.patch?.created).toBe(1);
    expect(p.stats.patch?.removed).toBe(1);
    expect(p.stats.patch?.updated).toBe(0);
    expect(root.querySelector(".preview-block:has(table)")).toBe(block);
    expect(boxes()).toHaveLength(1);
  });

  it("re-decorates a rewritten table block without nesting", () => {
    p.render(DOC, BASE);
    p.render(DOC.replace("| 拆解 | 2 |", "| 拆解 | 2 |\n| 新增 | 3 |"), BASE);
    // The table block's content changed, so its node was rebuilt from cached html
    // (wrapper-free) and the decorator ran again on the fresh children: one table, one box.
    expect(p.stats.rendered).toBe(1);
    expect(root.querySelectorAll("table")).toHaveLength(1);
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]!.parentElement?.classList.contains("preview-block")).toBe(true);
    expect(boxes()[0]!.querySelector(".table-scroll")).toBeNull();
    expect([...root.querySelectorAll("td[data-md-col]")].map((td) => td.textContent)).toContain("新增");
  });

  it("removes the box with the block that owned it", () => {
    p.render(DOC, BASE);
    expect(boxes()).toHaveLength(1);
    p.render("# Title\n\nfirst para\n\nlast para", BASE);
    expect(boxes()).toHaveLength(0);
    expect(root.querySelectorAll("table")).toHaveLength(0);
  });
});
