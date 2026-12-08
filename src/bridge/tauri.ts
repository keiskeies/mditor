/**
 * Tauri adapter — the single file allowed to import @tauri-apps/* (eslint guard).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, confirm, message } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { decideAccelReload, getNavGate } from "./navGate";
// The one accepted-image set (imagePasteModel is a pure module — no cycle).
import { IMAGE_EXTENSIONS } from "../editor/imagePasteModel.js";
import {
  type MBridge,
  type FsEntry,
  type ReadFileResult,
  type ReadBinaryResult,
  type BridgeEvent,
  type AppInfo,
  type SearchHit,
  type SearchRequest,
  type SearchResponse,
  BridgeError,
} from "./index";

type RawEntry = { name: string; path: string; dir: boolean; size: number; mtimeMs: number };

type RawSearchHit = {
  file: string;
  line: number;
  col: number;
  preview: string;
  matchStart: number;
  matchLen: number;
};
type RawSearchProgress = {
  searchId: string;
  filesScanned: number;
  hits: number;
  done: boolean;
  cancelled: boolean;
};

function toSearchHit(r: RawSearchHit): SearchHit {
  return {
    file: canonPath(r.file),
    line: Number(r.line),
    col: Number(r.col),
    preview: String(r.preview ?? ""),
    matchStart: Number(r.matchStart),
    matchLen: Number(r.matchLen),
  };
}

/**
 * One canonical path shape for the whole app: `/` separators, no Windows
 * verbatim (`\\?\`) prefix. The Rust side normalizes too, but dialog results
 * and events are normalized here so tree paths, tab paths, session paths and
 * watcher paths are always directly comparable.
 */
function canonPath(p: string): string {
  const body = p.startsWith("\\\\?\\") ? p.slice(4) : p;
  return body.replace(/\\/g, "/");
}

function toEntry(r: RawEntry): FsEntry {
  return { name: r.name, path: canonPath(r.path), dir: r.dir, size: r.size, mtimeMs: r.mtimeMs };
}

/** Tauri v2 serializes AppError as the error payload. */
function wrapTauriError(e: unknown): unknown {
  if (e && typeof e === "object" && "code" in e && "msg" in e) {
    const o = e as { code: string; msg: string };
    return new BridgeError(String(o.code), String(o.msg));
  }
  if (typeof e === "string") {
    // some setup errors come as plain strings
    return new BridgeError("Io", e);
  }
  return e;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return (await invoke<T>(cmd, args)) as T;
  } catch (e) {
    throw wrapTauriError(e);
  }
}

const MD_FILTERS = [
  { name: "Markdown / Text", extensions: ["md", "markdown", "mdown", "mdx", "txt"] },
  { name: "All Files", extensions: ["*"] },
];

// 《03》 R-07: the 插入图片 filter is IMAGE_EXTENSIONS (imagePasteModel), the
// one accepted-image set — see the rationale on that constant (avif out, bmp in).
// "All Files" stays offered like MD_FILTERS does, because a filter is a
// convenience, not a sandbox; the flow validates what actually arrives.
const IMAGE_FILTERS = [
  { name: "Image", extensions: [...IMAGE_EXTENSIONS] },
  { name: "All Files", extensions: ["*"] },
];

