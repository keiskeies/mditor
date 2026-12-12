/**
 * Command-bus gates for the Markdown-only surface (「纯文本编辑」, 2026-12-09).
 *
 * A non-Markdown document is a plain-text/code surface: heading, bold/italic,
 * task, table, quote, comment and image commands rewrite *Markdown syntax* that
 * the surface does not render, so they must be visibly unavailable (FR-nav-06 —
 * a greyed row, not a hidden one). Generic editing (undo/redo/select/cut/trim)
 * and find/replace stay available for every text file.
 *
 * Commands combine this with their existing `enabled()`:
 *   `enabled: () => hasEditor() && isActiveMdDoc()`.
 */
import { useTabs, useMode } from "./stores.js";

/** Whether the *active* document is Markdown (untitled buffers are, FR-file-04). */
export function isActiveMdDoc(): boolean {
  const tab = useTabs.getState().active();
  return useMode.getState().isMarkdownDoc(tab);
}
