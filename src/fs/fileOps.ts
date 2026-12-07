/**
 * FR-file-12: file-tree mutation operations (new file / new folder / rename /
 * delete-to-trash / reveal / copy path). Framework-free: only stores + bridge,
 * so it is unit-testable against the web bridge (design doc §8.1).
 */
import { bridge } from "../bridge/index.js";
import { useTabs } from "../app/stores.js";
import { useUi } from "../app/stores.js";
import { useTree, parentOf } from "./tree.js";
import { useQuick } from "./quickOpen.js";
import { t } from "../i18n/index.js";
import { describeFsError } from "./fsErrors.js";
import { basename, dirname, joinPath } from "./pathUtil.js";
import { editorSessions } from "../editor/sessions.js";

/**
 * A tree mutation's failure, in the user's language. The bridge code is a stable
 * machine token; §5.8 forbids surfacing it raw, so it is translated the same way
 * every fs entry point does (`describeFsError`), and a non-bridge fault keeps its
 * own message.
 */
function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: describeFsError(e) };
}

/** FR-file-12: create an empty file inside `dir` (workspace-relative name given). */
export async function createFileAt(dir: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const clean = name.trim();
  if (!clean) return { ok: false, error: t("error.invalidPath") };
  const path = joinPath(dir, clean);
  try {
    const e = await bridge().createFile(path);
    useTree.getState().addEntry(dir, e);
    useQuick.getState().rescan();
    return { ok: true, path };
  } catch (e) {
    return fail(e);
  }
}

export async function createFolderAt(dir: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const clean = name.trim();
  if (!clean) return { ok: false, error: t("error.invalidPath") };
  const path = joinPath(dir, clean);
  try {
    const e = await bridge().createDir(path);
    useTree.getState().addEntry(dir, e);
    return { ok: true, path };
  } catch (e) {
    return fail(e);
  }
}

/**
 * FR-file-12: rename inside the same parent. An open tab bound to the old path
 * is retargeted (unsaved text and dirty flag are preserved; the file *content*
 * did not change, so the editor session needs no touch).
 */
export async function renameEntry(oldPath: string, newName: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  const clean = newName.trim();
  if (!clean) return { ok: false, error: t("error.invalidPath") };
  const parent = dirname(oldPath);
  const newPath = joinPath(parent, clean);
  if (newPath === oldPath) return { ok: true, path: oldPath };
  try {
    const e = await bridge().rename(oldPath, newPath);
    useTree.getState().renameEntry(oldPath, e);
    useQuick.getState().rescan();
    const tab = useTabs.getState().findByPath(oldPath);
    if (tab) useTabs.getState().retargetPath(tab.id, newPath);
    return { ok: true, path: newPath };
  } catch (e) {
    return fail(e);
  }
}

/** FR-file-12: delete a file or folder; folders ask a stronger confirm. Trash-based. */
export async function removeEntry(path: string, isDir: boolean): Promise<{ ok: boolean; error?: string }> {
  const name = basename(path);
  const msg = isDir ? t("confirm.removeFolder", { name }) : t("confirm.removeFile", { name });
  const yes = await bridge().confirm(t("cmd.remove"), msg);
  if (!yes) return { ok: false, error: "cancelled" };
  try {
    await bridge().remove(path, true);
    useTree.getState().dropEntry(path);
    useQuick.getState().rescan();
    // close any tabs under that path (files inside a deleted folder too)
    for (const tab of [...useTabs.getState().tabs]) {
      if (!tab.path) continue;
      if (tab.path === path || (isDir && tab.path.startsWith(path + "/")) || (isDir && tab.path.startsWith(path + "\\"))) {
        useTabs.getState().close(tab.id);
        editorSessions.dispose(tab.id);
      }
    }
    useUi.getState().toast({ kind: "info", msg: t("toast.removed", { name }) });
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function revealEntry(path: string): Promise<void> {
  try {
    await bridge().revealInFolder(path);
  } catch (e) {
    useUi.getState().toast({ kind: "warn", msg: t("toast.revealFailed") });
    void e;
  }
}

export async function copyEntryPath(path: string): Promise<void> {
  await bridge().copyText(path);
  useUi.getState().toast({ kind: "info", msg: t("toast.pathCopied") });
}

/** which dir should a "new file/folder" action target? selected node or root */
export function targetDirFor(rootPath: string | null, selectedPath: string | null, selectedIsDir: boolean): string | null {
  if (!rootPath) return null;
  if (!selectedPath) return rootPath;
  if (selectedIsDir) return selectedPath;
  const par = parentOf(selectedPath, rootPath);
  return par || rootPath;
}
