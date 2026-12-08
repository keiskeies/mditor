/**
 * MBridge — the ONLY platform seam (design doc §3.4).
 * Nothing outside src/bridge may import @tauri-apps/* (enforced by eslint).
 */

export interface FsEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

export interface ReadFileResult {
  text: string;
  mtimeMs: number;
  size: number;
  /** normalized LF text; remember eol to restore on save */
  eol: "lf" | "crlf";
  hadBom: boolean;
  encodingWarning?: string;
}

export interface ReadBinaryResult {
  /** standard-alphabet base64, no data-URL prefix */
  base64: string;
  size: number;
  mtimeMs: number;
}

export interface ExistsResult {
  exists: boolean;
  isDir: boolean;
}

export type UiMode = "desktop" | "mobile";

export interface AppInfo {
  version: string;
  platform: string; // windows | macos | linux | android | ios | harmony
  uiMode: UiMode;
}

export type BridgeEvent =
  | { kind: "fs:changed"; root: string; paths: string[] }
  | { kind: "app:file-open" }
  | { kind: "app:folder-open"; path: string }
  /** FR-file-08: the native (✕) asked to close; the page owns the guard. */
  | { kind: "app:close-request" }
  | { kind: "search:progress"; searchId: string; filesScanned: number; hits: number; done: boolean; cancelled: boolean }
  | { kind: "search:batch"; searchId: string; hits: SearchHit[] };

/** FR-search-04: one workspace-wide match (Appendix C contract). */
export interface SearchHit {
  /** absolute, bridge-normalized path ('/' separators) */
  file: string;
  /** 1-based line number */
  line: number;
  /** 0-based *character* column of the match inside the line */
  col: number;
  /** trimmed line window containing the match (<= 240 chars) */
  preview: string;
  /** offset of the match inside `preview` */
  matchStart: number;
  /** length of the match inside `preview` */
  matchLen: number;
}

export interface SearchRequest {
  root: string;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  globInclude: string;
  globExclude: string;
  maxHits: number;
  searchId: string;
}

export interface SearchResponse {
  searchId: string;
  hits: SearchHit[];
  filesScanned: number;
  truncated: boolean;
  cancelled: boolean;
  error?: string;
}

