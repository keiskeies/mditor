/**
 * `PreviewOptions` construction, kept out of `PreviewPane.tsx` on purpose.
 *
 * The export path (FR-pv-06) needs the *same* options the preview uses — that is
 * the whole point of "the export cannot disagree with what you see". But importing
 * them from the component would drag React and the whole preview shell into the
 * eager bundle, defeating `preview/lazy.ts`'s dynamic import (Vite warned about
 * exactly this). This module is pure, so both consumers can share it without
 * coupling their load graphs.
 */
import { dirname } from "../fs/pathUtil.js";
import type { Settings } from "../app/settings.js";
import type { PreviewOptions } from "./renderer.js";

export function previewOptionsFor(s: Settings, docPath: string | null): PreviewOptions {
  return {
    rawHtml: s.enableRawHtml,
    renderMath: s.renderMath,
    docDir: docPath ? dirname(docPath) : undefined,
  };
}
