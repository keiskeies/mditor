/**
 * FR-ed-11 (P2, 拖放选区) + FR-file-13 (P2, 拖文件到编辑器插入链接 / 拖文件夹打开
 * 工作区) — the glue half. The decision rules are pure and live in
 * `frEd11Model.ts`; this module reads the DOM drop event, asks the bridge for the
 * one thing a webview cannot know, and dispatches into the active editor.
 *
 * Why any of this lives in the webview (design doc §7.2, ruling 37): with Tauri's
 * default `dragDropEnabled: true`, wry installs its own OLE `IDropTarget` on the
 * window and calls `ICoreWebView2Controller4::SetAllowExternalDrop(false)`
 * (`wry-0.57.1/src/webview2/mod.rs` L162–170), so the page never receives
 * `dragstart`/`drop`. CodeMirror's selection drag, the drop caret and any file
 * drop are all silently dead in that state. `tauri.conf.json` therefore sets
 * `dragDropEnabled: false` — the config's own doc says disabling it "is required
 * to use HTML5 drag and drop on the frontend on Windows"
 * (`tauri-utils-2.10.2/src/config.rs` L1980) — and file drops arrive here as
 * ordinary HTML5 drops.
 *
 * What a webview cannot know: the **absolute path** of a dropped file. A `File`
 * carries only `name`/`size`/`type`. Windows Explorer puts the path in the drag
 * payload, which Chromium surfaces as `text/uri-list` and/or `text/plain`, so the
 * resolution order is honest about its confidence: uri-list → text/plain
 * (validated through `bridge().exists`, because plain text is also just text the
 * user dragged from another editor) → unique basename lookup inside the current
 * workspace. Anything left unresolved is reported instead of guessed at.
 */
import { bridge } from "../bridge/index.js";
import { t } from "../i18n/index.js";
import { useTabs, useUi } from "../app/stores.js";
import { editorSessions } from "./sessions.js";
import { openFile, openFolderWorkspace, useWorkspace } from "../fs/docs.js";
import { quickOpenExtensions } from "../fs/quickOpen.js";
import { basename, joinPath } from "../fs/pathUtil.js";
import { dropLinkFor, isExternalFileDrop, isImagePath, isInternalTextDrag, isTabDrag } from "./frEd11Model.js";

/** the parts of a drop event this adapter is allowed to look at */
export interface DropPayload {
  /** `DataTransfer.types` — the only part readable without user activation */
  types: string[];
  /** `text/uri-list`, already read ("" when absent/unavailable) */
  urilist: string;
  /** `text/plain`, already read */
  plain: string;
  /** `File.name` of each dropped file, when the UA chose to expose them */
  fileNames: string[];
}

/** strip one layer of surrounding quotes, which Explorer uses for spaced paths */
function unquote(s: string): string {
  const t = s.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/**
 * Candidate filesystem paths, best evidence first.
 *
 * `text/uri-list` lines are percent-encoded `file://` URLs when the source is a
 * file manager, so they decode to a real path. `text/plain` is a weaker source:
 * Explorer does put the path there, but so does a plain-text drag from any other
 * editor — hence `looksLikePath` before it can be a candidate, and a bridge
 * `exists` check before it can be trusted.
 */
export function droppedPathCandidates(p: DropPayload): string[] {
  const out: string[] = [];
  const push = (v: string): void => {
    const s = unquote(v);
    if (s && !out.includes(s)) out.push(s);
  };
  for (const raw of p.urilist.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("file://")) {
      const path = fileUrlToPath(line);
      if (path) push(path);
    } else push(line);
  }
  for (const raw of p.plain.split(/\r?\n/)) {
    if (looksLikePath(raw)) push(raw);
  }
  return out;
}

