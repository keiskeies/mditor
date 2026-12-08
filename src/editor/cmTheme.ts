/**
 * CodeMirror theme built strictly on design-token CSS variables
 * (design doc §5.2: zero hardcoded colors in components).
 */
import { EditorView } from "@codemirror/view";
import { HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

export function fontTheme(fontSize: number, lineHeight: number, fontFamily?: string) {
  return EditorView.theme({
    "&": {
      fontSize: `${fontSize}px`,
      fontFamily: fontFamily && fontFamily !== "auto" ? fontFamily : "var(--font-mono, monospace)",
      height: "100%",
      background: "var(--bg-editor, #1b1e23)",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "inherit",
      lineHeight: String(lineHeight),
    },
    ".cm-content": {
      caretColor: "var(--editor-caret, #61afef)",
      padding: "8px 0 24vh 0",
    },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--editor-caret, #61afef)" },
    // CodeMirror's base theme paints `1px dotted #212121` here (§5.7 SC 2.4.7). That
    // is 1.04:1 against `--bg-editor` in dark — the app's largest focusable region
    // had no visible focus indicator at all — and 16:1 in light, so the same click
    // drew a dark dotted frame in one theme and nothing in the other. We take the
    // indicator back: the caret plus `.cm-activeLine` answer "where am I" for a
    // pointer, and `.cm-editor:has(.cm-content:focus-visible)` in app.css rings the
    // frame for the keyboard, which is the case 2.4.7 is actually about.
    "&.cm-focused": { outline: "none" },
    // Unfocused editor keeps a visible but quieter selection (§5.2.1).
    ".cm-selectionBackground, ::selection": {
      backgroundColor: "var(--editor-selection-blur, #2b3947)",
    },
    // §5.2.1: a focused editor paints the selection at full strength.
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
      backgroundColor: "var(--editor-selection, #2c4a6b)",
    },
    ".cm-activeLine": { backgroundColor: "var(--editor-active-line, rgba(255,255,255,.045))" },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--editor-active-line, rgba(255,255,255,.045))",
      color: "var(--fg, #d9dee5)",
    },
    ".cm-gutters": {
      backgroundColor: "var(--bg-editor, #1b1e23)",
      color: "var(--editor-gutter-fg, #808c99)",
      border: "none",
      // R-09 corollary (second-round doc §5.9): with 行号 off, this 2.2em floor is
      // what keeps the text off the fold markers — the marker cell (one glyph plus
      // its `padding: 0 2px` below) stays well inside 2.2em at every font size, so
      // the gutter never glues itself to the text and no extra left-padding is
      // needed for the no-line-number state. The doc floated 4px; it traces to no
      // repo constant (the only 4px in tokens.css is `--radius-control`, a corner
      // radius), so the existing floor is documented instead of a magic number.
      minWidth: "2.2em",
    },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 12px" },
    ".cm-foldGutter .cm-gutterElement": { padding: "0 2px", cursor: "pointer" },
    ".cm-panels": {
      backgroundColor: "var(--bg-side, #22262c)",
      color: "var(--fg, #d9dee5)",
      borderColor: "var(--border, #3b424b)",
      fontSize: "12px",
    },
    ".cm-panels-top": { borderBottom: "1px solid var(--border, #3b424b)" },
    ".cm-search": { display: "flex", gap: "6px", padding: "8px", flexWrap: "wrap" },
    ".cm-textfield": {
      backgroundColor: "var(--bg-editor, #1b1e23)",
      border: "1px solid var(--border-strong, #626d7a)",
      borderRadius: "4px",
      color: "var(--fg, #d9dee5)",
      padding: "3px 6px",
    },
    ".cm-button": {
      backgroundColor: "var(--bg-side, #22262c)",
      border: "1px solid var(--border-strong, #626d7a)",
      borderRadius: "4px",
      color: "var(--fg, #d9dee5)",
      backgroundImage: "none",
      padding: "3px 10px",
    },
    // §5.3.6: the current hit is filled *and* carries its own ink colour, so it
    // stays distinguishable from the other hits without relying on hue alone.
    ".cm-matchHighlight, .cm-searchMatch": {
      backgroundColor: "var(--editor-search-match, rgba(97,175,239,.28))",
      outline: "1px solid var(--accent, #61afef)",
    },
    ".cm-searchMatch-selected": {
      backgroundColor: "var(--editor-search-current, #2b6cb0)",
      color: "var(--editor-search-current-fg, #ffffff)",
      outline: "1px solid var(--accent, #61afef)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "var(--editor-search-match, rgba(97,175,239,.28))",
    },
  });
}

/**
 * The markdown syntax roles, as data.
 *
 * Exported separately from `mdSyntaxHighlight` because `HighlightStyle.define()`
 * collapses the spec into a tag matcher you cannot inspect — and F-01 was precisely
 * a case where the style existed, compiled, mounted, and painted nothing distinct.
 * Keeping the spec readable is what lets `tests/p0-syntax-highlight.test.ts` assert
 * the acceptance criterion ("a heading must not read as body text") directly.
 */
export const MD_SYNTAX_SPEC: Parameters<typeof HighlightStyle.define>[0] = [
  { tag: t.heading1, color: "var(--syn-heading, #61afef)", fontWeight: "700", fontSize: "1.35em" },
  { tag: t.heading2, color: "var(--syn-heading, #61afef)", fontWeight: "700", fontSize: "1.2em" },
  { tag: t.heading3, color: "var(--syn-heading, #61afef)", fontWeight: "700", fontSize: "1.1em" },
  { tag: [t.heading4, t.heading5, t.heading6], color: "var(--syn-heading, #61afef)", fontWeight: "700" },
  { tag: t.strong, fontWeight: "700", color: "var(--syn-strong, #d19a66)" },
  { tag: t.emphasis, fontStyle: "italic", color: "var(--syn-em, #c678dd)" },
  { tag: t.monospace, color: "var(--syn-code, #e06c75)", fontFamily: "var(--font-mono, monospace)" },
  { tag: t.link, color: "var(--syn-link, #56b6c2)", textDecoration: "underline" },
  { tag: t.url, color: "var(--syn-link, #56b6c2)" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.quote, color: "var(--syn-quote, #9aa5b1)", fontStyle: "italic" },
  { tag: t.list, color: "var(--syn-list, #c678dd)" },
  { tag: t.contentSeparator, color: "var(--syn-hr, #8a96a5)" },
  { tag: t.meta, color: "var(--fg-dim, #9aa5b1)" },
  { tag: t.processingInstruction, color: "var(--syn-marker, #8a96a5)", fontSize: "0.95em" },
];

export const mdSyntaxHighlight = HighlightStyle.define(MD_SYNTAX_SPEC);

/** base editor chrome (borders, scrollbar) — token-driven */
export const editorTheme = EditorView.theme({
  "&": { border: "none" },
  ".cm-scroller::-webkit-scrollbar": { width: "10px", height: "10px" },
  ".cm-scroller::-webkit-scrollbar-thumb": {
    background: "var(--scrollbar, #3b424b)",
    borderRadius: "5px",
  },
  ".cm-scroller::-webkit-scrollbar-track": { background: "transparent" },
});
