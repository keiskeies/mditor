/**
 * FR-file-09 — external change handling (the single seam for fs:changed):
 *  clean tab + disk change -> auto reload (+ toast)
 *  dirty tab + disk change -> conflict banner (reload / keep mine / compare later)
 *  disk delete            -> close clean tab / banner for dirty tab
 * mtime vs the tab's saved baseline dedupes our own writes.
 */
import { bridge, isBridgeError } from "../bridge/index.js";
import { useTabs, useUi } from "../app/stores.js";
import { openFile } from "./docs.js";
import { editorSessions } from "../editor/sessions.js";
import { useConflict } from "./conflict.js";
import { t } from "../i18n/index.js";

const COALESCE_MS = 150;
let queue: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Match key for event paths vs tab paths. The Rust side emits `D:/a/B.md`
 * (canonicalized, verbatim prefix stripped, `/` separators); session/tab paths
 * come from the same shape but may have been authored with either separator or
 * letter case, so Windows-drive paths are casefolded for comparison.
 */
export function matchKey(p: string): string {
  const k = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:\//.test(k) ? k.toLowerCase() : k;
}

/** debounce the raw watcher stream (Rust already coalesced at 200ms) */
export function scheduleExternalCheck(paths: string[]): void {
  queue.push(...paths);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    const batch = queue;
    queue = [];
    void checkExternalChanges(batch);
  }, COALESCE_MS);
}

/** exported for tests + the sidebar's targeted tree refresh */
export async function checkExternalChanges(paths: string[]): Promise<void> {
  type Tab = ReturnType<typeof useTabs.getState>["tabs"][number];
  const open = new Map<string, Tab>();
  for (const t2 of useTabs.getState().tabs) if (t2.path) open.set(matchKey(t2.path), t2);
  const seen = new Set<string>();
  for (const p of paths) {
    const key = matchKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    const tab = open.get(key);
    if (!tab) continue;
    // Use the tab's own path for IPC: the event path only has to match the key,
    // it never needs to be a valid path shape for the bridge.
    const tp = tab.path!;
    let diskMtime: number | null;
    try {
      diskMtime = (await bridge().stat(tp)).mtimeMs;
    } catch (e) {
      if (isBridgeError(e) && e.code === "NotFound") diskMtime = null;
      else continue; // stat hiccup: do not guess
    }
    if (diskMtime === null) {
      handleDeleted(tab.id, tab.name, tp, tab.dirty || editorSessions.isDirty(tab.id));
      continue;
    }
    if (tab.savedMtimeMs !== undefined && diskMtime <= tab.savedMtimeMs) continue; // our own save
    const dirty = tab.dirty || editorSessions.isDirty(tab.id);
    if (!dirty) {
      const r = await openFile(tp, { forceReloadIfClean: true });
      if (r.ok) useUi.getState().toast({ kind: "info", msg: t("toast.reloaded", { name: tab.name }) });
    } else {
      useConflict.getState().add(tab.id, tp);
    }
  }
}

function handleDeleted(tabId: string, name: string, path: string, dirty: boolean): void {
  if (dirty) {
    useConflict.getState().add(tabId, path); // save under a new name via Save As
    return;
  }
  useTabs.getState().close(tabId);
  editorSessions.dispose(tabId);
  useConflict.getState().clear(tabId);
  useUi.getState().toast({ kind: "warn", msg: t("toast.fileRemoved", { name }) });
}
