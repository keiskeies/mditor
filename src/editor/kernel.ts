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
import { mdFormattingKeymap } from "./mdKeys.js";
import { editorTheme, mdSyntaxHighlight, fontTheme } from "./cmTheme.js";
import { livePreviewExtension, type LiveOptions } from "./livePreview.js";
import { writingModeExtension } from "./writingMode.js";
import { WRITING_OFF, type WritingStyle } from "../app/writingMode.js";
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
      // markdown language (fenced code gets its own sub-languages)
      markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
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
      // keymaps — formatting first so it can win over defaults
      keymap.of(mdFormattingKeymap),
      keymap.of(closeBracketsKeymap),
      keymap.of(defaultKeymap),
      keymap.of(historyKeymap),
      // (no searchKeymap: M6 owns find keys — see app/keymap.ts + app/findOps.ts)
      keymap.of(completionKeymap),
      keymap.of(foldKeymap),
      keymap.of([indentWithTab]),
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
