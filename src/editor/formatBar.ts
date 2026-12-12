/**
 * C-11 (04 §5.7 / 裁决 57): 桌面选区浮动格式条.
 *
 * The desktop editor floats a small format bar over the *selection* (the way
 * Mark Text / Typora / iA Writer do — 04 §3 C-11 竞品对照), rendered as a
 * CodeMirror-6 tooltip via the `showTooltip` facet, exactly as §5.7 prescribes.
 * Every button runs an existing `edit.*` bus command through the same
 * `runCommand` path the mobile bar (mobileFormatBar, F-23) uses — a second
 * door onto 编辑, never a parallel formatter — so 〈00〉 §7.1 「命令是唯一动作面」
 * holds, the command census is untouched and 裁决 41 (no new accelerators)
 * cannot be broken from here (this file mounts no keymap at all).
 *
 * 硬约束 ruling (「只改标记符，不改选区内文本」): the bar floats over a
 * *selection*, so it offers ONLY the marker-level toggles that never rewrite
 * the selected text — `edit.bold` / `edit.italic` / `edit.inlineCode` /
 * `edit.link` / `edit.toggleTask`, all of which dispatch a pure `mdFormat`
 * toggle (toggleMarker / insertLink / toggleTask). Heading commands are
 * deliberately EXCLUDED: `setHeading` replaces a whole line (its ATX prefix),
 * which breaks 「只改标记符」 — unlike the mobile docked bar, which is not
 * selection-bound and may offer `edit.heading1`. This ruling distinguishes the
 * floating bar from the mobile bar; it lives in `FORMAT_BAR_CMDS` below where
 * the contract test quotes it.
 *
 * 选区内同一块 ruling (「选区非空且在同一块内」): “块” ends at a blank line, so the
 * selection must touch only non-blank lines — every line from `lineAt(from)` to
 * `lineAt(to - 1)` must be non-blank, where a whitespace-only line counts as
 * blank exactly like the repo's block model (`writingMode.ts` treats a blank
 * line as the block separator). Line-walking, rather than scanning the slice
 * for `/\n\s*\n/`, matters for selections that START on a blank line: the blank
 * line's own characters sit inside `[from, to)`, so "contains a blank-line
 * boundary" must read the whole touched range, not just an interior match.
 * Deliberately simple and predictable: no list-item / quote / ATX-start or
 * other syntax-tree subtleties are chased (a selection that drifts into a list
 * item past a blank line is exactly what the blank-line rule catches).
 *
 * Debounce ruling (250ms, per §5.7, same as the CM6 official example): a timer
 * is (re)started on each selection change and the tooltip is only committed
 * once the selection has held still for 250ms — a user dragging across text
 * does not want the bar chasing the caret. While a drag is in progress the
 * *previous* tooltip stays put (its position may be stale, but its buttons act
 * on the live selection, so a mid-drag click formats what the user is actually
 * selecting); only once the selection holds still does the bar settle at the
 * new end. When the selection empties or leaves the block, the bar hides
 * *immediately* — the debounced branch is short-circuited, so a collapse is
 * never felt as laggy.
 *
 * Desktop-only gate: the mobile shell has its own docked bar and a floating
 * tooltip must never appear alongside it. `getCachedUiMode()` is read on
 * EVERY selection/focus change AND at the moment the debounce timer fires,
 * not once at mount — the cache flips async (the first `resolveUiMode()`
 * writes the real value after a tick). The tooltip disappears when: the
 * selection empties, it leaves the block, the editor loses focus, or a mobile
 * UI mode is active.
 *
 * Focus ruling (same semantics as the mobile bar's rule 2, F-23): a button's
 * `mousedown` is `preventDefault()`ed — the default `mousedown` moves focus
 * out of CodeMirror and strands the DOM selection the bar floats over. The
 * bus command's own `formatWith` re-focuses after its dispatch, so the caret
 * lands back where the user left it and a second click formats the same span
 * again.
 *
 * Mounting ruling: a plain extension (no Compartment). The bar is mode- and
 * style-independent — 源码/双栏/直出 and every keymap style format identically —
 * so nothing ever reconfigures it; the kernel mounts it as a static sibling
 * (beside `codeLanguageCompletionExtension`, its nearest similarly-static
 * neighbour).
 *
 * ══ How the tooltip stays state-driven (why the machinery is split) ══
 * A ViewPlugin's `update()` runs while CodeMirror is mid-update
 * (`updateState == 2`), where a nested `view.dispatch` throws — so the plugin
 * may DECIDE and run timers but never dispatch. `EditorView.updateListener`s
 * run after the update has finished (`updateState == 0`; the precedent is
 * `typewriterRecentre` in writingMode.ts), so the immediate-hide commit goes
 * through one. A debounce timer is a macrotask and may dispatch from anywhere.
 * The committed tooltip is a StateField (`formatBarTooltipField`) read by
 * `showTooltip.compute` — the same shape the official `showHoverTooltipHost`
 * uses — so the facet value is fully derived from state, never side effect.
 */
