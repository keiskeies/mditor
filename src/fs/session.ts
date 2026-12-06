/**
 * Session persistence (FR-file-10): which files/folder were open at exit.
 *
 * Extracted from App.tsx so that *every* writer goes through one function:
 * the debounced React effect while the app runs, and the explicit synchronous
 * flush on the window-close path (`Ctrl+Shift+W`), where the debounce timer may
 * not have fired yet and no later write can be relied on.
 */
import { bridge } from "../bridge/index.js";
import type { TabMeta } from "../app/stores.js";

export interface SessionState {
  openFiles: string[];
  active: string | null;
  root: string | null;
}

/** snapshot shape used by both the debounced writer and the close-time flush */
export function sessionSnapshot(tabs: TabMeta[], activeId: string | null, root: string | null): SessionState {
  return {
    openFiles: tabs.map((t) => t.path).filter((p): p is string => !!p),
    active: tabs.find((t) => t.id === activeId)?.path ?? null,
    root,
  };
}

export async function writeSession(s: SessionState): Promise<void> {
  await bridge()
    .writeAppData("session.json", JSON.stringify(s, null, 2))
    .catch(() => undefined);
}
