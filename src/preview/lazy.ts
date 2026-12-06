/**
 * On-demand loading of the preview chunk (design doc §2.4 bundle budget, §7.5
 * startup red line).
 *
 * markdown-it + highlight.js + KaTeX is by far the biggest dependency set in
 * the app and is only needed when a preview is actually shown (split / live,
 * M9 export). Source mode — the default mode — must never pay for it, so the
 * whole `src/preview` subtree is reached through this single lazy seam.
 */
let chunkRequested = false;

export function previewChunkRequested(): boolean {
  return chunkRequested;
}

export function loadPreviewPane(): Promise<typeof import("./PreviewPane.js")> {
  chunkRequested = true;
  return import("./PreviewPane.js");
}

/** tear down preview state after closing the last tab — no-op if never loaded */
export function resetPreviewIfLoaded(): void {
  if (!chunkRequested) return;
  void import("./pipeline.js").then((m) => m.previewPipeline.reset());
}