import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, showTooltip, type Tooltip, type ViewUpdate } from "@codemirror/view";
import { getCachedUiMode } from "../app/mobileMode.js";
import { commands, runCommand } from "../app/commands.js";

/**
 * The debounce window (§5.7, “同 CM6 官方示例”). 250ms is short enough that a
 * deliberate selection never feels gated, yet long enough that a drag across a
 * line (which re-fires `selectionSet` within a frame) never shows the bar
 * mid-drag.
 */
export const FORMAT_BAR_DEBOUNCE_MS = 250;

/** the five glyphs the bar can draw (a strict subset of icons.tsx's IconKind) */
export type FormatGlyph = "bold" | "italic" | "code" | "link" | "task";

/**
 * The bar's own vocabulary — the 硬约束 ruling quoted in the header — in the
 * order a mouse reaches for it. Shares the mobile bar's (id : icon) shape but
 * EXCLUDES `edit.heading1`: headings are block rewrites (`setHeading`),
 * forbidden on a bar that floats over a selection by 「只改标记符」.
 */
export const FORMAT_BAR_CMDS: readonly { id: string; icon: FormatGlyph }[] = [
  { id: "edit.bold", icon: "bold" },
  { id: "edit.italic", icon: "italic" },
  { id: "edit.inlineCode", icon: "code" },
  { id: "edit.link", icon: "link" },
  { id: "edit.toggleTask", icon: "task" },
] as const;

/**
 * whether the current selection can host the bar (pure, unit-tested): a
 * non-empty SINGLE-range selection that touches no blank line (选区内同一块).
 */
export function canShowFormatBar(state: EditorState): boolean {
  if (state.selection.ranges.length !== 1) return false; // a multi-cursor edit is not one block
  const { from, to } = state.selection.main; // caret(1): from === to
  if (to <= from) return false;
  // every line the selection touches — `to - 1` so a caret at an end-of-line
  // never counts the next line — must be non-blank; one blank line among them
  // means the selection spans a block boundary. The selection may still be
  // “inside one block”, e.g. a trailing newline: "a\n" selects the whole first
  // line and lineAt(to-1) is still line 1, so it stays one block.
  const doc = state.doc;
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(Math.max(from, to - 1)).number;
  for (let n = first; n <= last; n++) {
    if (doc.line(n).text.trim() === "") return false;
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* glyph drawings. icons.tsx is the canonical art; this is a hard-copied
 * subset (Icon is a React component and the tooltip DOM is vanilla, and the
 * F-23 contract test pins icons.tsx's own source shape, so refactoring the
 * icon module to serve two renderers would break that test). If a glyph
 * changes, change it here AND in icons.tsx — the comment there says the same.
 * ------------------------------------------------------------------ */
const FORMAT_GLYPHS: Record<FormatGlyph, string> = {
  bold: '<path d="M7.5 4.5h5.2a3.75 3.75 0 0 1 0 7.5H7.5Z"/><path d="M7.5 12h6a3.75 3.75 0 0 1 0 7.5h-6Z"/>',
  italic: '<path d="M10.5 4.5h6M7.5 19.5h6M14.5 4.5l-5 15"/>',
  code: '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>',
  link: '<path d="M10.4 13.6a4.1 4.1 0 0 0 5.8.4l2.5-2.5a4.1 4.1 0 0 0-5.8-5.8l-1.2 1.2"/><path d="M13.6 10.4a4.1 4.1 0 0 0-5.8-.4l-2.5 2.5a4.1 4.1 0 0 0 5.8 5.8l1.2-1.2"/>',
  task: '<rect x="3.5" y="4.5" width="9" height="9" rx="2"/><path d="M5.8 9l1.9 1.9 3.2-3.4"/><path d="M15.5 8.5h5M3.5 17.5h17"/>',
};

/** build one icon as a standalone SVG (same 24-unit grid, `currentColor` strokes) */
function glyphSVG(kind: FormatGlyph, size: number): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-glyph", kind); // picks up the app.css `[data-glyph]` stroke rule
  svg.innerHTML = FORMAT_GLYPHS[kind];
  return svg;
}

/** build the tooltip DOM: one icon button per bus command, live enabled-state */
function formatBarTooltipDOM(): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "md-format-bar";
  dom.setAttribute("role", "toolbar");
  for (const { id, icon } of FORMAT_BAR_CMDS) {
    const on = commands.isEnabled(id);
    const label = commands.title(id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "md-format-bar__btn";
    btn.dataset.testid = `format-bar-${id}`;
    btn.dataset.enabled = on ? "1" : "0";
    if (!on) btn.setAttribute("aria-disabled", "true");
    btn.setAttribute("aria-label", label); // §5.4: icon-only control needs both
    btn.setAttribute("title", label);
    // Focus ruling (see header): preventDefault keeps the editor focused; the
    // bus command's formatWith re-focuses after dispatch anyway. The click runs
    // the SAME runCommand path as the mobile bar — no new StateCommand, no
    // accelerator, census untouched.
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => {
      if (!commands.isEnabled(id)) return;
      void runCommand(id);
    });
    btn.appendChild(glyphSVG(icon, FORMAT_BAR_ICON_PX));
    dom.appendChild(btn);
  }
  return dom;
}

