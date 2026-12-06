/**
 * §6.4 row 10 — tables: rows get a grid-ish line treatment, the delimiter row
 * fades, and the cell separators fade so the cells read as a table.
 *
 * The separators are real nodes in this parser (`TableDelimiter` — one per pipe,
 * plus one spanning the `| --- | --- |` row), so dimming them needs no text scan.
 */
import type { SyntaxNode } from "@lezer/common";
import { eachLine, type DecoSpec, type LiveContext } from "./spec.js";

const DELIMITER_ROW = /^[\s|:-]+$/;

export function decorateTable(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const doc = ctx.state.doc;
  eachLine(doc, node.from, node.to, (lineFrom) => {
    const line = doc.lineAt(lineFrom);
    const cls = DELIMITER_ROW.test(line.text) ? "md-live-table md-live-table-delim" : "md-live-table";
    out.push({ op: "line", from: lineFrom, cls });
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
