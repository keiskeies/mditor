/**
 * §6.4 row 9 — images: the `![alt](src)` source fades (dim) or is display-hidden
 * (hide) and an inline `<img>` widget (≤200px, lazy) follows it. Clicking the
 * widget puts the caret on that line, which — via the reveal rule — brings the
 * source back for editing.
 *
 * Sources resolve with the same rule as the preview (FR-pv-03): remote/data URLs
 * pass through, relative ones resolve against the document directory and are
 * handed to the caller's `assetUrl` (asset protocol). As with links, the alt text
 * has no syntax node — it is the span between the `![` and the `]` mark.
 */
import type { SyntaxNode } from "@lezer/common";
import { joinPath } from "../../fs/pathUtil.js";
import { isRevealed, type DecoSpec, type LiveContext } from "./spec.js";
import { linkParts } from "./links.js";

const REMOTE = /^(https?:|data:|blob:|asset:)/i;

/** absolute path or remote URL for a raw src, or undefined when unresolvable */
export function resolveImageSrc(raw: string, docDir?: string): string | undefined {
  const src = raw.trim().replace(/^<(.*)>$/, "$1");
  if (!src) return undefined;
  if (REMOTE.test(src)) return src;
  if (!docDir) return undefined;
  return joinPath(docDir, src);
}

export function imageSrcParts(state: LiveContext["state"], node: SyntaxNode): { src: string; alt: string } {
  const { url, labelFrom, labelTo } = linkParts(state, node);
  return {
    src: url ? state.doc.sliceString(url.from, url.to) : "",
    alt: state.doc.sliceString(labelFrom, labelTo),
  };
}

export function decorateImage(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const { src, alt } = imageSrcParts(ctx.state, node);
  const resolved = resolveImageSrc(src, ctx.docDir);
  const url = resolved && REMOTE.test(resolved) ? resolved : resolved && ctx.assetUrl ? ctx.assetUrl(resolved) : undefined;

  if (ctx.markers === "hide" && !isRevealed(ctx, node.from)) out.push({ op: "hide", from: node.from, to: node.to });
  else out.push({ op: "mark", from: node.from, to: node.to, cls: "md-live-img-src", priority: 1 });

  out.push({ op: "widget-after", pos: node.to, widget: { kind: "image", pos: node.from, alt, src, url } });
}