/** a Tooltip for the *current* state — position tracked, DOM fresh per commit */
function tooltipFor(state: EditorState): Tooltip {
  const sel = state.selection.main;
  return {
    pos: sel.head,
    end: sel.to,
    create: () => ({ dom: formatBarTooltipDOM() }),
    // No arrow, no above: the bubble floats under the selection end and a
    // triangle pointing at text under an active selection is cosmetic noise;
    // the official CM tooltip example uses plain bubbles too.
    above: false,
    arrow: false,
  };
}

/* ------------------------------------------------------------------ */
/* the committed tooltip, as state                                       */
/* ------------------------------------------------------------------ */

const setBarTooltip = StateEffect.define<Tooltip | null>();

/** The currently committed tooltip (or null). The only writer is an effect. */
export const formatBarField = StateField.define<Tooltip | null>({
  create: () => null,
  update(val, tr) {
    for (const e of tr.effects) if (e.is(setBarTooltip)) return e.value;
    return val;
  },
});

/** showTooltip reads nothing but the field — the facet is purely state-derived */
const formatBarTooltipFacet = showTooltip.compute([formatBarField], (s) => s.field(formatBarField));

/** commit (or clear) the tooltip; no-ops when nothing would change */
function commitFormatBar(view: EditorView, tip: Tooltip | null): void {
  if (view.state.field(formatBarField) === tip) return;
  view.dispatch({ effects: setBarTooltip.of(tip) });
}

/* ------------------------------------------------------------------ */
/* the plugin: decisions + debounce timer (never dispatches)            */
/* ------------------------------------------------------------------ */

const pluginHideGate = (view: EditorView): boolean =>
  !canShowFormatBar(view.state) || getCachedUiMode() === "mobile" || !view.hasFocus;

class FormatBarPlugin {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** an immediate-hide was decided inside an update; the listener must commit it */
  private hidePending = false;

  constructor(view: EditorView) {
    this.schedule(view);
  }

  update(u: ViewUpdate): void {
    // re-decide on anything that can change the block / the gate: a doc edit
    // (a typed blank line splits the block), a selection move, a focus change.
    if (u.docChanged || u.selectionSet || u.focusChanged) this.schedule(u.view);
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
  }

  /** called by the updateListener after each update; true ⇒ commit null now */
  consumeHide(): boolean {
    const p = this.hidePending;
    this.hidePending = false;
    return p;
  }

