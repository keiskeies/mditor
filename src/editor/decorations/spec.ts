/**
 * Shared vocabulary for the Live-mode decoration engine (design doc §6.4).
 *
 * The engine is split so that the *decision* (which ranges get which treatment)
 * is a pure function over the syntax tree — `collectLiveDecorations` — and the
 * CodeMirror view layer only turns those descriptors into `Decoration`s. That is
 * what makes §6.4's per-element rules unit-testable without a DOM, and it keeps
 * the perf contract honest: the collector only ever walks `viewport ± buffer`.
 */
import type { EditorState, Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type MarkerMode = "dim" | "hide";

export interface LiveContext {
  state: EditorState;
  /** range actually walked (viewport grown by §6.4's ±50-line buffer) */
  from: number;
  to: number;
  markers: MarkerMode;
  /** line numbers whose syntax markers must stay visible (§6.4 editing affordance) */
  revealed: Set<number>;
  /** directory of the document, for resolving relative image src (FR-pv-03) */
  docDir?: string;
  /** absolute path -> viewable URL (asset protocol); absent in tests/web */
  assetUrl?: (absPath: string) => string;
}

export type WidgetSpec =
  | { kind: "task"; from: number; checked: boolean }
  | { kind: "image"; pos: number; alt: string; src: string; url?: string };

export type DecoSpec =
  | { op: "mark"; from: number; to: number; cls: string; attrs?: Record<string, string>; priority?: number }
  /** display-only removal (§6.4: replace 不删文本，只删显示) */
  | { op: "hide"; from: number; to: number }
  /** `from` is the START of the line the decoration applies to */
  | { op: "line"; from: number; cls: string; attrs?: Record<string, string> }
  | { op: "widget-after"; pos: number; widget: WidgetSpec }
  | { op: "widget-replace"; from: number; to: number; widget: WidgetSpec };

/** lines that the selection touches — their markers are never hidden (§6.4) */
export function revealedLines(state: EditorState): Set<number> {
  const out = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

export function isRevealed(ctx: LiveContext, pos: number): boolean {
  return ctx.revealed.has(ctx.state.doc.lineAt(pos).number);
}

/**
 * The one treatment decision that §6.4 states twice ("dim / hide"): a syntax
 * marker is either faded or display-hidden, **except on the line the caret is
 * on**, where it must come back so the user can edit it.
 */
export function markerSpec(ctx: LiveContext, from: number, to: number, dimCls: string, out: DecoSpec[]): void {
  if (from >= to) return;
  if (ctx.markers === "hide" && !isRevealed(ctx, from)) out.push({ op: "hide", from, to });
  else out.push({ op: "mark", from, to, cls: dimCls, priority: 2 });
}

/** every line spanned by [from,to], as line-decoration specs */
export function eachLine(doc: Text, from: number, to: number, fn: (lineFrom: number) => void): void {
  let line = doc.lineAt(from);
  for (;;) {
    fn(line.from);
    if (line.to >= to) break;
    line = doc.lineAt(Math.min(doc.length, line.to + 1));
  }
}

/** CSS class tokens are emitted verbatim into the theme; keep them static. */
export const LIVE_PREFIX = "md-live-";

/**
 * `SyntaxNode` exposes its children as a linked list (`firstChild` /
 * `nextSibling`), not an array — this is the shared adapter every element
 * module uses so the handlers read declaratively.
 */
export function childNodes(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}
