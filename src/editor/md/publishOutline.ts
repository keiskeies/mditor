/**
 * Publish the active document's heading list for the sidebar Outline panel
 * (FR-nav-01, §7.4.2).
 *
 * In Split mode the render pass publishes the outline itself (it has the whole
 * block stream in hand). In Source / Live mode no preview is mounted, so the
 * outline would go stale — instead we run *only* the block splitter here.
 * That is the very same splitter the renderer uses, so the anchor ids
 * (`mdh-<n>`, document order) are identical by construction: the panel, the
 * preview and a jump-to-heading can never disagree, and source mode never pays
 * for markdown-it.
 */
import { extractOutline } from "./outline.js";
import { useOutline } from "../../app/stores.js";

/** matches the preview debounce so the two paths feel equally responsive */
export const OUTLINE_DEBOUNCE_MS = 120;

let timer: ReturnType<typeof setTimeout> | null = null;

export function publishOutline(text: string): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    useOutline.getState().setOutline(extractOutline(text));
  }, OUTLINE_DEBOUNCE_MS);
}

/** first paint / mode switch: no debounce, the panel must not flash empty */
export function publishOutlineNow(text: string): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  useOutline.getState().setOutline(extractOutline(text));
}

/** cancel a pending publish (tab closed / doc replaced) */
export function cancelOutlinePublish(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** test helper: was a publish scheduled since the last cancel? */
export function outlinePublishPending(): boolean {
  return timer !== null;
}
