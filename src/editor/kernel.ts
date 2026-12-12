/**
 * CodeMirror-6 kernel factory (design doc §6.1 / §7.1).
 * One EditorView per tab; the three view modes are *reconfigurations of the
 * same view* (Compartments) — text, selection and history are shared
 * losslessly across source / split / live.
 */
import { Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import {
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
  rectangularSelection,
  crosshairCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  indentOnInput,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
} from "@codemirror/language";
import { highlightSelectionMatches } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";

import { findExtensions } from "./find/state.js";

import { TAB_COLUMNS, transformPastedText } from "./frEd11Model.js";
import { commonEditorKeymap, mdFormattingKeymap, sublimeLineKeymap } from "./mdKeys.js";
import { editorTheme, mdSyntaxHighlight, fontTheme } from "./cmTheme.js";
import { livePreviewExtension, type LiveOptions } from "./livePreview.js";
import { codeLanguageCompletionExtension } from "./codeLanguageCompletion.js";
import { formatBarExtension } from "./formatBar.js";
import { writingModeExtension } from "./writingMode.js";
import { WRITING_OFF, type WritingStyle } from "../app/writingMode.js";
import type { KeymapStyleName } from "../app/keymapModel.js";
import type { ViewMode } from "../app/settings.js";

/** Compartments: every mode/style change is a reconfigure of the SAME view. */
export const modeCompartment = new Compartment();
export const wrapCompartment = new Compartment();
export const guttersCompartment = new Compartment();
export const fontCompartment = new Compartment();
/** F-17: 专注 / 打字机模式 are a style, not a mode — one compartment so a switch never
 *  touches the buffer, the selection or the mode compartment. */
export const writingCompartment = new Compartment();
/** B37: the history() extension lives here so a document swap (load/reload)
 *  can drop and re-install it — historyField is a module singleton, so the
 *  field must actually LEAVE the state (phase 1) before a fresh, empty
 *  HistoryState is re-added (phase 2, together with the swap itself). */
export const historyCompartment = new Compartment();
/** C-09 (04 §5.5): the sublime-only line chords (`Alt+↑↓`, `Mod+Shift+D`,
 *  `Mod+Shift+Enter`) live in their own compartment so switching `keymapStyle`
 *  is one reconfigure of the SAME view — no remount, no buffer or selection
 *  loss. `default` mounts an empty keymap, so a style switch back and forth is
 *  lossless. See `sublimeLineKeymap` in mdKeys.ts for the 裁决. */
export const lineKeymapCompartment = new Compartment();
/** 「纯文本编辑」(2026-12-09): the *document's editing surface* — the whole set of
 *  extensions that say "this document is Markdown" (md syntax, the md formatting
 *  keymap, the fenced-code info completion) lives in one compartment, and the
 *  non-Markdown counterpart (a lazily-loaded native language, or plain text)
 *  swaps in through the same reconfigure. One compartment keeps the two surfaces
 *  mutually exclusive by construction and gives the swap a single seam. */
export const docSurfaceCompartment = new Compartment();

/** C-09: the style-resolved editor line keymap. Mounted in the constructor and
 *  swapped by `styleEffects`; bound (not escaped) identifiers keep the
 *  `sublimeLineKeymap` array a single known object for the contract tests. */
export function lineKeymapFor(style: KeymapStyleName): Extension {
  return style === "sublime" ? keymap.of(sublimeLineKeymap) : keymap.of([]);
}

/** Doc-surface extension for a Markdown document. */
export function markdownSurface(): Extension {
  return [
    markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
    keymap.of(mdFormattingKeymap),
    codeLanguageCompletionExtension,
  ];
}

/** Doc-surface extension for a non-Markdown document: pure text (no language
 *  mounted yet — the async load lands through `applyLanguage` on the same
 *  compartment). */
export function plainSurface(): Extension {
  return [];
}

/** Apply a new doc-surface to a mounted view (「纯文本编辑」). */
export function applyDocSurface(view: EditorView, surface: Extension): void {
  view.dispatch({ effects: [docSurfaceCompartment.reconfigure(surface)] });
}

/** "which mode": live adds in-editor decorations; source/split add none
 *  (split shares this very editor instance; the preview pane subscribes to it). */
export function modeExtensions(mode: ViewMode, live?: LiveOptions): Extension {
  return mode === "live" ? livePreviewExtension(live) : [];
}

export interface KernelOptions {
  doc: string;
  mode: ViewMode;
  /** §6.4 live-mode configuration (markers treatment + image resolution) */
  live?: LiveOptions;
  /**
   * 「纯文本编辑」(2026-12-09): the document's path, which decides whether the
   * editor mounts the Markdown surface or the plain-text one. Absent = untitled
   * buffer = Markdown (FR-file-04). Callers compute the md-membership verdict
   * through `isMarkdownForLanguage` (language.ts) so kernel and gating agree.
   */
  path?: string;
  /** true when `path` (or an untitled buffer) is a Markdown document */
  isMarkdown?: boolean;
  wordWrap: boolean;
  fontSize: number;
  lineHeight: number;
  fontFamily?: string;
  lineNumbers: boolean;
  /**
   * F-17 写作模式. Optional because a *style* must stay addable without breaking the nine
   * call sites that build these literals by hand (tests included); absent = both switches
   * off, which is what 默认关闭 means at the kernel level.
   */
  writing?: WritingStyle;
  /**
   * C-09: which editor keymap the style resolves to. Defaults to the product
   * default (`sublime`, matching `DEFAULT_SETTINGS.keymapStyle`) so the nine
   * hand-built literals — tests and app call sites — inherit the shipped
   * behaviour without naming the field.
   */
  keymapStyle?: KeymapStyleName;
  onChange?(info: { docChanged: boolean; selectionChanged: boolean }): void;
  onCursor?(info: { line: number; col: number }): void;
  /** mirror the applied state back to the session holder (design doc §7.3) */
  onViewUpdate?(view: EditorView, info: { docChanged: boolean }): void;
}

export function createState(opts: KernelOptions): EditorState {
  return EditorState.create({
    doc: opts.doc,
    extensions: [
      // core behaviour
      historyCompartment.of(history()),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      // FR-ed-11（拖放选区）: a caret showing *where the drop will land*. CodeMirror's
      // default `dragMovesSelection` on Windows is `!event.ctrlKey` (view index.js
      // L4899–4902), so a plain internal selection drag already **moves** the text
      // instead of copying it — Sublime-like behaviour, for free. What the kernel has
      // to add is the feedback: without `dropCursor()` the drag gives no clue where
      // it will land, which is what makes the feature feel broken (B63 裁决 37).
      dropCursor(),
      // FR-ed-11（粘贴纯文本保持缩进，P0）: one seam covers **paste and text drop**
      // — CodeMirror runs `clipboardInputFilter` in `doPaste` *and* in `dropText`
      // (@codemirror/view index.js L4958 / L5142), so normalizing line breaks and
      // re-indenting cannot diverge between the two paths. The rules themselves are
      // pure and unit-tested in `frEd11Model.ts`; this hook only reads state.
      EditorView.clipboardInputFilter.of((text, state) =>
        transformPastedText(text, {
          // the caret line's indent is what the *continuation* lines must line up
          // with; the first pasted line is inserted after the existing indent.
          lineText: state.doc.lineAt(state.selection.main.head).text,
          lineBreak: state.lineBreak,
          selections: state.selection.ranges.length,
        }),
      ),
      // The paste-indent model counts a tab as TAB_COLUMNS columns (Sublime Text's
      // default) and CodeMirror's `indentOnInput` uses the same facet — pinning it
      // here means the two can never drift apart.
      EditorState.tabSize.of(TAB_COLUMNS),
      // M6: in-doc find — our own StateField + decorations (the built-in
      // `search()` panel is intentionally absent; see find/state.ts)
      findExtensions(),
      // doc-surface compartment: the whole "is this document Markdown" answer.
      // Markdown → md syntax + md formatting keymap + fenced-info completion;
      // non-Markdown → plain text (the async native-language chunk reconfigures
      // the same compartment — see applyLanguage in sessions.ts).
      docSurfaceCompartment.of(opts.isMarkdown !== false ? markdownSurface() : plainSurface()),
      // C-11 (04 §5.7 / 裁决 57): 桌面选区浮动格式条 — the floating tooltip bar
      // over a non-empty same-block selection, wired through the existing
      // edit.* bus commands (see formatBar.ts header for the 硬约束 / debounce /
      // desktop-gate rulings). A plain static extension, no Compartment: the
      // bar is mode- and style-independent, so nothing ever reconfigures it.
      formatBarExtension,
      // R-09: the fold STATE lives outside the gutter compartment, permanently.
      // `foldKeymap` below is unconditional, so with 行号 off Ctrl+Shift+[ / ]
      // used to reach code that reads the fold StateField — but the field was
      // only installed via `foldGutter()`, i.e. only when line numbers were on.
      // The keymap then threw on `state.field(foldState)` (no default) and the
      // command silently failed: a state the UI cannot explain, against 01 §5.7
      // 「状态可解释」. Hoisting `codeFolding()` here decouples the two: the
      // fold state always exists; the gutter that *displays* it stays optional.
      // Safe against duplication: every `codeFolding()` call returns the same
      // module-singleton field, and @codemirror/state's extension flattener
      // de-duplicates by object identity, so `foldGutter()` inside the
      // compartment below (which re-adds it) never clashes, and the field slot
      // survives `guttersCompartment.reconfigure` — fold regions survive a
      // line-number toggle instead of silently resetting.
      codeFolding(),
      // mode + style compartments
      modeCompartment.of(modeExtensions(opts.mode, opts.live)),
      wrapCompartment.of(opts.wordWrap ? [EditorView.lineWrapping] : []),
      // R-09: `foldGutter()` unconditionally present so the gutter always
      // matches the unconditionally-installed `foldKeymap` — a fold the user
      // can trigger from the keyboard is a fold the user can see and undo.
      guttersCompartment.of([
        ...(opts.lineNumbers ? [lineNumbers()] : []),
        foldGutter(),
      ]),
      fontCompartment.of(fontTheme(opts.fontSize, opts.lineHeight, opts.fontFamily)),
      writingCompartment.of(writingModeExtension(opts.writing ?? WRITING_OFF)),
      // appearance
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      syntaxHighlighting(mdSyntaxHighlight),
      editorTheme,
      // keymaps — the generic editor chords first so they win over defaults;
      // the md-only formatting chords ride inside the doc-surface compartment.
      keymap.of(commonEditorKeymap),
      keymap.of(closeBracketsKeymap),
      keymap.of(defaultKeymap),
      keymap.of(historyKeymap),
      // (no searchKeymap: M6 owns find keys — see app/keymap.ts + app/findOps.ts)
      keymap.of(completionKeymap),
      keymap.of(foldKeymap),
      keymap.of([indentWithTab]),
      // C-09: the style-selected line keymap (sublime-only chords by default).
      // Mounted after the other keymaps; CM6 resolves a chord from the *first*
      // binding in facet order, and none of its four chords collide with an
      // earlier one (Mod+Shift+Enter / Mod+Shift+D were unbound; the Alt-arrows
      // repeat defaultKeymap's own commands), so array position is enough.
      lineKeymapCompartment.of(lineKeymapFor(opts.keymapStyle ?? "sublime")),
      // observers
      EditorView.updateListener.of((u) => {
        if (!u.docChanged && !u.selectionSet) return;
        if (opts.onChange) opts.onChange({ docChanged: u.docChanged, selectionChanged: u.selectionSet });
        if (opts.onCursor) {
          const head = u.state.selection.main.head;
          const line = u.state.doc.lineAt(head);
          opts.onCursor({ line: line.number, col: head - line.from + 1 });
        }
        if (opts.onViewUpdate) opts.onViewUpdate(u.view, { docChanged: u.docChanged });
      }),
    ],
  });
}

export interface StyleSpec {
  wordWrap: boolean;
  fontSize: number;
  lineHeight: number;
  fontFamily?: string;
  lineNumbers: boolean;
  /** F-17: same optional-shape reasoning as `KernelOptions.writing`. */
  writing?: WritingStyle;
  /** C-09: the editor line-keymap style; optional for the same reason as above. */
  keymapStyle?: KeymapStyleName;
}

/** reconfigure effects for the current style; usable on a view *or* a state */
export function styleEffects(s: StyleSpec): StateEffect<unknown>[] {
  return [
    wrapCompartment.reconfigure(s.wordWrap ? [EditorView.lineWrapping] : []),
    fontCompartment.reconfigure(fontTheme(s.fontSize, s.lineHeight, s.fontFamily)),
    // R-09: same rule as at construction — foldGutter always present,
    // lineNumbers optional. The fold StateField is installed permanently in
    // createState, so reconfiguring this compartment cannot lose fold state.
    guttersCompartment.reconfigure([
      ...(s.lineNumbers ? [lineNumbers()] : []),
      foldGutter(),
    ]),
    writingCompartment.reconfigure(writingModeExtension(s.writing ?? WRITING_OFF)),
    // C-09: the line-keymap compartment follows the style. `styleEffects` is the
    // style seam — a keymapStyle change reaches the kernel here and nowhere else.
    lineKeymapCompartment.reconfigure(lineKeymapFor(s.keymapStyle ?? "sublime")),
  ];
}

/** apply current settings-derived style without touching the document */
export function applyStyle(view: EditorView, s: StyleSpec): void {
  view.dispatch({ effects: styleEffects(s) });
}

/** mode switch = reconfigure; the doc/selection/history never change */
export function applyMode(view: EditorView, mode: ViewMode, live?: LiveOptions): void {
  view.dispatch({ effects: [modeCompartment.reconfigure(modeExtensions(mode, live))] });
}
