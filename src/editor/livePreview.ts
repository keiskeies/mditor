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
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { collectLiveDecorations, liveRange } from "./decorations/collect.js";
import { revealedLines, type LiveContext, type MarkerMode, type WidgetSpec } from "./decorations/spec.js";
import { taskToggleChange } from "./decorations/tasks.js";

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
  ".cm-line.md-live-table": { background: "var(--bg-hover, #2c323a)" },
  ".cm-line.md-live-table-delim": { opacity: "0.5" },
  ".cm-line.md-live-fence": { background: "var(--bg-tabs, #16181c)", position: "relative" },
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
    liveTheme,
  ];
}
