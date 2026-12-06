/**
 * F-17 写作模式 (《01》 §3.3 / §6.3 「专注模式 / 打字机模式（可选，默认关闭）」).
 *
 * Both modes are *views* of the same document, never a second document and never a
 * rewrite of the user's chrome preferences:
 *
 * - `focusMode` suppresses the shell (侧栏 / 标签栏 / 状态栏 / minimap) and fades every
 *   block but the one holding the caret. 《00》 FR-ui-05 words it as 「隐藏侧栏/状态栏
 *   F11 沉浸」, so the suppression is a *render decision layered on top of*
 *   `showSidebar` / `showStatusbar` — switching focus mode off must hand back exactly the
 *   chrome the user configured, which is why nothing here ever patches those settings.
 * - `typewriterMode` keeps the caret's line vertically centred so the page never slides
 *   under the eyes.
 *
 * The numbers live here and are interpolated into the CodeMirror theme (裁决 19), so the
 * contract test can assert the figure itself rather than a hand-copied literal.
 */
/**
 * Opacity for every block except the caret's. 0.65 is the lowest step of the 0.05 ladder
 * where *dimmed body ink still clears AA 4.5:1 on the editor background in both palettes*
 * — light is the binding one (4.70 at 0.65, 4.03 at 0.60; dark is 5.98 at 0.65). A
 * prettier fade is available, but it would fail 《00》 FR-a11y's contrast floor for the
 * text the user can still read and edit, so `tests/p2-writing-mode.test.ts` pins it.
 */
export const FOCUS_DIM_OPACITY = 0.65;

/** `.cm-content` padding while typewriter mode is on: enough runway to centre line 1. */
export const TYPEWRITER_EDGE_PAD_VH = 45;

/** Re-centring below this many pixels is invisible, so it is not worth a transaction. */
export const TYPEWRITER_CENTER_TOLERANCE_PX = 2;

/** Chrome strips the shell renders. `true` = the strip is in the layout. */
export interface WritingShell {
  sidebar: boolean;
  tabbar: boolean;
  statusbar: boolean;
  minimap: boolean;
}

/**
 * Focus mode overlays the real preferences, so the answer is an `&&`, never a write.
 * Everything else — the width bands, the empty-workspace rule in `welcomeLayout` — keeps
 * deciding on its own terms.
 */
export function writingShell(focus: boolean, shell: WritingShell): WritingShell {
  if (!focus) return shell;
  return { sidebar: false, tabbar: false, statusbar: false, minimap: false };
}

/** What the editor extension needs to know, stripped of every unrelated setting. */
export interface WritingStyle {
  focus: boolean;
  typewriter: boolean;
}

/** The 默认关闭 style, shared so the kernel and the extension agree on what "off" is. */
export const WRITING_OFF: WritingStyle = { focus: false, typewriter: false };

/** Both switches off → the compartment holds no extension at all (默认关闭 是零成本). */
export function writingActive(style: WritingStyle): boolean {
  return style.focus || style.typewriter;
}

/**
 * A block is the run of non-blank lines around `line`. Blank lines separate paragraphs
 * (CommonMark) and a fenced code block contains no blank line, so a fence stays one block
 * and never splits mid-code. Deliberately *not* a syntax-tree query: live mode already
 * spends its budget on the tree, and focus mode has to behave identically in 源码 / 双栏 /
 * 直出, where no tree is decorated at all.
 */
export function blockBounds(lines: string[], line: number): { from: number; to: number } {
  if (!lines.length) return { from: 0, to: 0 };
  const at = Math.min(Math.max(line, 0), lines.length - 1);
  const blank = (i: number) => lines[i]!.trim() === "";
  if (blank(at)) return { from: at, to: at };
  let from = at;
  while (from > 0 && !blank(from - 1)) from--;
  let to = at;
  while (to < lines.length - 1 && !blank(to + 1)) to++;
  return { from, to };
}

/**
 * Blocks that stay at full strength: the caret's block plus every block the selection
 * touches — text the user is dragging through cannot fade out from under the pointer.
 * Returns de-duplicated `[from, to]` pairs in ascending order.
 */
export function undimmedBlocks(lines: string[], selFrom: number, selTo: number): [number, number][] {
  const out: [number, number][] = [];
  if (!lines.length) return out;
  const a = Math.min(Math.max(selFrom, 0), lines.length - 1);
  const b = Math.min(Math.max(selTo, 0), lines.length - 1);
  for (let i = a; i <= b; i++) {
    const bounds = blockBounds(lines, i);
    const last = out[out.length - 1];
    if (last && last[0] === bounds.from) continue;
    out.push([bounds.from, bounds.to]);
  }
  return out;
}

/**
 * Pixels the caret's line sits *below* the viewport centre (negative = above it).
 *
 * Coordinate space, same identity `outlineFollow.ts` documents: `blockTop` is document
 * space (0 = first line, `padTop` = the padding above it), `scrollTop` is the scroll
 * offset of the content box. Screen y of a document y is `docY + padTop - scrollTop`, so
 * the document y that currently sits mid-viewport is `scrollTop + H/2 - padTop`.
 *
 * Returning the delta instead of a boolean is what makes the rule testable: jsdom has no
 * layout (everything measures 0 → delta 0 → the view does not scroll), so the arithmetic
 * has to be asserted where numbers can be handed in.
 */
export function typewriterScrollDelta(g: {
  blockTop: number;
  blockHeight: number;
  scrollTop: number;
  viewportHeight: number;
  padTop: number;
}): number {
  const centre = g.blockTop + g.blockHeight / 2;
  return centre - (g.scrollTop + g.viewportHeight / 2 - g.padTop);
}
