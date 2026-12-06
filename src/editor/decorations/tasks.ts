/**
 * §6.4 row 7 — task list items: the exact 3-character marker `[ ]` / `[x]` is
 * replaced by a clickable checkbox widget. The document text is NOT touched by
 * the decoration; only a click writes `[x]`/`[ ]` back through the undo stack.
 */
import type { SyntaxNode } from "@lezer/common";
import type { DecoSpec, LiveContext } from "./spec.js";

/** true when `text` is a GFM task marker, with its checked state */
export function parseTaskMarker(text: string): { checked: boolean } | undefined {
  if (text === "[ ]") return { checked: false };
  if (text === "[x]" || text === "[X]") return { checked: true };
  return undefined;
}

export function decorateTask(node: SyntaxNode, ctx: LiveContext, out: DecoSpec[]): void {
  const marker = ctx.state.doc.sliceString(node.from, node.from + 3);
  const parsed = parseTaskMarker(marker);
  if (!parsed) return;
  out.push({
    op: "widget-replace",
    from: node.from,
    to: node.from + 3,
    widget: { kind: "task", from: node.from, checked: parsed.checked },
  });
}

/** the doc edit a checkbox click performs (kept pure so it is unit-testable) */
export function taskToggleChange(text: string, pos: number): { from: number; to: number; insert: string } | undefined {
  const marker = text.slice(pos, pos + 3);
  const parsed = parseTaskMarker(marker);
  if (!parsed) return undefined;
  return { from: pos + 1, to: pos + 2, insert: parsed.checked ? " " : "x" };
}
