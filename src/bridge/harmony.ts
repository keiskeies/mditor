/**
 * HarmonyOS adapter — wraps the ETS-injected global `mditorBridge`
 * (platform/harmony/entry/src/main/ets/model/bridge.ets) into the MBridge
 * contract (§3.4). The ETS side exposes the same 32 sync/async methods as
 * its javaScriptProxy methodList; `onEvent` is page-local: ETS code pushes
 * events by calling `window.__mditorEmit(JSON.stringify(evt))` through the
 * WebviewController.
 *
 * Detection: the shell injects the proxy before page load, so
 * `window.mditorBridge` exists at installBridge() time.
 *
 * Proxy call rules:
 *   - async proxy methods return the *result* directly (the ArkWeb promise
 *     is the JS native promise on the page side);
 *   - `assetUrl` is in methodList but not asyncMethodList → sync call;
 *   - every proxy call may throw a JS Error from the ETS side — we map
 *     those to BridgeError("Io") like the tauri adapter does.
 */
import {
  type MBridge,
  type FsEntry,
  type ReadFileResult,
  type ReadBinaryResult,
  type ExistsResult,
  type BridgeEvent,
  type AppInfo,
  type SearchRequest,
  type SearchResponse,
  BridgeError,
} from "./index";

interface HarmonyProxy {
  appInfo(): Promise<AppInfo>;
  openFolder(): Promise<string | null>;
  openMarkdownFile(): Promise<string | null>;
  openImageFile(): Promise<string | null>;
  saveAs(): Promise<string | null>;
  listDir(path: string): Promise<FsEntry[]>;
  readFile(path: string): Promise<ReadFileResult>;
  writeFile(path: string, text: string, eol?: string, bom?: boolean): Promise<{ mtimeMs: number }>;
  writeBinary(path: string, base64: string): Promise<{ mtimeMs: number }>;
  readBinary(path: string, maxBytes?: number): Promise<ReadBinaryResult>;
  createFile(path: string): Promise<FsEntry>;
  createDir(path: string): Promise<FsEntry>;
  rename(path: string, newPath: string): Promise<FsEntry>;
  remove(path: string, toTrash?: boolean): Promise<void>;
  exists(path: string): Promise<ExistsResult>;
  stat(path: string): Promise<FsEntry>;
  listTree(path: string, extensions: string[]): Promise<{ paths: string[]; truncated: boolean }>;
  watchRoot(path: string): Promise<void>;
  unwatchRoot(): Promise<void>;
  search(req: SearchRequest): Promise<SearchResponse>;
  cancelSearch(searchId: string): Promise<void>;
  revealInFolder(path: string): Promise<void>;
  copyText(text: string): Promise<void>;
  addRoot(path: string): Promise<void>;
  takePendingOpens(): Promise<string[]>;
  openExternal(url: string): Promise<void>;
  confirm(title: string, message: string): Promise<boolean>;
  alert(title: string, message: string): Promise<void>;
  closeWindow(): Promise<void>;
  cancelWindowClose(): Promise<void>;
  touchWindowClose(): Promise<void>;
  setTitle(title: string): Promise<void>;
  readAppData(name: string): Promise<string | null>;
  writeAppData(name: string, text: string): Promise<void>;
  assetUrl(path: string): string;
}

/** The event sink the ETS host drives via controller.runJavaScript. */
declare global {
  interface Window {
    mditorBridge?: HarmonyProxy;
    __mditorEmit?: (json: string) => void;
  }
}

export function isHarmonyEnv(): boolean {
  return typeof window !== "undefined" && !!window.mditorBridge;
}

function wrapHarmonyError(e: unknown): unknown {
  if (e instanceof BridgeError) return e;
  if (e instanceof Error) return new BridgeError("Io", e.message);
  if (typeof e === "string") return new BridgeError("Io", e);
  return e;
}

async function call<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw wrapHarmonyError(e);
  }
}

function p(): HarmonyProxy {
  const proxy = window.mditorBridge;
  if (!proxy) throw new BridgeError("Io", "mditorBridge proxy missing");
  return proxy;
}

const listeners = new Set<(e: BridgeEvent) => void>();

/** Install the page-side event sink (idempotent). */
function ensureEventSink(): void {
  if (window.__mditorEmit) return;
  window.__mditorEmit = (json: string) => {
    let evt: BridgeEvent;
    try {
      evt = JSON.parse(json) as BridgeEvent;
    } catch {
      return;
    }
    for (const cb of listeners) {
      try {
        cb(evt);
      } catch {
        // one failing listener must not break the others
      }
    }
  };
}

export function createHarmonyBridge(): MBridge {
  ensureEventSink();
  return {
    appInfo: () => call(() => p().appInfo()),
    openFolder: () => call(() => p().openFolder()),
    openMarkdownFile: () => call(() => p().openMarkdownFile()),
    openImageFile: () => call(() => p().openImageFile()),
    saveAs: () => call(() => p().saveAs()),
    listDir: (path) => call(() => p().listDir(path)),
    readFile: (path) =>
      call(async () => {
        const r = await p().readFile(path);
        return {
          text: r.text,
          mtimeMs: r.mtimeMs,
          size: r.size,
          eol: r.eol === "crlf" ? "crlf" : "lf",
          hadBom: !!r.hadBom,
          encodingWarning: r.encodingWarning,
        };
      }),
    writeFile: (path, text, eol, bom) => call(() => p().writeFile(path, text, eol, bom)),
    writeBinary: (path, base64) => call(() => p().writeBinary(path, base64)),
    readBinary: (path, maxBytes) => call(() => p().readBinary(path, maxBytes)),
    createFile: (path) => call(() => p().createFile(path)),
    createDir: (path) => call(() => p().createDir(path)),
    rename: (path, newPath) => call(() => p().rename(path, newPath)),
    remove: (path, toTrash) => call(() => p().remove(path, toTrash)),
    exists: (path) => call(() => p().exists(path)),
    stat: (path) => call(() => p().stat(path)),
    listTree: (path, extensions) => call(() => p().listTree(path, extensions)),
    watchRoot: (path) => call(() => p().watchRoot(path)),
    unwatchRoot: () => call(() => p().unwatchRoot()),
    search: (req) => call(() => p().search(req)),
    cancelSearch: (searchId) => call(() => p().cancelSearch(searchId)),
    revealInFolder: (path) => call(() => p().revealInFolder(path)),
    copyText: (text) => call(() => p().copyText(text)),
    addRoot: (path) => call(() => p().addRoot(path)),
    takePendingOpens: () => call(() => p().takePendingOpens()),
    onEvent(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    openExternal: (url) => call(() => p().openExternal(url)),
    confirm: (title, message) => call(() => p().confirm(title, message)),
    alert: (title, message) => call(() => p().alert(title, message)),
    closeWindow: () => call(() => p().closeWindow()),
    cancelWindowClose: () => call(() => p().cancelWindowClose()),
    touchWindowClose: () => call(() => p().touchWindowClose()),
    setTitle: (title) => call(() => p().setTitle(title)),
    readAppData: (name) => call(() => p().readAppData(name)),
    writeAppData: (name, text) => call(() => p().writeAppData(name, text)),
    // sync proxy method (methodList entry outside asyncMethodList)
    assetUrl: (path) => {
      try {
        return p().assetUrl(path);
      } catch (e) {
        throw wrapHarmonyError(e);
      }
    },
  };
}
