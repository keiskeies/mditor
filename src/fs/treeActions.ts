/**
 * FR-file-12: tree actions shared by the sidebar UI (context menu + inline
 * name input) and the command bus (menus / palette / keymap), so every entry
 * point runs the same code path — and that path is unit-testable headlessly.
 */
import { useTree, type PromptMode } from "./tree.js";
import { createFileAt, createFolderAt, renameEntry, removeEntry, revealEntry, copyEntryPath } from "./fileOps.js";
import { useUi } from "../app/stores.js";
import { t } from "../i18n/index.js";
import { openFile, openFailureIsReported } from "./docs.js";
import { basename } from "./pathUtil.js";

export type { PromptMode } from "./tree.js";

/** open the inline name input (sidebar renders it under the target dir) */
export function beginNew(mode: Exclude<PromptMode, "rename">): boolean {
  const tree = useTree.getState();
  const dir = tree.targetDir();
  if (!dir) return false;
  tree.setPrompt({ mode, path: dir, value: mode === "newFile" ? "untitled.md" : "new-folder" });
  return true;
}

export function beginRename(path?: string): boolean {
  const tree = useTree.getState();
  const p = path ?? tree.selected;
  if (!p) return false;
  tree.setPrompt({ mode: "rename", path: p, value: basename(p) });
  return true;
}

/** commit the inline input (Enter / blur); empty value cancels */
export async function submitPrompt(): Promise<void> {
  const p = useTree.getState().pendingPrompt;
  if (!p) return;
  useTree.getState().setPrompt(null);
  const value = p.value.trim();
  if (!value) return;
  let r: { ok: boolean; path?: string; error?: string };
  if (p.mode === "newFile") r = await createFileAt(p.path, value);
  else if (p.mode === "newFolder") r = await createFolderAt(p.path, value);
  else r = await renameEntry(p.path, value);
  if (!r.ok) {
    if (r.error && r.error !== "cancelled")
      useUi.getState().toast({ kind: "error", msg: t("toast.renameFailed", { msg: r.error }) });
    return;
  }
  // a freshly created markdown file is immediately useful: open it
  if (p.mode === "newFile" && r.path) {
    const res = await openFile(r.path, { forceReloadIfClean: true });
    // the file exists on disk even when the tab cap refused to open it, so the
    // tree already shows it; a cap refusal raised its own toast (FR-file-03)
    if (!res.ok && !openFailureIsReported(res.error))
      useUi.getState().toast({ kind: "warn", msg: t("toast.openFailed", { msg: res.error ?? "" }) });
  }
}

export function cancelPrompt(): void {
  useTree.getState().setPrompt(null);
}

/** direct (headless) mutations — used by tests and by the command bus when no prompt is wanted */
export const createFileDirect = createFileAt;
export const createFolderDirect = createFolderAt;
export const renameDirect = renameEntry;

/** delete selection (or `path`) to trash, with confirm (FR-file-12) */
export async function removeSelected(path?: string): Promise<boolean> {
  const tree = useTree.getState();
  const p = path ?? tree.selected;
  if (!p) return false;
  const r = await removeEntry(p, isDirPath(p));
  if (!r.ok && r.error && r.error !== "cancelled")
    useUi.getState().toast({ kind: "error", msg: t("toast.removeFailed", { msg: r.error }) });
  return r.ok;
}

export async function revealSelected(path?: string): Promise<boolean> {
  const p = path ?? useTree.getState().selected;
  if (!p) return false;
  await revealEntry(p);
  return true;
}

export async function copySelectedPath(path?: string): Promise<boolean> {
  const p = path ?? useTree.getState().selected;
  if (!p) return false;
  await copyEntryPath(p);
  return true;
}

/** is the path currently a directory according to the loaded tree model? */
export function isDirPath(path: string): boolean {
  const { nodes, rootPath } = useTree.getState();
  if (rootPath && path === rootPath) return true;
  const walk = (list: typeof nodes): boolean => {
    if (!list) return false;
    for (const n of list) {
      if (n.path === path) return n.dir;
      if (n.dir && n.children && walk(n.children)) return true;
    }
    return false;
  };
  return walk(nodes);
}