/** `file:///C:/x/y.md` → `C:/x/y.md`; null when it cannot be parsed */
export function fileUrlToPath(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "file:") return null;
    let path = decodeURIComponent(u.pathname);
    // a leading slash before a drive letter is an artifact of the URL form
    if (/^\/[a-zA-Z]:/.test(path)) path = path.slice(1);
    // UNC: file://server/share → pathname is /share, host carries the server
    if (u.host && /^\//.test(path)) path = "//" + u.host + path;
    return path || null;
  } catch {
    return null;
  }
}

/**
 * Does this plain-text line plausibly name a path rather than prose?
 *
 * Deliberately narrow: an absolute Windows path (`C:\…`, `C:/…`), a UNC share, or
 * a POSIX absolute path with at least one segment. A relative or bare name is
 * rejected because "the drag carried `notes.md`" cannot be resolved without
 * knowing which directory the user meant.
 */
export function looksLikePath(line: string): boolean {
  const s = unquote(line);
  if (!s || /[<>|?"*\n]/.test(s)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true;
  if (s.startsWith("\\\\")) return true;
  // A POSIX absolute path. Only the leading `/` is required: prose almost never
  // starts with a slash, and single-segment roots (`/tmp`, `/Root`) are real
  // directories a user can drop. The bridge `exists` check is what actually
  // decides, so a stray `/ ...` sentence costs nothing beyond a failed lookup.
  if (s.startsWith("/")) return s.length > 1;
  return false;
}

/** a resolved drop: absolute path plus whether it is a directory */
export interface DroppedFile {
  path: string;
  isDir: boolean;
}

/**
 * Resolve a drop into paths the app may act on.
 *
 *  1. keep the payload paths the bridge confirms exist (the strong evidence);
 *  2. only if none resolved, try the dropped **names** against the workspace tree
 *     — a WebView2 build with `SetAllowExternalDrop` quirks can expose names and
 *     nothing else, and inside an open workspace a unique basename is enough;
 *  3. report the rest. Never invent a path.
 */
export async function resolveDroppedFiles(p: DropPayload): Promise<{ files: DroppedFile[]; unresolvedNames: string[] }> {
  const files: DroppedFile[] = [];
  for (const cand of droppedPathCandidates(p)) {
    const ex = await bridge()
      .exists(cand)
      .catch(() => null);
    if (ex?.exists) files.push({ path: cand, isDir: ex.isDir });
  }
  const unresolvedNames: string[] = [];
  if (files.length === 0) {
    for (const name of p.fileNames) {
      const found = await findByWorkspaceName(name);
      if (found.length === 1 && found[0]) files.push({ path: found[0], isDir: false });
      else unresolvedNames.push(name);
    }
  }
  return { files, unresolvedNames };
}

/** unique-by-basename lookup in the already-scanned workspace tree (no new IO
 *  beyond the same `list_tree` quick-open uses, with the same extension filter) */
export async function findByWorkspaceName(name: string): Promise<string[]> {
  const root = useWorkspace.getState().rootPath;
  if (!root || !name) return [];
  try {
    const r = await bridge().listTree(root, quickOpenExtensions());
    const hits = r.paths.filter((rel) => {
      const i = rel.lastIndexOf("/");
      return (i < 0 ? rel : rel.slice(i + 1)) === name;
    });
    // ambiguous (two files with the same name in different folders) is *not* a
    // guess: return the list so the caller refuses to pick one.
    return hits.map((rel) => joinPath(root, rel.replace(/\//g, root.includes("\\") ? "\\" : "/")));
  } catch {
    return [];
  }
}

/** read the payload of a real drop event */
export function dropPayloadOf(e: DragEvent): DropPayload {
  const dt = e.dataTransfer;
  const types = dt?.types ? Array.from(dt.types) : [];
  const urilist = readTransfer(dt, "text/uri-list");
  const plain = readTransfer(dt, "text/plain");
  const fileNames: string[] = [];
  if (dt?.files) for (const f of Array.from(dt.files)) if (f.name) fileNames.push(f.name);
  return { types, urilist, plain, fileNames };
}

/**
 * `getData` throws in a few real situations (a transfer that the UA has already
 * released, or a type the process is not allowed to read), and a throwing drop
 * handler would take the whole app down — so the read is guarded, not optimistic.
 */
function readTransfer(dt: DataTransfer | null, kind: string): string {
  if (!dt) return "";
  try {
    return dt.getData(kind);
  } catch {
    return "";
  }
}

/**
 * Install the window-level handlers in the **capture** phase.
 *
 * Capture matters: CodeMirror's own `drop` handler is on the editor DOM and its
 * `files.length` branch reads every dropped file through `FileReader` and pastes
 * the *contents* (view `index.js` L5159–5165). Stopping propagation at the window
 * first lets the app decide what a file drop means, while an internal selection
 * drag (no `Files` type) is left completely to CodeMirror — which is what the
 * "拖放选区" half of FR-ed-11 needs and why it now works with no code at all.
 *
 * Returns the teardown so the caller can unmount it.
 */
export function installWindowDropHandling(): () => void {
  const onDragOver = (e: DragEvent): void => {
    if (!isExternalFileDrop(dropPayloadOf(e).types)) return;
    // Without preventDefault the default action of a drop on a WebView2 page is
    // to *navigate the window* to the dropped file. With dragDropEnabled:false
    // that is a real, reachable way to lose the whole session.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };

  const onDrop = (e: DragEvent): void => {
    const p = dropPayloadOf(e);
    if (isTabDrag(p.types)) return; // the tab strip's own reorder drag (FR-tab-01)
    if (isInternalTextDrag(p.types)) return; // CodeMirror's own selection drag
    if (!isExternalFileDrop(p.types)) return;
    e.preventDefault();
    e.stopPropagation();
    void handleFileDrop(e, p);
  };

  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("drop", onDrop, true);
  return () => {
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("drop", onDrop, true);
  };
}

/** a folder opens as the workspace; a file becomes a link at the drop point */
async function handleFileDrop(e: DragEvent, p: DropPayload): Promise<void> {
  const ui = useUi.getState();
  const { files, unresolvedNames } = await resolveDroppedFiles(p);

  const dir = files.find((f) => f.isDir);
  if (dir) {
    // One sequence for all three 「open a folder we know the path to」 surfaces
    // (`fs/docs.ts`), including the `addRoot`-before-`setRoot` order that keeps the tree
    // from rendering against a root the bridge has not authorised yet.
    await openFolderWorkspace(dir.path);
    return;
  }

  const root = useWorkspace.getState().rootPath;
  const activeId = useTabs.getState().activeId;
  let acted = 0;
  for (const f of files) {
    const rel = root && f.path.startsWith(root) ? f.path.slice(root.length).replace(/^[\\/]+/, "") : f.path;
    const link = dropLinkFor(basename(f.path), rel, isImagePath(f.path));
    // the drop *point* is the insert point (CodeMirror does the same for text);
    // a drop outside the editor falls back to the caret.
    const done = activeId
      ? editorSessions.withView(activeId, (view) => {
          const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
          view.dispatch({ changes: { from: at, insert: link }, selection: { anchor: at + link.length } });
          view.focus();
        })
      : false;
    if (done) {
      acted++;
      continue;
    }
    // no editor under the drop: opening the file is closer to the intent than
    // failing to produce a link the user cannot see.
    const r = await openFile(f.path, { forceReloadIfClean: true });
    if (r.ok) acted++;
  }

  if (acted > 0) ui.toast({ kind: "success", msg: t("toast.dropInserted", { n: String(acted) }) });
  if (unresolvedNames.length > 0) {
    ui.toast({ kind: "warn", msg: t("toast.dropUnresolved", { names: unresolvedNames.join(", ") }) });
  } else if (acted === 0 && files.length === 0) {
    ui.toast({ kind: "info", msg: t("toast.dropNothing") });
  }
}
