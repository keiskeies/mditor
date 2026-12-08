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
import { findFrontmatterLines } from "../../preview/blocks.js";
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

/**
 * R-04: frontmatter in Live mode. This is NOT a tree walk — lezer has no
 * frontmatter node (the block parses as HorizontalRule + Paragraph + setext
 * noise), so `collectLiveDecorations` runs it as a document-text pre-pass and
 * hands us the resolved line range. Every line in the range gets `md-live-meta`
 * (the dim treatment), and the opening fence gets the *same* `md-live-fence` +
 * `data-lang="YAML"` pair `decorateFence` emits for code fences: the language
 * badge is one CSS rule (`.cm-line.md-live-fence[data-lang]::after`) and a
 * frontmatter block is exactly a fence the user cannot give a language — it is
 * always YAML. Duplicating the badge CSS for a second class would be the magic
 * string this repo refuses.
 */
export function decorateFrontmatter(
  ctx: LiveContext,
  range: { startLine: number; endLine: number },
  out: DecoSpec[],
): void {
  const doc = ctx.state.doc;
  const firstLine = doc.line(range.startLine + 1); // range is 0-based; Text.line is 1-based
  const lastLine = Math.min(doc.lines, range.endLine + 1);
  for (let n = firstLine.number; n <= lastLine; n++) {
    const line = doc.line(n);
    // One line decoration per line: CodeMirror line decorations merge, but one
    // spec per line keeps the view layer's job trivial.
    // UX call (R-04): every line carries `md-live-fence`, not just the first —
    // the preview presents the same block as one framed box, and Live mode
    // should read it as one dimmed fenced region, not a fenced single line over
    // bare lines. `md-live-meta` adds the dim on top.
    const opening = n === firstLine.number;
    out.push({
      op: "line",
      from: line.from,
      cls: "md-live-meta md-live-fence",
      attrs: opening ? { "data-lang": "YAML" } : undefined,
    });
  }
}

/** frontmatter lookup over the live document, shared with the preview scanner */
export function frontmatterRange(ctx: LiveContext): { startLine: number; endLine: number } | null {
  const doc = ctx.state.doc;
  return findFrontmatterLines((i) => doc.line(i + 1).text, doc.lines);
}
