/**
 * Live (直出) mode — design doc §6.4.
 *
 * Same text buffer, same selection, same undo stack: everything here is a
 * *decoration view* derived from the syntax tree, so switching to/from Live can
 * never distort the document (the §9 M5 gate asserts byte-identity).
 *
 * Layering:
 *   decorations/*.ts   pure decisions over the syntax tree  (unit-testable)
 *   this file          CodeMirror view layer: viewport range, reveal affordance,
 *                      widgets, click handling, theme
 */
import { StateEffect, type EditorState, type Extension, type Range } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { collectLiveDecorations, liveRange } from "./decorations/collect.js";
import { revealedLines, type LiveContext, type MarkerMode, type WidgetSpec } from "./decorations/spec.js";
import { taskToggleChange } from "./decorations/tasks.js";
import { FOCUS_DIM_OPACITY } from "../app/writingMode.js";

export interface LiveOptions {
  /** §6.4 `liveHideMarkers`: dim (default) or hide the syntax markers */
  markers?: MarkerMode;
  /** directory of the document, for relative image src (FR-pv-03) */
  docDir?: string;
  /** absolute local path -> viewable URL (asset protocol) */
  assetUrl?: (absPath: string) => string;
}

/** §6.4: markers come back under the caret, and fade 150 ms after it leaves. */
const FADE_MS = 150;

const liveRevealTick = StateEffect.define<null>();

class TaskWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly checked: boolean,
  ) {
    super();
  }
  override eq(other: WidgetType): boolean {
    return other instanceof TaskWidget && other.from === this.from && other.checked === this.checked;
  }
  override toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "md-live-checkbox";
    box.dataset.mdTask = String(this.from);
    // M4 lesson B28: never `disabled` — a real browser dispatches no click to a
    // disabled input, which is exactly the bug the preview checkbox had.
    box.tabIndex = 0;
    // `click` — not `mousedown` — is the one event every input path funnels
    // through: mouse, touch, Space/Enter on a focused checkbox, and UIA
    // TogglePattern (screen readers / assistive clicks, exe smoke B36).
    // preventDefault stops the native flip; the visual state comes from the
    // document via the next decoration pass.
    box.addEventListener("click", (e) => {
      e.preventDefault();
      this.toggle(view);
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== " " && e.key !== "Enter") return;
      // Native checkbox activation would fire click on keyup; jsdom and some
      // AT paths skip that, so trigger the toggle directly and suppress the
      // default to keep it single-shot.
      e.preventDefault();
      this.toggle(view);
    });
    // B36: assistive tech (UIA TogglePattern, screen-reader "check") flips the
    // native state WITHOUT a DOM click. `input` always fires on a real state
    // change, so reconcile there too; the doc is the single source of truth —
    // the next decoration pass rebuilds `checked` from `[ ]`/`[x]` either way.
    box.addEventListener("input", () => this.toggle(view));
    return box;
  }
  private toggle(view: EditorView): void {
    const change = taskToggleChange(view.state.doc.toString(), this.from);
    if (!change) return;
    view.focus();
    view.dispatch({ changes: change, selection: { anchor: change.from } });
  }
  override get estimatedHeight(): number {
    return 20;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly spec: Extract<WidgetSpec, { kind: "image" }>) {
    super();
  }
  override eq(other: WidgetType): boolean {
    return other instanceof ImageWidget && other.spec.url === this.spec.url && other.spec.pos === this.spec.pos && other.spec.src === this.spec.src;
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "md-live-img-wrap";
    wrap.dataset.mdImg = String(this.spec.pos);
    if (this.spec.url) {
      const img = document.createElement("img");
      img.className = "md-live-img";
      img.src = this.spec.url;
      img.alt = this.spec.alt || this.spec.src;
      img.setAttribute("loading", "lazy");
      // CM measured the line with `estimatedHeight` before the bytes arrived;
      // re-measure when the real size is known so the viewport math stays true.
      img.addEventListener("load", () => view.requestMeasure());
      img.addEventListener("error", () => view.requestMeasure());
      wrap.appendChild(img);
    } else {
      const ph = document.createElement("span");
      ph.className = "md-live-img-missing";
      ph.textContent = this.spec.src || this.spec.alt || "img";
      wrap.appendChild(ph);
    }
    // §6.4: clicking the widget brings the source back for editing (the caret
    // landing on that line is what triggers the reveal rule).
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.focus();
      view.dispatch({ selection: { anchor: this.spec.pos, head: this.spec.pos + 1 } });
    });
    return wrap;
  }
  override get estimatedHeight(): number {
    // Block row: match the CSS cap (200px + margins) so offscreen scroll math
    // is close to the measured height; requestMeasure on load corrects it.
    return 204;
  }
}