export interface MBridge {
  appInfo(): Promise<AppInfo>;
  /** native folder picker; null on cancel. Authorizes the root for IO. */
  openFolder(): Promise<string | null>;
  /** native md/txt file picker; null on cancel. */
  openMarkdownFile(): Promise<string | null>;
  /**
   * 《03》 R-07 插入图片: native image picker (the extension filter is
   * `IMAGE_EXTENSIONS` from imagePasteModel — an offer the paste pipeline
   * refuses would be a UX bug, so the two lists are one set); null on cancel.
   */
  openImageFile(): Promise<string | null>;
  /** native save-as dialog; null on cancel. */
  saveAs(): Promise<string | null>;
  listDir(path: string): Promise<FsEntry[]>;
  readFile(path: string): Promise<ReadFileResult>;
  writeFile(path: string, text: string, eol?: "lf" | "crlf", bom?: boolean): Promise<{ mtimeMs: number }>;
  /**
   * FR-ed-10: write raw bytes (a clipboard image). Separate from `writeFile`
   * because the text path normalises EOL and may add a BOM — both corrupt a PNG.
   * The payload travels as base64 since JSON is the only IPC shape; `bytes` is
   * the page-side convenience wrapper, `writeBinary` is what hosts implement.
   */
  writeBinary(path: string, base64: string): Promise<{ mtimeMs: number }>;
  /**
   * F-18 (《01》 §6.3 「图片二进制读接口与导出内联」): read raw bytes as base64.
   * The mirror of `writeBinary` for the same reason — JSON is the only IPC shape,
   * and `readFile` cannot serve: it lossy-decodes UTF-8, which silently rewrites
   * any PNG into U+FFFD garbage. `maxBytes` is the caller's cap, checked against
   * the file's size *before* the read, so a stray `C:\Windows\System32\...`
   * cannot be dragged into an export as a multi-hundred-MB base64 string.
   */
  readBinary(path: string, maxBytes?: number): Promise<ReadBinaryResult>;
  createFile(path: string): Promise<FsEntry>;
  createDir(path: string): Promise<FsEntry>;
  rename(path: string, newPath: string): Promise<FsEntry>;
  remove(path: string, toTrash?: boolean): Promise<void>;
  exists(path: string): Promise<ExistsResult>;
  stat(path: string): Promise<FsEntry>;
  /** FR-file-14: recursive scan for quick-open; workspace-relative '/' paths */
  listTree(path: string, extensions: string[]): Promise<{ paths: string[]; truncated: boolean }>;
  /** FR-file-11: start watching a workspace root (events arrive via onEvent) */
  watchRoot(path: string): Promise<void>;
  unwatchRoot(): Promise<void>;
  /** FR-search-04: workspace-wide search; incremental batches arrive via onEvent */
  search(req: SearchRequest): Promise<SearchResponse>;
  cancelSearch(searchId: string): Promise<void>;
  /** reveal in OS file manager (Explorer/Finder); best-effort */
  revealInFolder(path: string): Promise<void>;
  /** put plain text on the system clipboard (copy path) */
  copyText(text: string): Promise<void>;
  /** authorize an extra root (e.g. paths from CLI/open-with) */
  addRoot(path: string): Promise<void>;
  /**
   * FR-tab-04: drain the shell's queue of files handed over by a *second* launch
   * (single-instance). The queue is the single authority for those paths: the
   * matching `app:file-open` event is only a wake-up and carries no payload,
   * because Tauri *drops* events emitted to a page that has no listener yet — and
   * that is exactly the window-creation race a second launch can hit. Draining
   * makes delivery idempotent: a path can be opened once whatever order the two
   * channels arrive in. Hosts without a second-launch protocol (web bridge) keep
   * an in-memory queue so the same page logic is testable there.
   */
  takePendingOpens(): Promise<string[]>;
  onEvent(cb: (e: BridgeEvent) => void): () => void;
  openExternal(url: string): Promise<void>;
  confirm(title: string, message: string): Promise<boolean>;
  alert(title: string, message: string): Promise<void>;
  /** appendix A `Ctrl+Shift+W` 关闭窗口. Best-effort; no-op in browser/dev. */
  closeWindow(): Promise<void>;
  /**
   * FR-file-08: the page decided *not* to close after a native (✕) request.
   * The Rust side releases its veto claim so the next (✕) prompts again
   * instead of leaving the window uncloseable; hosts without a close handshake
   * (web bridge) just count the intent.
   */
  cancelWindowClose(): Promise<void>;
  /**
   * Heartbeat while a dirty-buffer prompt is open, so the shell's stall hatch
   * (which lets a wedged renderer's window close anyway) never fires against a
   * live page. No-op on hosts without a pending claim.
   */
  touchWindowClose(): Promise<void>;
  /**
   * FR-file-08: drive the *window* title — the `*` dirty marker lives there,
   * not only on the tab dot. The web bridge writes `document.title`.
   */
  setTitle(title: string): Promise<void>;
  readAppData(name: string): Promise<string | null>;
  writeAppData(name: string, text: string): Promise<void>;
  /** convert an fs path to a URL an <img> can load (asset protocol) */
  assetUrl(path: string): string;
}

let impl: MBridge | null = null;

export function setBridge(b: MBridge): void {
  impl = b;
}

export function bridge(): MBridge {
  if (!impl) throw new Error("bridge not installed (call installBridge() at startup)");
  return impl;
}

/** Error shape produced by Rust AppError serialization. */
export class BridgeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function isBridgeError(e: unknown): e is BridgeError {
  return e instanceof BridgeError;
}
