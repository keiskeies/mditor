/**
 * §6.4 row 8 — links: the label stays (accent + underline), the square brackets
 * and `(url)` fade or vanish; hovering the span shows the target as a tooltip.
 *
 * Probe-verified tree shape: a `Link` node contains only `LinkMark`s (`[`, `]`,
 * `(`, `)`) and a `URL` node — the label text has **no node of its own**, so the
 * label range is derived from the bracket marks.
 */
import type { SyntaxNode } from "@lezer/common";
import { childNodes, markerSpec, type DecoSpec, type LiveContext } from "./spec.js";

export function linkParts(state: LiveContext["state"], node: SyntaxNode) {
  const marks = childNodes(node).filter((c) => c.name === "LinkMark");
  const url = childNodes(node).find((c) => c.name === "URL");
  const open = marks[0];
  const close = marks.find((m) => state.doc.sliceString(m.from, m.to) === "]");
  const labelFrom = open ? open.to : node.from;
  const labelTo = close ? close.from : node.to;
  return { marks, url, labelFrom, labelTo };
}

export function linkTarget(state: LiveContext["state"], node: SyntaxNode): string {
  const { url } = linkParts(state, node);
  return url ? state.doc.sliceString(url.from, url.to) : "";
}

export function decorateLink(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const { marks, url, labelFrom, labelTo } = linkParts(ctx.state, node);
  for (const mark of marks) markerSpec(ctx, mark.from, mark.to, "md-live-mark", out);
  if (url) markerSpec(ctx, url.from, url.to, "md-live-url", out);
  if (labelFrom < labelTo) out.push({ op: "mark", from: labelFrom, to: labelTo, cls: "md-live-link", priority: 1 });

  const target = linkTarget(ctx.state, node);
  if (target) {
    out.push({
      op: "mark",
      from: node.from,
      to: node.to,
      cls: "md-live-link-span",
      attrs: { title: target },
      priority: 3,
    });
  }
}
