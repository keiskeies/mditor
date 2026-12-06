/**
 * §6.4 row 1 — headings.
 * `# H1` renders inline at 1.6em/1.4em/…; the `#` markers fade (dim) or vanish
 * from the display (hide) but are never deleted from the buffer.
 */
import type { SyntaxNode } from "@lezer/common";
import { childNodes, eachLine, markerSpec, type DecoSpec, type LiveContext } from "./spec.js";

export const HEADING_NODES = new Set([
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
]);

export function decorateHeading(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const level = node.name.endsWith("6") ? 6 : Number(node.name.replace(/\D/g, "")) || 1;
  eachLine(ctx.state.doc, node.from, node.to, (lineFrom) => {
    out.push({ op: "line", from: lineFrom, cls: `md-live-h md-live-h${Math.min(6, Math.max(1, level))}` });
  });
  for (const mark of childNodes(node)) {
    if (mark.name === "HeaderMark") markerSpec(ctx, mark.from, mark.to, "md-live-mark", out);
  }
}
