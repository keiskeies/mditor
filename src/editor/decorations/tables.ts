/**
 * §6.4 row 10 — tables: 《00》 §6.4 (docs/design/00-设计需求文档.md:496) asks for
 * 「单元格按 monospace 对齐 + 分隔行淡化 + hover 行列高亮」. The static fill that
 * used to stand in for "table" is gone (R-10): the block now gets a 1px
 * `--border` rule at its first and last line (second-round doc §5.10), the
 * delimiter row keeps its fade, and the row highlight is a hover affordance
 * painted by `hoverLinePlugin` in livePreview.ts — never a static property of
 * the block. Text, decoration ranges and editability are untouched; the class
 * tokens below are style hooks only.
 *
 * The separators are real nodes in this parser (`TableDelimiter` — one per pipe,
 * plus one spanning the `| --- | --- |` row), so dimming them needs no text scan.
 */
import type { SyntaxNode } from "@lezer/common";
import { eachLine, type DecoSpec, type LiveContext } from "./spec.js";

const DELIMITER_ROW = /^[\s|:-]+$/;

export function decorateTable(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const doc = ctx.state.doc;
  // `eachLine` walks line starts from node.from to node.to; the first and last
  // lines it visits are the block's top and bottom rule (§5.10: 「block 首末行
  // 各加一条 1px --border 线」). A one-line table gets both tokens — the theme
  // stacks both borders on the same line, which is the correct reading of
  // "first and last".
  const rows: { lineFrom: number; cls: string }[] = [];
  eachLine(doc, node.from, node.to, (lineFrom) => {
    const line = doc.lineAt(lineFrom);
    const cls = DELIMITER_ROW.test(line.text) ? "md-live-table md-live-table-delim" : "md-live-table";
    rows.push({ lineFrom, cls });
  });
  rows.forEach((row, i) => {
    // first/last are separate tokens so the delimiter row can still be the
    // first row of the table (`| --- |` on line 1 is legal GFM) without losing
    // either treatment.
    const edge =
      (i === 0 ? " md-live-table-first" : "") +
      (i === rows.length - 1 ? " md-live-table-last" : "");
    out.push({ op: "line", from: row.lineFrom, cls: row.cls + edge });
  });
}

/** pipe separators — emitted by the parser inside TableHeader / TableRow / Table */
export function decorateTableDelimiter(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const doc = ctx.state.doc;
  // a node spanning a whole delimiter row (`| --- | --- |`) is handled by the
  // row class; only individual pipes get the pipe treatment
  if (doc.lineAt(node.from).from === doc.lineAt(node.to).from && doc.sliceString(node.from, node.to).length > 1) return;
  out.push({ op: "mark", from: node.from, to: node.to, cls: "md-live-pipe", priority: 2 });
}