/** force a redraw once the 150 ms fade window closes */
class LiveValue {
  decorations: DecorationSet;
  private revealed: Set<number>;
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private view: EditorView,
    private opts: LiveOptions,
  ) {
    this.revealed = revealedLines(view.state);
    this.decorations = this.compute(view.state);
  }

  /** `EditorView.destroyed` is private; track our own lifetime instead */
  private dead = false;

  update(update: ViewUpdate): void {
    const tick = update.transactions.some((t) => t.effects.some((e) => e.is(liveRevealTick)));
    if (update.selectionSet) {
      const current = revealedLines(update.state);
      // keep the lines being left visible until the fade window closes
      this.revealed = new Set([...this.revealed, ...current]);
      this.scheduleFade(update.view, current);
    }
    if (update.docChanged || update.viewportChanged || update.selectionSet || tick) {
      this.decorations = this.compute(update.state);
    }
  }

  destroy(): void {
    this.dead = true;
    if (this.fadeTimer) clearTimeout(this.fadeTimer);
    this.fadeTimer = null;
  }

  private scheduleFade(view: EditorView, current: Set<number>): void {
    if (this.fadeTimer) clearTimeout(this.fadeTimer);
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = null;
      if (this.dead) return;
      const changed = this.revealed.size !== current.size;
      this.revealed = current;
      if (changed) view.dispatch({ effects: liveRevealTick.of(null) });
    }, FADE_MS);
  }

  private compute(state: EditorState): DecorationSet {
    const vp = this.view.viewport;
    const range = liveRange(state, vp.from, vp.to);
    const ctx: LiveContext = {
      state,
      from: range.from,
      to: range.to,
      markers: this.opts.markers ?? "dim",
      revealed: this.revealed,
      docDir: this.opts.docDir,
      assetUrl: this.opts.assetUrl,
    };
    const built: Range<Decoration>[] = [];
    for (const spec of collectLiveDecorations(ctx)) {
      switch (spec.op) {
        case "mark":
          built.push(Decoration.mark({ class: spec.cls, attributes: spec.attrs, priority: spec.priority ?? 0 }).range(spec.from, spec.to));
          break;
        case "hide":
          built.push(Decoration.replace({}).range(spec.from, spec.to));
          break;
        case "line":
          built.push(Decoration.line({ class: spec.cls, attributes: spec.attrs }).range(spec.from, spec.from));
          break;
        case "widget-after":
          built.push(Decoration.widget({ widget: makeWidget(spec.widget), side: 1 }).range(spec.pos));
          break;
        case "widget-replace":
          built.push(Decoration.replace({ widget: makeWidget(spec.widget), side: 1 }).range(spec.from, spec.to));
          break;
      }
    }
    built.sort((a, b) => a.from - b.from || b.to - a.to);
    return Decoration.set(built, true);
  }
}

function makeWidget(spec: WidgetSpec): WidgetType {
  return spec.kind === "task" ? new TaskWidget(spec.from, spec.checked) : new ImageWidget(spec);
}