export function createTauriBridge(): MBridge {
  const listeners: Array<() => void> = [];
  const eventCbs = new Set<(e: BridgeEvent) => void>();

  // Wire Rust -> JS events once. Paths are normalized at this boundary so every
  // consumer compares the same shape (FR-file-09/11 path matching).
  void listen<unknown>("fs:changed", (ev) => {
    const p = ev.payload as { root?: string; paths?: string[] };
    for (const cb of eventCbs) {
      cb({
        kind: "fs:changed",
        root: canonPath(String(p.root ?? "")),
        paths: (p.paths ?? []).map((x) => canonPath(String(x))),
      });
    }
  }).then((un) => listeners.push(un));
  // FR-tab-04: a second launch (single-instance plugin) forwards its argv to this
  // instance. The payload is deliberately ignored — the paths live in the shell's
  // queue (see MBridge.takePendingOpens), which is also what survives a delivery
  // that arrives before this listener exists.
  void listen<unknown>("app:file-open", () => {
    for (const cb of eventCbs) cb({ kind: "app:file-open" });
  }).then((un) => listeners.push(un));

  // FR-file-08: the shell vetoed a native (✕)/Alt+F4 (`CloseRequested` ->
  // prevent_close in src-tauri/src/lib.rs) and is waiting for the page to run
  // the dirty guard. The answer is `close_window` (arm + close) or
  // `cancel_window_close` (release the claim so (✕) prompts again later).
  void listen<unknown>("mditor://close-request", () => {
    for (const cb of eventCbs) cb({ kind: "app:close-request" });
  }).then((un) => listeners.push(un));

  // WebView2 owns a list of "browser accelerator keys" (F3/Shift+F3 find, F5,
  // Ctrl+W, Ctrl+N, Ctrl+P, Ctrl+R, Ctrl+Shift+T...) that never reach the page.
  // They collide with MDitor's keymap, so ask the host to hand them over once
  // the window is live (M6 smoke: F3 silently did nothing in the exe).
  // The WebView2 docs note the setting only takes effect after the next
  // navigation, so when the host applied it we self-reload exactly once
  // (sessionStorage guard; everything we care about lives in the session file).
  // FR-tab-04 (B61-2): the reload below is a *document* decision — the tabs live in
  // this JS context, so a drain that empties the host queue right before it loses the
  // file. The decision is therefore published on the document's nav gate *before* the
  // navigation starts, and both the queue drain and session restore wait for it: a
  // document that is about to die never takes anything out of the host queue, so the
  // reloaded document finds the request still waiting there. No new host command, no
  // second store, no ordering gamble.
  //
  // The deadline is not decoration: session restore drains *behind* this gate, so an
  // adapter that never answered would keep the user's tabs from coming back. If the
  // host has not answered by then, no reload can be justified any more either — the
  // accelerator fix is then simply deferred to the next launch rather than taken as a
  // licence to navigate under a drain that already started.
  const gate = getNavGate();
  const ACCEL_DEADLINE_MS = 1500;
  const KEY = "mditor.accelFixReloaded";
  const deadline = setTimeout(() => gate.decide("keep"), ACCEL_DEADLINE_MS);
  void call<boolean>("configure_webview")
    .then((applied) => {
      clearTimeout(deadline);
      const alreadyReloaded = sessionStorage.getItem(KEY) !== null;
      if (decideAccelReload(gate, applied, alreadyReloaded) !== "reload") return;
      sessionStorage.setItem(KEY, "1");
      window.location.reload();
    })
    .catch(() => {
      // an old runtime without Settings3: the JS keymap still owns most keys, and
      // this document survives, so drains may go ahead
      clearTimeout(deadline);
      gate.decide("keep");
    });

  // M6 search streams (Appendix C): batches then a final progress(done).
  void listen<RawSearchProgress>("search:progress", (ev) => {
    const p = ev.payload;
    for (const cb of eventCbs) {
      cb({
        kind: "search:progress",
        searchId: String(p.searchId ?? ""),
        filesScanned: Number(p.filesScanned ?? 0),
        hits: Number(p.hits ?? 0),
        done: !!p.done,
        cancelled: !!p.cancelled,
      });
    }
  }).then((un) => listeners.push(un));
  void listen<{ searchId: string; hits: RawSearchHit[] }>("search:batch", (ev) => {
    const p = ev.payload;
    for (const cb of eventCbs) {
      cb({
        kind: "search:batch",
        searchId: String(p.searchId ?? ""),
        hits: (p.hits ?? []).map(toSearchHit),
      });
    }
  }).then((un) => listeners.push(un));

  return {
    async appInfo() {
      return (await call<AppInfo>("app_info")) as AppInfo;
    },
    async openFolder() {
      const p = await open({ directory: true, multiple: false, title: "打开文件夹 Open Folder" });
      if (typeof p !== "string" || !p) return null;
      await call("add_root", { path: p });
      return canonPath(p);
    },
    async openMarkdownFile() {
      const p = await open({ directory: false, multiple: false, filters: MD_FILTERS, title: "打开 Markdown" });
      if (typeof p !== "string" || !p) return null;
      await call("add_root", { path: p });
      return canonPath(p);
    },
    async openImageFile() {
      const p = await open({ directory: false, multiple: false, filters: IMAGE_FILTERS, title: "插入图片" });
      if (typeof p !== "string" || !p) return null;
      // same root-authorization rule as openMarkdownFile: the picked file may
      // live outside the workspace, and readBinary below is only answered for
      // authorized roots.
      await call("add_root", { path: p });
      return canonPath(p);
    },
    async saveAs() {
      const p = await save({
        filters: MD_FILTERS,
        title: "另存为 Save As",
        defaultPath: "untitled.md",
      });
      if (typeof p !== "string" || !p) return null;
      await call("add_root", { path: parentDir(p) });
      return canonPath(p);
    },
    async listDir(path) {
      const rows = await call<RawEntry[]>("list_dir", { path });
      return rows.map(toEntry);
    },
    async readFile(path) {
      const r = await call<{
        text: string;
        mtimeMs: number;
        size: number;
        eol: string;
        hadBom: boolean;
        encodingWarning?: string;
      }>("read_file", { path });
      const out: ReadFileResult = {
        text: r.text,
        mtimeMs: r.mtimeMs,
        size: r.size,
        eol: r.eol === "crlf" ? "crlf" : "lf",
        hadBom: !!r.hadBom,
      };
      if (r.encodingWarning) out.encodingWarning = r.encodingWarning;
      return out;
    },
    async writeFile(path, text, eol, bom) {
      return await call<{ mtimeMs: number }>("write_file", {
        path,
        text,
        eol: eol ?? "lf",
        bom: bom ?? false,
      });
    },
    async writeBinary(path, base64) {
      return await call<{ mtimeMs: number }>("write_binary", { path, base64 });
    },
    async readBinary(path, maxBytes) {
      return await call<ReadBinaryResult>("read_binary", { path, maxBytes: maxBytes ?? null });
    },
    async createFile(path) {
      return toEntry(await call<RawEntry>("create_file", { path }));
    },
    async createDir(path) {
      return toEntry(await call<RawEntry>("create_dir", { path }));
    },
    async rename(path, newPath) {
      return toEntry(await call<RawEntry>("rename", { path, newPath }));
    },
    async remove(path, toTrash) {
      await call("remove", { path, toTrash: toTrash ?? true });
    },
    async exists(path) {
      const r = await call<{ exists: boolean; isDir: boolean }>("exists", { path });
      return { exists: r.exists, isDir: r.isDir };
    },
    async stat(path) {
      return toEntry(await call<RawEntry>("stat", { path }));
    },
    async listTree(path, extensions) {
      const r = await call<{ paths: string[]; truncated: boolean }>("list_tree", { path, extensions });
      return { paths: r.paths ?? [], truncated: !!r.truncated };
    },
    async search(req: SearchRequest) {
      const r = await call<SearchResponse>("search", { req });
      return {
        searchId: String(r.searchId ?? req.searchId),
        hits: (r.hits ?? []).map(toSearchHit),
        filesScanned: Number(r.filesScanned ?? 0),
        truncated: !!r.truncated,
        cancelled: !!r.cancelled,
        ...(r.error ? { error: String(r.error) } : {}),
      };
    },
    async cancelSearch(searchId: string) {
      await call("cancel_search", { searchId });
    },
    async watchRoot(path) {
      await call("watch_start", { path });
    },
    async unwatchRoot() {
      await call("watch_stop");
    },
    async revealInFolder(path) {
      try {
        await revealItemInDir(path);
      } catch {
        /* best-effort: no file manager on this platform */
      }
    },
    async copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        /* clipboard may be unavailable; callers show the value anyway */
      }
    },
    async addRoot(path) {
      await call("add_root", { path });
    },
    async takePendingOpens() {
      const rows = await call<string[]>("take_pending_opens");
      return (rows ?? []).map(canonPath);
    },
    onEvent(cb) {
      eventCbs.add(cb);
      return () => eventCbs.delete(cb);
    },
    async openExternal(url) {
      if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) {
        await openUrl(url);
      } else {
        throw new BridgeError("InvalidPath", "only http/https/mailto links may be opened");
      }
    },
    async confirm(title, messageText) {
      return await confirm(messageText, { title, kind: "warning" });
    },
    async alert(title, messageText) {
      await message(messageText, { title, kind: "info" });
    },
    async closeWindow() {
      // appendix A Ctrl+Shift+W; the page already ran the FR-file-08 confirm.
      // The shell arms its veto-release before calling Window::close(), which
      // re-raises CloseRequested — see src-tauri/src/commands/mod.rs.
      await call<null>("close_window");
    },
    async cancelWindowClose() {
      await call<null>("cancel_window_close");
    },
    async touchWindowClose() {
      await call<null>("touch_window_close");
    },
    async setTitle(title) {
      // FR-file-08 dirty marker in the *window* title. Requires the
      // core:window:allow-set-title capability (capabilities/default.json).
      await getCurrentWindow().setTitle(title);
    },
    async readAppData(name) {
      const s = await call<string | null>("read_app_data", { name });
      // externally authored files (editors, shell redirection) may carry a BOM;
      // strip it so JSON.parse at the call sites never trips on it
      return typeof s === "string" ? s.replace(/^\uFEFF/, "") : null;
    },
    async writeAppData(name, text) {
      await call("write_app_data", { name, text });
    },
    assetUrl(path) {
      try {
        return convertFileSrc(path);
      } catch {
        return "";
      }
    },
  };
}

function parentDir(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
}

export function isTauriEnv(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}
