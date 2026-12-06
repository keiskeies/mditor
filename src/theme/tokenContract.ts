/**
 * The token contract (优化设计文档 §5.3.1, §6.1 "令牌静态测试").
 *
 * F-01 was not a styling bug, it was a *silent* one: `cmTheme.ts` referenced
 * `--syn-heading` and friends, no theme ever defined them, and an unresolved
 * `var()` makes the whole declaration invalid — so every syntax colour quietly
 * fell back to the inherited body colour and the editor looked like a plain
 * textarea. Nothing failed to compile and no test noticed, because the failure
 * is invisible to TypeScript and to `css: false` vitest.
 *
 * This module holds the facts that test needs, and app.css/theme files are the
 * thing under test:
 *
 * - `SEMANTIC_GROUPS` — every semantic token both themes must define. A theme
 *   that forgets one is a partial-palette bug, not a fallback opportunity.
 * - `PRIMITIVES` — tokens the theme must *not* restyle (font stacks, metrics).
 * - `RUNTIME_TOKENS` — tokens a component publishes at runtime (inline style or
 *   `setProperty`), so no theme file can define them.
 */

/** Semantic layer: a colour or an edge that changes between dark and light. */
export const SEMANTIC_GROUPS = {
  surfaces: [
    "--bg-window",
    "--bg-editor",
    "--bg-side",
    "--bg-tabs",
    "--bg-activity",
    "--bg-hover",
    "--bg-active",
    "--bg-dialog",
  ],
  ink: ["--fg", "--fg-dim", "--fg-faint", "--fg-on-accent"],
  edges: ["--border", "--border-strong"],
  status: ["--accent", "--success", "--warn", "--error"],
  brand: ["--brand-mark-a", "--brand-mark-b"],
  chrome: ["--scrollbar"],
  editorState: [
    "--editor-selection",
    "--editor-selection-blur",
    "--editor-active-line",
    "--editor-caret",
    "--editor-gutter-fg",
    "--editor-search-match",
    "--editor-search-current",
    "--editor-search-current-fg",
  ],
  syntax: [
    "--syn-comment",
    "--syn-keyword",
    "--syn-string",
    "--syn-number",
    "--syn-function",
    "--syn-variable",
    "--syn-operator",
    "--syn-code-span",
    "--syn-marker",
  ],
  markdown: [
    "--syn-heading",
    "--syn-strong",
    "--syn-em",
    "--syn-code",
    "--syn-link",
    "--syn-quote",
    "--syn-list",
    "--syn-hr",
  ],
} as const;

export type SemanticGroup = keyof typeof SEMANTIC_GROUPS;

export const SEMANTIC_TOKENS: readonly string[] = Object.values(SEMANTIC_GROUPS).flat();

/**
 * Primitive layer: theme-invariant on purpose. `light.css` overrides only the
 * semantic layer, which is what keeps a theme switch to one file (§5.3.1).
 * Editor font size/line-height are excluded — settings.ts writes those per user
 * preference at runtime, which is a different mechanism from the theme.
 */
export const PRIMITIVES: readonly string[] = [
  "--font-ui",
  "--font-mono",
  "--font-read",
  "--ui-font-size",
  "--radius",
  "--radius-control",
  "--radius-dialog",
  "--tab-h",
  "--menu-h",
  "--status-h",
  "--side-w",
];

/**
 * Published by a component at runtime, so the absence of a theme entry is
 * correct. Each must still carry a fallback where it is consumed.
 */
export const RUNTIME_TOKENS: readonly string[] = [
  "--ed-font-size",
  "--ed-line-height",
  "--ed-font-family",
  "--preview-font-scale",
  "--mm-hover-ms",
  "--ol-row-h",
  "--ol-twist-w",
  "--ol-active-bar",
  "--mob-bar-h",
  "--mob-fmt-bar-h",
  "--mob-btn",
  "--mob-touch",
  "--mob-sheet-radius",
  "--mob-handle-w",
  "--mob-handle-h",
  "--mob-row-h",
  "--mob-sheet-btn-h",
  "--mob-sheet-max-h",
  "--pal-top",
  "--pal-w",
  "--pal-w-vw",
  "--welcome-inner-max",
  "--welcome-title-px",
  "--welcome-title-line",
  "--welcome-sub-px",
  "--welcome-sub-line",
  "--welcome-btn-h",
  "--welcome-mode-radius",
  "--welcome-mode-row-h",
  "--welcome-recent-row-h",
  "--set-w",
  "--set-h",
  "--set-keymap-w",
  "--set-vw-max",
  "--set-max-h",
  "--set-top",
  "--set-nav-w",
  "--set-head-h",
  "--set-foot-h",
  "--set-row-h",
  "--set-ctrl-h",
  "--set-toggle-w",
  "--set-toggle-h",
  "--set-toggle-knob",
  "--set-hit",
  "--set-slider-track",
  "--set-slider-thumb",
];

/**
 * Layout constants declared and consumed inside `app.css` itself.
 *
 * Neither of the other categories fits: a theme must not restyle them (the drawer
 * offset follows the shell, not the palette), and nothing publishes them at
 * runtime. They exist so a repeated `calc()` gets one definition — `--drawer-top`
 * replaces the same "height of whatever owns the top of the window" arithmetic the
 * mobile toolbar and the desktop chrome would otherwise each spell out.
 *
 * The contract test asserts each one is really declared in app.css, which is what
 * separates this from an undeclared token (F-01).
 */
export const LOCAL_LAYOUT_TOKENS: readonly string[] = ["--drawer-top"];

/** `--bg` was the F-01 sibling: `.conflictdiff` read a token no theme defined. */
export const FORBIDDEN_TOKENS: readonly string[] = ["--bg"];

/**
 * Semantic tokens that are deliberately the same value in both themes.
 *
 * `--editor-search-current-fg` is the ink painted on the *current* search hit, and
 * both themes fill that hit with a saturated blue (§5.3.3/§5.3.4: `#2b6cb0` dark,
 * `#0969da` light), so white clears AA in both. Everything else in the semantic
 * layer must differ between themes — an identical value is a forgotten override.
 */
export const THEME_INVARIANT_SEMANTIC: readonly string[] = ["--editor-search-current-fg"];