/** §6.4 decoration styling. Only design tokens are used, with the same fallbacks
 *  the source-mode highlight style uses, so the two modes cannot drift (§5.3.3).
 *  §5.2.3: live mode speaks the *preview's* semantic language, so a heading is body
 *  ink + size/weight here exactly as it is in the preview (§5.3.5) — the accent hue
 *  stays reserved for links and focus, which is what stops split ↔ live from
 *  re-colouring the same document (F-07). */
const liveTheme = EditorView.baseTheme({
  ".cm-line.md-live-h1": { fontSize: "1.6em", fontWeight: "700", color: "var(--fg, #d9dee5)" },
  ".cm-line.md-live-h2": { fontSize: "1.4em", fontWeight: "700", color: "var(--fg, #d9dee5)" },
  ".cm-line.md-live-h3": { fontSize: "1.25em", fontWeight: "700", color: "var(--fg, #d9dee5)" },
  ".cm-line.md-live-h4": { fontSize: "1.1em", fontWeight: "700", color: "var(--fg, #d9dee5)" },
  ".cm-line.md-live-h5": { fontSize: "1em", fontWeight: "700", color: "var(--fg, #d9dee5)" },
  ".cm-line.md-live-h6": { fontSize: "1em", fontWeight: "700", color: "var(--fg-dim, #9aa5b1)" },
  ".md-live-mark": { opacity: "0.45" },
  ".md-live-strong": { fontWeight: "700" },
  ".md-live-strong-mark": { fontWeight: "400", fontSize: "0.85em", opacity: "0.4" },
  ".md-live-em": { fontStyle: "italic" },
  ".md-live-em-mark": { fontStyle: "normal", fontSize: "0.85em", opacity: "0.4" },
  ".md-live-strike": { textDecoration: "line-through" },
  ".md-live-strike-mark": { textDecoration: "none", fontSize: "0.85em", opacity: "0.4" },
  ".md-live-code": {
    background: "var(--bg-active, #353c45)",
    color: "var(--syn-code, #e06c75)",
    borderRadius: "var(--radius, 6px)",
    padding: "0 2px",
  },
  ".md-live-code-mark": { opacity: "0.4" },
  ".md-live-link": { color: "var(--syn-link, #56b6c2)", textDecoration: "underline" },
  ".md-live-url": { opacity: "0.45" },
  ".md-live-img-src": { opacity: "0.4" },
  ".md-live-pipe": { opacity: "0.35" },
  ".md-live-listmark": { color: "var(--accent, #61afef)", fontWeight: "700" },
  ".cm-line.md-live-quote": { borderLeft: "2px solid var(--accent, #61afef)", background: "var(--bg-hover, #2c323a)", paddingLeft: "6px" },
  // R-10 (§5.10): the static fill is gone. 《00》 §6.4:496 asks for
  // 「单元格按 monospace 对齐 + 分隔行淡化 + hover 行列高亮」 — the row highlight
  // is a *hover* affordance, so a table at rest should read as content with a
  // frame, not as a painted band. The frame is one 1px `--border` rule at the
  // first line and one at the last (the same treatment `.cm-line.md-live-hr-line`
  // gives a rule); the delimiter row keeps its fade; the row under the pointer
  // gets `--bg-hover` via `hoverLinePlugin` and loses it on leave. Tokens and
  // fallbacks are the ones already used by the border/hover rules above.
  ".cm-line.md-live-table-first": { borderTop: "1px solid var(--border, #3b424b)" },
  ".cm-line.md-live-table-last": { borderBottom: "1px solid var(--border, #3b424b)" },
  ".cm-line.md-live-table-delim": { opacity: "0.5" },
  ".cm-line.md-live-table-hover": { background: "var(--bg-hover, #2c323a)" },
  ".cm-line.md-live-fence": { background: "var(--bg-tabs, #16181c)", position: "relative" },
  // R-04 (§5.4 方案 B): frontmatter keeps its text but reads as metadata. The dim value is
  // `FOCUS_DIM_OPACITY` — the editor's one documented answer to "how faint is de-emphasised"
  // (裁决 19) — so a metadata block and a non-focused line cannot disagree about what faint
  // looks like. A second number here would be a second ladder to keep in step.
  ".cm-line.md-live-meta": { opacity: String(FOCUS_DIM_OPACITY) },
  ".cm-line.md-live-fence[data-lang]::after": {
    content: "attr(data-lang)",
    position: "absolute",
    right: "8px",
    top: "0",
    fontSize: "0.8em",
    color: "var(--fg-dim, #9aa5b1)",
  },
  ".md-live-fence-mark": { opacity: "0.5" },
  ".md-live-hr": { opacity: "0" },
  ".cm-line.md-live-hr-line::after": { content: "''", display: "block", borderBottom: "1px solid var(--border, #3b424b)" },
  ".cm-line.md-live-html-line": { opacity: "0.7" },
  ".md-live-html": { color: "var(--syn-comment, #8793a1)" },
  ".md-live-checkbox": {
    width: "1em",
    height: "1em",
    margin: "0 2px",
    verticalAlign: "-0.15em",
    cursor: "pointer",
    accentColor: "var(--accent, #61afef)",
  },
  // Block, not inline-block: a 200px inline-block grows the line box and the
  // baseline math drags the source text to the bottom of it (exe smoke). A
  // block widget renders the image on its own row *below* the source line —
  // Typora/VS Code behaviour — and keeps the gutter aligned with the text.
  ".md-live-img-wrap": { display: "block", margin: "2px 0 2px 6px" },
  ".md-live-img": {
    maxHeight: "200px",
    maxWidth: "80%",
    verticalAlign: "top",
    borderRadius: "var(--radius, 6px)",
    border: "1px solid var(--border, #3b424b)",
  },
  ".md-live-img-missing": {
    opacity: "0.6",
    border: "1px dashed var(--border, #3b424b)",
    borderRadius: "var(--radius, 6px)",
    padding: "0 4px",
  },
});

