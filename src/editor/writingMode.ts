/**
 * F-17 写作模式 in the editor (《01》 §3.3 / §6.3).
 *
 * Two independent halves, both opt-in, layered on the *same* view through one Compartment
 * so a switch never rebuilds the buffer (《01》 §6.3 keeps 源码 / 双栏 / 直出 on one buffer):
 *
 * - 专注模式 adds one line class to every line outside the caret's block and styles it.
 *   Line decorations, not block widgets: CodeMirror throws on block decorations supplied
 *   by a plugin. And *opacity*, not colour: the dimmed line keeps whatever colour its mode
 *   already gave it — a live-mode heading, a syntax highlight and a source-mode heading
 *   fade identically, so the three modes cannot drift apart (§5.3.3).
 * - 打字机模式 gives `.cm-content` top/bottom runway and re-centres the caret's line when
 *   the caret *moves*. Scroll events are deliberately not an input: recentring in response
 *   to scroll is a feedback loop that fights the user's wheel.
 */
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import {
  FOCUS_DIM_OPACITY,
  TYPEWRITER_CENTER_TOLERANCE_PX,
  TYPEWRITER_EDGE_PAD_VH,
  typewriterScrollDelta,
  undimmedBlocks,
  type WritingStyle,
} from "../app/writingMode.js";

/** The class a dimmed line carries; the model owns the opacity it maps to. */
export const FOCUS_DIM_CLASS = "md-focus-dim";

/**
 * 打字机模式 needs the runway: without it the caret cannot reach the centre while it sits
 * in the first (or last) few lines, and the mode reads as "stops working near the edges".
 * `outlineFollow.ts` converts document y ↔ `scrollTop` through `documentPadding.top`, so
 * the new padding is read through that identity rather than assumed to still be `8px`.
 */
export function writingThemeRules(style: WritingStyle): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {};
  if (style.focus) {
    // `FOCUS_DIM_OPACITY` is interpolated, not copied by hand (裁决 19), so the theme
    // cannot disagree with the model about how faint "faint" is.
    rules[`.cm-line.${FOCUS_DIM_CLASS}`] = {
      opacity: String(FOCUS_DIM_OPACITY),
      transition: "opacity 120ms ease-out",
    };
  }
  if (style.typewriter) {
    rules[".cm-content"] = {
      paddingTop: `${TYPEWRITER_EDGE_PAD_VH}vh`,
      paddingBottom: `${TYPEWRITER_EDGE_PAD_VH}vh`,
    };
  }
  return rules;
}

/**
 * One line decoration per line outside the caret's/selection's block, limited to the
 * viewport: a 50k-line document must not build 50k ranges on every keystroke (§6.5 keeps
 * the keystroke budget at P95 ≤ 30ms).
 */
export function focusDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const first = state.doc.lineAt(view.viewport.from).number;
  const last = state.doc.lineAt(Math.min(view.viewport.to, state.doc.length)).number;
  const lines: string[] = [];
  for (let n = first; n <= last; n++) lines.push(state.doc.line(n).text);
  if (!lines.length) return Decoration.none;
  const sel = state.selection.main;
  const selFrom = state.doc.lineAt(sel.from).number;
  const selTo = state.doc.lineAt(sel.to).number;
  const lit = new Set<number>();
  // A selection scrolled out of the viewport must not light up the viewport edge it
  // happens to clamp against; it simply keeps nothing lit.
  if (selTo >= first && selFrom <= last) {
    const keep = undimmedBlocks(
      lines,
      Math.max(selFrom, first) - first,
      Math.min(selTo, last) - first,
    );
    for (const [from, to] of keep) for (let i = from; i <= to; i++) lit.add(i);
  }
  const builder = new RangeSetBuilder<Decoration>();
  for (let i = 0; i < lines.length; i++) {
    if (lit.has(i)) continue;
    const pos = state.doc.line(first + i).from;
    builder.add(pos, pos, Decoration.line({ class: FOCUS_DIM_CLASS }));
  }
  return builder.finish();
}

/** Keeps 专注模式 in sync with doc / selection / viewport without a reconfigure. */
class FocusPlugin {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = focusDecorations(view);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.selectionSet || update.viewportChanged) {
      this.decorations = focusDecorations(update.view);
    }
  }
}

const focusPlugin = ViewPlugin.define((view) => new FocusPlugin(view), {
  decorations: (p) => (p as FocusPlugin).decorations,
});

/**
 * Recentre after an update that moved the caret to another line or changed the text under
 * it. `updateListener`s run *after* CodeMirror has left the updating state (`updateState =
 * Idle` precedes the listener loop in `EditorView.update`), so dispatching here is legal.
 * The delta test is also what keeps this off the scroll path: with no layout to measure,
 * jsdom reports 0 for every figure, the delta is 0, and nothing is dispatched.
 */
export function typewriterRecentre(update: ViewUpdate): void {
  const before = update.startState.selection.main.head;
  const after = update.state.selection.main.head;
  const lineMoved =
    update.startState.doc.lineAt(before).number !== update.state.doc.lineAt(after).number;
  if (!lineMoved && !update.docChanged) return;
  const view = update.view;
  const block = view.lineBlockAt(after);
  const delta = typewriterScrollDelta({
    blockTop: block.top,
    blockHeight: block.height,
    scrollTop: view.scrollDOM.scrollTop,
    viewportHeight: view.scrollDOM.clientHeight,
    padTop: view.documentPadding.top,
  });
  if (Math.abs(delta) <= TYPEWRITER_CENTER_TOLERANCE_PX) return;
  view.dispatch({ effects: EditorView.scrollIntoView(after, { y: "center" }) });
}

/**
 * The feature as one extension value, so `writingCompartment.reconfigure()` is the only
 * thing settings touch. Both switches off → `[]`, which is why 默认关闭 costs nothing.
 */
export function writingModeExtension(style: WritingStyle) {
  if (!style.focus && !style.typewriter) return [];
  return [
    EditorView.theme(writingThemeRules(style)),
    style.focus ? focusPlugin : [],
    style.typewriter ? EditorView.updateListener.of(typewriterRecentre) : [],
  ];
}
