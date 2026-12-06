/**
 * Math pipeline (FR-pv-02, §6.3). KaTeX is on by default; a failing formula
 * must never break the whole render — it degrades to the literal source text.
 * `$$` display blocks are also handled here because our block splitter keeps
 * them as their own unit (so they stay cache-friendly).
 */
import katex from "katex";
import type { MarkdownIt as MarkdownItInstance } from "markdown-it";
import * as katexPluginNs from "@vscode/markdown-it-katex";

import { installPluginSafe } from "./pluginInterop.js";

export type MathRenderer = (tex: string, displayMode: boolean) => string;

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** FR-pv-02: render with KaTeX, degrade to the source text on any error */
export const renderMath: MathRenderer = (tex, displayMode) => {
  const fence = displayMode ? "$$" : "$";
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      errorColor: "#e06c75",
      output: "html",
      strict: false,
      trust: false,
    });
  } catch {
    return `<code class="mditor-math-error">${fence}${escapeHtml(tex)}${fence}</code>`;
  }
};

/**
 * Stand-in katex object handed to @vscode/markdown-it-katex. The plugin calls
 * `katex.renderToString`, so this is the seam where we guarantee that a throw
 * is turned into source text instead of an error span (FR-pv-02).
 */
const katexShim = {
  renderToString: (tex: string, options?: { displayMode?: boolean }): string =>
    renderMath(tex, Boolean(options?.displayMode)),
} as unknown as typeof katex;

/**
 * install the KaTeX inline/block rules on a markdown-it instance.
 * (named `apply*`, not `use*`: the react-hooks rule would otherwise read this
 * non-React helper as a React hook and reject the call site)
 *
 * Failure here must never take the whole preview down: the plugin install is
 * resolved structurally and, if that is impossible, we skip the rules and let
 * `$$` blocks fall back to `renderMathBlock` (FR-pv-02's degrade-to-source
 * path). Inline `$…$` then stays literal, which is a visible limitation but not
 * a blank window.
 */
export function applyMath(md: MarkdownItInstance): boolean {
  // block `$$` math never depends on this: the renderer handles those blocks
  // through renderMathBlock. Only inline `$…$` needs the plugin's rules.
  return installPluginSafe(md, "katex", katexPluginNs, { throwOnError: false, katex: katexShim });
}

/** inner text of a `$$ ... $$` block (our splitter keeps the fences) */
export function mathBlockInner(src: string): string {
  let s = src.replace(/^ {0,3}\$\$/, "");
  const idx = s.lastIndexOf("$$");
  if (idx >= 0) s = s.slice(0, idx);
  return s.trim();
}

/** render a standalone `$$` block; `$$x$$` on one line is handled too */
export function renderMathBlock(src: string): string {
  const inner = mathBlockInner(src);
  if (!inner) return `<code class="mditor-math-error">$$</code>`;
  const oneLine = /^\$([^$]*)\$$/.exec(inner);
  if (oneLine) return renderMath(oneLine[1]!, true);
  return renderMath(inner, true);
}

/** true when a fenced block is a mermaid block (FR-pv-02: default off, lazy) */
export function isMermaidFence(info: string): boolean {
  return /^\s*mermaid\b/i.test(info);
}