export function livePreviewExtension(opts: LiveOptions = {}): Extension {
  return [
    ViewPlugin.define(
      (view) => new LiveValue(view, opts),
      { decorations: (v) => (v as LiveValue).decorations },
    ),
    hoverLinePlugin,
    liveTheme,
  ];
}

/**
 * R-10 — the 「hover 行列高亮」 half of 《00》 §6.4:496 「单元格按 monospace 对齐 +
 * 分隔行淡化 + hover 行列高亮」 (second-round doc §5.10).
 *
 * Style only: this plugin never touches text, decoration ranges or editability.
 * It paints one class (`md-live-table-hover`) on the line under a *mouse*
 * pointer, and only on lines the table decorator already marked
 * `md-live-table`.
 *
 * Redundancy contract (§5.10 「行号未变直接 return」), cheapest first:
 *  1. the listener only queues work when the raw clientY differs from the last
 *     processed position — a jittering pointer that never crosses a line costs
 *     one integer compare per event;
 *  2. events are rAF-coalesced the way `preview/syncheight.ts` coalesces them
 *     (at most one geometry read + dispatch per frame, however many moves
 *     arrive in it);
 *  3. after resolving the line, an unchanged line number returns without ever
 *     building decorations, so a same-line move dispatches nothing;
 *  4. the repaint is an EMPTY transaction (`dispatch({})`) — document, selection
 *     and history never move — and only when the set actually changed. It is
 *     queued as a microtask because `setLine` also runs from `update()` (scroll
 *     / edit invalidation), where a synchronous dispatch would hit CodeMirror's
 *     "no update during an update" guard; the queue additionally coalesces
 *     several changes within one task into a single view update.
 *
 * Why `eventObservers` rather than a manual `contentDOM.addEventListener`:
 * CodeMirror attaches, routes and detaches them with the plugin's lifetime
 * (view dist wires `eventObservers` per plugin and removes them on destroy),
 * and an observer — unlike a handler — always runs and can never `preventDefault`,
 * which is exactly hover semantics: look, never intercept.
 *
 * Scroll safety: a stale hover line is a lie after the viewport moves, so on
 * `viewportChanged`/`geometryChanged` (the two ViewUpdate flags scroll and
 * layout flip — @codemirror/view 6.43 has no `scrollChanged`) the cached line
 * is dropped and re-resolved from the live pointer position next move, or
 * cleared if the pointer left the content area.
 *
 * Touch decision (§5.10 step 4): non-mouse pointers are ignored outright.
 * On a touch screen there is no persistent pointer, so any hover state a tap
 * left behind would be a highlight frozen over arbitrary text — the one
 * failure mode §5.10 calls out (「绝不允许点完留在某个状态上」is the same product
 * rule welcome/toasts follow). A tap therefore shows no row highlight at all,
 * which loses nothing: the tap already moves the caret, and `.cm-activeLine`
 * marks the caret's line.
 */
