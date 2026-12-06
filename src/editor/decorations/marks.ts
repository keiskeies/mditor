/**
 * §6.4 row 2 — inline emphasis family + inline code.
 * `**b** / *i* / ~~s~~ / \`code\``: the content gets the typographic treatment,
 * the *pair* markers fade (dim) or disappear from the display (hide).
 */
import type { SyntaxNode } from "@lezer/common";
import { childNodes, markerSpec, type DecoSpec, type LiveContext } from "./spec.js";

const CONTAINERS: Record<string, { cls: string; markCls: string; markNames: Set<string> }> = {
  StrongEmphasis: { cls: "md-live-strong", markCls: "md-live-strong-mark", markNames: new Set(["EmphasisMark"]) },
  Emphasis: { cls: "md-live-em", markCls: "md-live-em-mark", markNames: new Set(["EmphasisMark"]) },
  Strikethrough: { cls: "md-live-strike", markCls: "md-live-strike-mark", markNames: new Set(["StrikethroughMark"]) },
  InlineCode: { cls: "md-live-code", markCls: "md-live-code-mark", markNames: new Set(["CodeMark"]) },
};

export const INLINE_MARK_NODES = new Set(Object.keys(CONTAINERS));

export function decorateInline(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const conf = CONTAINERS[node.name];
  if (!conf) return;
  out.push({ op: "mark", from: node.from, to: node.to, cls: conf.cls, priority: 1 });
  for (const child of childNodes(node)) {
    if (conf.markNames.has(child.name)) markerSpec(ctx, child.from, child.to, conf.markCls, out);
  }
}
