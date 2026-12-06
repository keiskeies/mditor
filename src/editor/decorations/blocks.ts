/**
 * §6.4 rows 4–6 and 11–12 — blockquote, list markers, fenced code, thematic
 * break, raw HTML. Block-level marks stay *dimmed* rather than hidden wherever
 * hiding would erase the block's identity (fences, rules).
 *
 * Probe-verified tree shape: the second `>` of a multi-line quote is **not** a
 * direct child of `Blockquote` (it sits inside the lazy-continuation `Paragraph`),
 * so `QuoteMark` is handled by the dispatcher as its own node, not by scanning
 * the quote's children.
 */
import type { SyntaxNode } from "@lezer/common";
import { childNodes, eachLine, type DecoSpec, type LiveContext } from "./spec.js";

/** one line decoration per line the quote spans */
export function decorateQuote(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  eachLine(ctx.state.doc, node.from, node.to, (lineFrom) => out.push({ op: "line", from: lineFrom, cls: "md-live-quote" }));
}

export function decorateListItem(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  for (const child of childNodes(node)) {
    // §6.4 keeps column alignment, so the marker stays in flow and is styled —
    // replacing it with a bullet glyph would mis-align nested/ordered lists.
    if (child.name === "ListMark") out.push({ op: "mark", from: child.from, to: child.to, cls: "md-live-listmark", priority: 2 });
  }
}

/** `FencedCode` / `IndentedCodeBlock` — the fence node names in this parser */
export function decorateFence(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const doc = ctx.state.doc;
  const kids = childNodes(node);
  const info = kids.find((c) => c.name === "CodeInfo");
  const lang = info ? doc.sliceString(info.from, info.to).trim() : "";
  const firstLine = doc.lineAt(node.from).from;
  eachLine(doc, node.from, node.to, (lineFrom) => {
    out.push({
      op: "line",
      from: lineFrom,
      cls: "md-live-fence",
      attrs: lineFrom === firstLine && lang ? { "data-lang": lang } : undefined,
    });
  });
  // fence ticks and the info string are dimmed, never hidden: hiding them would
  // erase the block edge and the language badge
  for (const child of kids) {
    if (child.name === "CodeMark" || child.name === "CodeInfo") {
      out.push({ op: "mark", from: child.from, to: child.to, cls: "md-live-fence-mark", priority: 2 });
    }
  }
}

export function decorateRule(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  out.push({ op: "line", from: ctx.state.doc.lineAt(node.from).from, cls: "md-live-hr-line" });
  out.push({ op: "mark", from: node.from, to: node.to, cls: "md-live-hr", priority: 2 });
}

export function decorateHtml(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  if (node.name === "HTMLBlock") {
    eachLine(ctx.state.doc, node.from, node.to, (lineFrom) => out.push({ op: "line", from: lineFrom, cls: "md-live-html-line" }));
  }
  out.push({ op: "mark", from: node.from, to: node.to, cls: "md-live-html", priority: 1 });
}