const hoverLinePlugin = ViewPlugin.fromClass(
  class {
    /** doc line number currently under the mouse, 0 = none */
    private line = 0;
    /** last processed pointer Y (CSS px, null = out of column); gates the rAF queue (§5.10) */
    private lastY: number | null = Number.NaN;
    /** raw Y of the most recent in-content move, for the scroll re-resolve */
    private pendingY: number | null = null;
    /** rAF handle; 0 = none pending (syncheight.ts coalescing idiom) */
    private raf = 0;
    /** a repaint dispatch is already queued for the current task */
    private repaintQueued = false;
    decorations: DecorationSet = Decoration.none;

    constructor(readonly view: EditorView) {
      // The observer must resolve positions against a measured layout; jsdom
      // and freshly-mounted views start unmeasured, same as syncheight needs.
      view.requestMeasure();
    }

    get hoverClass(): string {
      return "md-live-table-hover";
    }

    /** Public because the observer spec in `hoverLinePlugin` calls it through `this`. */
    onPointerMove(event: PointerEvent): void {
      // Touch decision, above: only a hovering pointer paints a row.
      if (event.pointerType && event.pointerType !== "mouse") return;
      const rect = this.view.contentDOM.getBoundingClientRect();
      // Outside the text column horizontally → treat as "pointer left the
      // table area": clear rather than clamp (§5.10 「移出即移除」). Vertically
      // we keep the event: posAtCoords tells us whether a Y above/below the
      // doc really has no line (viewport) or just no row (not a table).
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      const y = inside ? event.clientY : null;
      this.pendingY = y;
      // gate 1: same raw Y as the processed one → the resolved line cannot
      // have changed (the doc cannot reflow without a ViewUpdate, which
      // resets this cache), so do not even queue a frame.
      if (y === this.lastY) return;
      // gate 2: rAF coalescing — at most one resolve per frame.
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.resolve(this.pendingY);
      });
    };

    /** resolve a client Y to a table line and repaint if it changed */
    private resolve(clientY: number | null): void {
      // Consume the position BEFORE any early return: gate 1 compares against
      // lastY, and a cleared state must remember "null was processed", or the
      // pointer leaving and re-entering at the very same Y would never repaint.
      this.lastY = clientY;
      // Drop the stale frame cache and re-measure cheaply: after a scroll the
      // old clientY→line mapping is meaningless (the flag in `update()` does
      // not know where the pointer is, only that the mapping moved).
      if (clientY == null) return this.setLine(0);
      const rect = this.view.contentDOM.getBoundingClientRect();
      if (clientY < rect.top || clientY > rect.bottom) return this.setLine(0);
      const pos = this.view.posAtCoords({ x: rect.left, y: clientY }, false);
      if (pos == null) return this.setLine(0);
      const line = this.view.state.doc.lineAt(pos);
      // Hover only exists on rows the table decorator claimed; the class
      // tokens come from the decoration pass, not from DOM reads, so a
      // not-yet-revealed viewport cannot report a table row.
      const isTable = lineTableClass(this.view.state, line.from) != null;
      this.setLine(isTable ? line.number : 0);
    }

    /**
     * §5.10 「移出即移除」: the pointer leaving the text column ends the hover
     * even if no further `pointermove` ever arrives (mouse out of the window).
     * `pointerleave` does not bubble, but CodeMirror attaches observers to the
     * content DOM itself, which is the event's target, so it is received.
     */
    onPointerLeave(): void {
      this.pendingY = null;
      // Force a full re-resolve if the pointer re-enters at the same Y.
      this.lastY = Number.NaN;
      this.setLine(0);
    }

    /** gate 3 + 4: same line → nothing to do; otherwise rebuild the set */
    private setLine(number: number): void {
      if (number === this.line) return;
      this.line = number;
      this.decorations = number
        ? Decoration.set(
            [Decoration.line({ class: this.hoverClass }).range(this.view.state.doc.line(number).from, this.view.state.doc.line(number).from)],
            true,
          )
        : Decoration.none;
      this.queueRepaint();
    }

    /**
     * Gate 4, above: the decoration set is plugin-owned, so mutating it draws
     * nothing until a view update re-runs the `decorations` facet function
     * (ViewDecorations.update → updateDeco → findChangedDeco diffs only the two
     * touched lines into the DOM). The empty transaction is what triggers that;
     * the microtask keeps it legal when we are called from `update()`, and a
     * dispatch that lands after `destroy()` is a no-op — `EditorView.update`
     * early-returns on `this.destroyed`.
     */
    private queueRepaint(): void {
      if (this.repaintQueued) return;
      this.repaintQueued = true;
      queueMicrotask(() => {
        this.repaintQueued = false;
        this.view.dispatch({});
      });
    }

    update(update: ViewUpdate): void {
      // Scroll/layout moved under a cached line → the mapping is stale.
      if (update.viewportChanged || update.geometryChanged) {
        this.lastY = Number.NaN;
        if (this.line) {
          // Re-resolve from the last known pointer position when we have one;
          // a table can scroll out from under a still pointer.
          const y = this.pendingY;
          queueMicrotask(() => {
            if (this.pendingY === y) this.resolve(y);
          });
        }
      }
      // The hover class is only meaningful while its line is a table row; if
      // an edit turned that row into prose, drop it. (Doc edits always surface
      // as a ViewUpdate, so this stays off the pointer path.)
      if (this.line && update.docChanged) {
        const stillTable =
          this.line <= update.state.doc.lines &&
          lineTableClass(update.state, update.state.doc.line(this.line).from) != null;
        if (!stillTable) this.setLine(0);
      }
    }

    destroy(): void {
      if (this.raf) cancelAnimationFrame(this.raf);
    }
  },
  {
    eventObservers: {
      pointermove(event) {
        this.onPointerMove(event);
      },
      pointerleave() {
        this.onPointerLeave();
      },
    },
    decorations: (v) => v.decorations,
  },
);

/**
 * Is the line starting at `from` a table row? Reads the same `md-live-table`
 * tokens decorateTable emits, via the live decoration pass this very plugin
 * coexists with — but computed from the *state*, so it never depends on the
 * line being rendered/revealed yet. A per-line regex over the raw text would
 * mis-flag indented prose or `|` inside fenced code; instead reuse the parser:
 * the markdown GFM table node is what decorateTable walks, so ask the tree.
 * `syntaxTree` is the incrementally-parsed snapshot the decorators themselves
 * use (collect.ts), keeping the answer consistent with the painted classes.
 */
function lineTableClass(state: EditorState, from: number): string | null {
  const tree = syntaxTree(state);
  if (!tree) return null;
  let found = false;
  tree.iterate({
    from,
    to: Math.min(from + 1, state.doc.length),
    enter: (node) => {
      if (node.name === "Table") {
        found = true;
        return false;
      }
      return undefined;
    },
  });
  return found ? "md-live-table" : null;
}