  private schedule(view: EditorView): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Empty / cross-block selection, mobile UI or a blurred editor ⇒ hide
    // immediately, not after the debounce — a collapse must never feel laggy
    // (裁决 in §5.7: 「选区非空且在同一块内」 is a hard, not a debounced, condition).
    if (pluginHideGate(view)) {
      this.hidePending = true;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      // `view.destroyed` is editor-private; the public bar for "already
      // destroyed" is the DOM being disconnected (a destroyed view detaches
      // its contentDOM). jsdom-safe and matches the CM source's own check.
      if (!view.dom.isConnected) return;
      // Re-check the gate at fire time: the uiMode cache can flip async with no
      // editor update, and the selection might have changed underneath us. A
      // macrotask is a legal place to dispatch (updateState == 0), so a
      // fire-time hide commits directly instead of waiting for the next update.
      if (pluginHideGate(view)) {
        commitFormatBar(view, null);
        return;
      }
      // A show supersedes any earlier hide decision: an update that dropped the
      // selection flags hidePending via the listener, then a later selection
      // re-schedules — if the stale flag survived, the listener would commit
      // null right after this show and the bar would never appear.
      this.hidePending = false;
      const tip = tooltipFor(view.state);
      commitFormatBar(view, tip);
    }, FORMAT_BAR_DEBOUNCE_MS);
  }
}

const formatBarPlugin = ViewPlugin.fromClass(FormatBarPlugin);

/**
 * The hide-commit seam: runs after every update (updateState == 0) where the
 * plugin may only flag its intent, then dispatches the (state-only) clear.
 * A no-op dispatch (already null) is skipped, so this cannot loop.
 */
const formatBarHideListener = EditorView.updateListener.of((u) => {
  const p = u.view.plugin(formatBarPlugin);
  // Decided inside the plugin's update (mid-update, where dispatch throws);
  // committed here, after the update has finished. A no-op dispatch (already
  // null) is skipped so this cannot loop.
  if (p?.consumeHide()) commitFormatBar(u.view, null);
});

/* ------------------------------------------------------------------ */
/* styling — token-driven, follows the app's control language            */
/* ------------------------------------------------------------------ */

const FORMAT_BAR_BTN_PX = 28; // 28px desktop click box: below the 40px visual box the
// mobile 44px touch zone exists for (a pointer is not a thumb) but comfortably
// above the 24px floor for a hit target (SC 2.5.8 is a touch rule; the desk's
// own controls — toolbar rows — use ≤28px buttons); the p0-target-size suite
// only gates the mobile shell's buttons precisely because pointer targets need
// no 44px zone.
const FORMAT_BAR_ICON_PX = 16; // between the 14px chrome glyph and the 22px mobile glyph:
// a bar that floats over prose should read bigger than a menu row but not
// dwarf the text it annotates.

const formatBarTheme = EditorView.baseTheme({
  ".cm-tooltip.md-format-bar": {
    backgroundColor: "var(--bg-dialog, #22262c)",
    border: "1px solid var(--border, #3b424b)",
    borderRadius: "var(--radius-dialog, 8px)", // dialogs/popovers share this radius
    boxShadow: "var(--shadow, 0 8px 30px rgba(0, 0, 0, .45))",
    padding: "2px",
    display: "flex",
    gap: "2px",
    alignItems: "center",
    // mounted after the CM built-in tooltip theme, so these tie-break the
    // `&dark .cm-tooltip` background (StyleModule.mount reverses + concats)
  },
  ".md-format-bar__btn": {
    width: `${FORMAT_BAR_BTN_PX}px`,
    height: `${FORMAT_BAR_BTN_PX}px`,
    border: "none",
    background: "transparent",
    color: "var(--fg, #d9dee5)",
    display: "grid",
    placeItems: "center",
    borderRadius: "var(--radius, 6px)",
    cursor: "pointer",
    padding: "0",
  },
  ".md-format-bar__btn:hover": { backgroundColor: "var(--bg-hover, #2c323a)" },
  ".md-format-bar__btn:active": { backgroundColor: "var(--bg-active, #353c45)" },
  ".md-format-bar__btn:focus-visible": {
    // same indicator language as every shell control (§5.7 SC 2.4.7)
    outline: "2px solid var(--accent, #61afef)",
    outlineOffset: "-2px",
  },
  // FR-nav-06: an enabled-less format command reads inert instead of tappable
  ".md-format-bar__btn[data-enabled='0']": {
    color: "var(--fg-faint, #808c99)",
    cursor: "default",
  },
});

/** the feature as one extension value, mounted as a static sibling in kernel.ts */
export const formatBarExtension: Extension = [
  formatBarField,
  formatBarTooltipFacet,
  formatBarPlugin,
  formatBarHideListener,
  formatBarTheme,
];
