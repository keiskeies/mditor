/**
 * Web bridge — browser dev mode & Playwright E2E & unit tests.
 * In-memory filesystem. This is also the reference implementation for the Harmony (ArkWeb) shell.
 * `confirm`/`alert` fall back to the matching `window.*` dialog; the four pickers (folder /
 * markdown / image / save-as) have no browser equivalent to fall back to, so they answer with a
 * fixed `/Root` path the suites seed and assert against — a fixture, not a user choice. Real
 * pickers exist on the Tauri bridge (native dialog) and the Harmony bridge (`@ohos.file.picker`).
 */
import {
  type MBridge,
  type FsEntry,
  type BridgeEvent,
  type AppInfo,
  type SearchHit,
  type SearchRequest,
  type SearchResponse,
  BridgeError,
} from "./index";
import { DEFAULT_MAX_HITS, relIgnored, scanText } from "../search/scanFiles.js";
import { buildGlobSet, globAllows } from "../search/glob.js";
import { getNavGate } from "./navGate.js";

interface MemNode {
  text?: string;
  /** F-18: base64 payload for files written through `writeBinary` (or seeded as one). */
  bin?: string;
  dir?: boolean;
  mtimeMs: number;
  /**
   * 《03》 R-14: the encoding facts of this node's *bytes*, recorded beside the buffer
   * rather than derived from it at read time. `text` is the canonical LF body the editor
   * holds — the search index (`scanText`), `nodeSize` and every seeded fixture read it
   * directly, so making it carry CRLF would change what a file *contains* in order to
   * record how it is *written*. Rust keeps the same split: it detects, then hands back
   * `raw.replace("\r\n","\n")` (`fs.rs:293-324`).
   */
  eol?: "lf" | "crlf";
  bom?: boolean;
}

/**
 * The BOM as a string, spelled from its code point for the reason stated in `splitEncoding`.
 */
const BOM_MARK = String.fromCodePoint(0xfeff);

/**
 * Split the bytes-shape of a stored document into the LF buffer plus the facts the
 * desktop shell would report for the same bytes.
 *
 * The dominance rule is copied from `read_file_impl` (`fs.rs:310-315`) rather than
 * reinvented: CRLF wins when it accounts for at least half of all newlines *and* there is
 * at least one of them. A mixed file therefore resolves the same way in the exe and in
 * the browser, which matters because this bridge is the reference implementation the
 * Harmony shell is written against (module header).
 */
function splitEncoding(raw: string): { text: string; eol: "lf" | "crlf"; bom: boolean } {
  // The BOM is matched by code point, never by a pasted character: U+FEFF is invisible in
  // source, and a silently lost one degrades to startsWith("") — which then reports every
  // document as BOM-prefixed. Rust runs the same test on bytes ([0xEF, 0xBB, 0xBF], fs.rs:294).
  const bom = raw.charCodeAt(0) === 0xFEFF;
  const body = bom ? raw.slice(1) : raw;
  const crlf = body.match(/\r\n/g)?.length ?? 0;
  const lfTotal = body.match(/\n/g)?.length ?? 0;
  return {
    text: body.replace(/\r\n/g, "\n"),
    eol: crlf > 0 && crlf * 2 >= lfTotal ? "crlf" : "lf",
    bom,
  };
}

export interface WebBridgeOptions {
  /** seed files at /Root (virtual) */
  seed?: Record<string, string>;
  /**
   * F-18: seed files at /Root as *binary* payloads (base64), readable through
   * `readBinary`. A markdown export has to inline a real image, and the only
   * other way to get bytes into this in-memory FS is a paste event.
   */
  seedBinary?: Record<string, string>;
  platform?: string;
}

export function createWebBridge(opts: WebBridgeOptions = {}): MBridge {
  const files = new Map<string, MemNode>();
  const ROOT = "/Root";
  // monotonic clock: two writes in the same ms still get distinct mtimes, which
  // keeps the FR-file-09 baseline comparison deterministic in tests
  let lastTick = 0;
  const tick = (): number => {
    const now = Date.now();
    lastTick = now > lastTick ? now : lastTick + 1;
    return lastTick;
  };
  const eventCbs = new Set<(e: BridgeEvent) => void>();
  // FR-tab-04 (B61-2): this bridge owns no document navigation, so the answer is
  // immediately `keep` — the queue drain must not sit waiting on a decision that is
  // already known, in dev or in every page test that exercises the delivery.
  getNavGate().decide("keep");
  let pendingOpens: string[] = [];
  const emit = (e: BridgeEvent): void => {
    for (const cb of eventCbs) cb(e);
  };
  // FR-file-08 handshake test hook: the browser shell has no native (✕), so a
  // test (or the dev console) can fire the same event the Tauri shell emits after
  // it vetoes CloseRequested. `app:close-request` is the only event kind the page
  // cannot produce by itself, so without this the protocol is untestable here.
  (globalThis as Record<string, unknown>).__mditor_emitCloseRequest = (): void => {
    emit({ kind: "app:close-request" });
  };
  // FR-tab-04 stand-in: the browser shell has no second launch, so a test (or the dev
  // console) queues a path the way the single-instance plugin would, then fires the
  // same wake-up the Tauri shell emits. Both halves of the protocol are exercised:
  // the path arrives through the queue, never through the event.
  (globalThis as Record<string, unknown>).__mditor_queueFileOpen = (path: string): void => {
    const p = norm(path);
    // mirror the shell queue's dedup (Rust `AppState::queue_open`, pinned by
    // `queue_open_dedupes_and_drains_once`): one launch naming one file twice still
    // means 「open it once」. The authority for dedup is the *queue*, never the drain —
    // a drain-side set would let a duplicate reach `openFile(...forceReloadIfClean)`,
    // which re-reads the disk and would discard unsaved edits made after the first open.
    if (!pendingOpens.includes(p)) pendingOpens.push(p);
    emit({ kind: "app:file-open" });
  };
  const fireTreeChange = (path: string): void => {
    emit({ kind: "fs:changed", root: ROOT, paths: [path] });
  };
  files.set(ROOT, { dir: true, mtimeMs: tick() });
  const seed = opts.seed ?? {
    "welcome.md":
      "# Welcome to MDitor\n\nThis is the **web bridge** (in-memory FS) used for dev & E2E.\n\n- item one\n- [ ] todo\n",
  };
  // A seeded fixture is *bytes*, so it goes through the same detector a read does: a test
  // that seeds `"a\r\nb"` must get a tab whose 编码 cell says CRLF, not one that silently
  // became LF. Every current fixture is plain LF, so this is a no-op for them.
  for (const [name, raw] of Object.entries(seed)) {
    const enc = splitEncoding(raw);
    files.set(`${ROOT}/${name}`, { text: enc.text, eol: enc.eol, bom: enc.bom, mtimeMs: tick() });
  }
  for (const [name, bin] of Object.entries(opts.seedBinary ?? {})) {
    files.set(`${ROOT}/${name}`, { bin, mtimeMs: tick() });
  }

  const norm = (p: string): string => {
    if (!p.startsWith("/")) throw new BridgeError("InvalidPath", `web bridge path must be absolute: ${p}`);
    const parts: string[] = [];
    for (const seg of p.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (!parts.length) throw new BridgeError("Permission", "escapes root");
        parts.pop();
        continue;
      }
      parts.push(seg);
    }
    const out = "/" + parts.join("/");
    // sandbox: everything must live under the authorized workspace root
    if (out !== ROOT && !out.startsWith(ROOT + "/")) {
      throw new BridgeError("Permission", `path not under an authorized root: ${p}`);
    }
    return out;
  };

  const parentOf = (p: string): string => {
    const i = p.lastIndexOf("/");
    return i <= 0 ? "/" : p.slice(0, i);
  };

  const get = (p: string): MemNode | undefined => files.get(p);
  /** decoded byte count of a base64 payload, without decoding it */
  const decodedSize = (b64: string): number => {
    const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
    const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    return (clean.length / 4) * 3 - pad;
  };
  const nodeSize = (n: MemNode): number => (n.bin !== undefined ? decodedSize(n.bin) : (n.text ?? "").length);
  const naturalCmp = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });

  let watching: string | null = null;
  /** FR-search-04 cancel flags, keyed by searchId (mirrors Rust AppState) */
  const cancelledFlag = new Set<string>();
  const IGNORE_DIRS = new Set([
    ".git", ".svn", ".hg", "node_modules", "target", "dist", "build", "out", "__pycache__",
    ".venv", "venv", ".idea", ".vscode", ".next", ".nuxt", "vendor", "Library", "AppData",
  ]);
  const MAX_TREE_ENTRIES = 20_000;

  return {
    async appInfo(): Promise<AppInfo> {
      return { version: "web", platform: opts.platform ?? "web", uiMode: "desktop" };
    },
    async openFolder() {
      return ROOT;
    },
    async openMarkdownFile() {
      return `${ROOT}/welcome.md`;
    },
    async openImageFile() {
      // Same fixture policy as openMarkdownFile: hand back a stable path. The
      // file exists only when a test seeds it via `seedBinary` — the fixture
      // deliberately does NOT auto-seed, because m0 pins `listDir("/Root")` to
      // exactly the seed, and a flow that read a path nobody put there would
      // pass for the wrong reason.
      return `${ROOT}/picked.png`;
    },
    async saveAs() {
      return `${ROOT}/saved.md`;
    },
    async listDir(path) {
      const p = norm(path);
      const n = get(p);
      if (!n) throw new BridgeError("NotFound", `not found: ${path}`);
      if (!n.dir) throw new BridgeError("InvalidPath", `not a directory: ${path}`);
      const prefix = p === "/" ? "/" : p + "/";
      const out: FsEntry[] = [];
      for (const [full, node] of files) {
        if (!full.startsWith(prefix) || full === p) continue;
        const rest = full.slice(prefix.length);
        if (!rest || rest.includes("/")) continue;
        out.push({ name: rest, path: full, dir: !!node.dir, size: nodeSize(node), mtimeMs: node.mtimeMs });
      }
      out.sort((a, b) => (a.dir === b.dir ? naturalCmp(a.name, b.name) : a.dir ? -1 : 1));
      return out;
    },
    async readFile(path) {
      const p = norm(path);
      const n = get(p);
      if (!n) throw new BridgeError("NotFound", `not found: ${path}`);
      if (n.dir) throw new BridgeError("InvalidPath", "is a directory");
      // 「纯文本编辑」: mirror the shell's NUL-byte refusal — a `bin` payload (or a
      // text buffer containing U+0000) is binary, and the editor is a text surface.
      if (n.bin !== undefined || (n.text ?? "").includes("\u0000")) {
        throw new BridgeError("BinaryFile", `${path} appears to be binary (NUL byte)`);
      }
      // The facts were recorded when the bytes arrived (seed, writeFile); a node written
      // before R-14 could not know them, and 「LF, no BOM」 is what its stored LF body says.
      // `size` stays the buffer length: this host has no disk to stat, and the one
      // byte-accurate readout in the app (statusbar 文件大小) measures the editor's UTF-8
      // payload, not this number.
      return {
        text: n.text ?? "",
        mtimeMs: n.mtimeMs,
        size: (n.text ?? "").length,
        eol: n.eol ?? "lf",
        hadBom: n.bom ?? false,
      };
    },
    async writeFile(path, text, eol, bom) {
      const p = norm(path);
      if (get(p)?.dir) throw new BridgeError("InvalidPath", "is a directory");
      const par = get(parentOf(p));
      if (!par?.dir) throw new BridgeError("NotFound", `parent missing: ${parentOf(p)}`);
      const now = tick();
      // FR-file-15 「保存时保持原样式」: build the bytes `write_file_impl` would build
      // (`fs.rs:336-352`) and store them *through the same detector a read uses*. That is
      // the whole point — the node's recorded facts are what a re-read would report, so a
      // CRLF document cannot be quietly rewritten as LF, and a readout can never disagree
      // with the next read. Note the deliberate Rust quirk this preserves: `eol: "crlf"`
      // on a document with no newline at all stores no CR, so the re-read says LF.
      const raw = (bom ? BOM_MARK : "") + (eol === "crlf" ? text.replace(/\n/g, "\r\n") : text);
      const enc = splitEncoding(raw);
      files.set(p, { text: enc.text, eol: enc.eol, bom: enc.bom, mtimeMs: now });
      // notify would fire for our own writes too; FR-file-09 dedupes via the mtime baseline
      if (watching) fireTreeChange(p);
      return { mtimeMs: now };
    },
    async writeBinary(path, base64) {
      // FR-ed-10 / F-18: the in-memory FS keeps the payload as base64 in its own
      // slot, so `readBinary` can hand the exact bytes back — the export inlines
      // an image it wrote through the same seam (FR-ed-10 paste → FR-pv-06 export).
      const p = norm(path);
      if (get(p)?.dir) throw new BridgeError("InvalidPath", "is a directory");
      const par = get(parentOf(p));
      if (!par?.dir) throw new BridgeError("NotFound", `parent missing: ${parentOf(p)}`);
      const now = tick();
      files.set(p, { bin: base64, mtimeMs: now });
      if (watching) fireTreeChange(p);
      return { mtimeMs: now };
    },
    async readBinary(path, maxBytes) {
      const p = norm(path);
      const n = get(p);
      if (!n) throw new BridgeError("NotFound", `not found: ${path}`);
      if (n.dir) throw new BridgeError("InvalidPath", "is a directory");
      if (n.bin === undefined) throw new BridgeError("InvalidPath", `${path} was not written as binary`);
      // mirrors the shell: the cap is checked against the decoded size, before the
      // payload is handed over, so a caller cannot smuggle a huge file through.
      const size = decodedSize(n.bin);
      if (maxBytes !== undefined && size > maxBytes) throw new BridgeError("TooLarge", `${path} is larger than ${maxBytes} bytes`);
      return { base64: n.bin, size, mtimeMs: n.mtimeMs };
    },
    async createFile(path) {
      const p = norm(path);
      if (files.has(p)) throw new BridgeError("InvalidPath", "exists");
      files.set(p, { text: "", mtimeMs: tick() });
      if (watching) fireTreeChange(p);
      return entry(p);
    },
    async createDir(path) {
      const p = norm(path);
      if (files.has(p)) throw new BridgeError("InvalidPath", "exists");
      files.set(p, { dir: true, mtimeMs: tick() });
      if (watching) fireTreeChange(p);
      return entry(p);
    },
    async rename(path, newPath) {
      const a = norm(path);
      const b = norm(newPath);
      const n = get(a);
      if (!n) throw new BridgeError("NotFound", a);
      if (files.has(b)) throw new BridgeError("InvalidPath", "target exists");
      files.delete(a);
      files.set(b, n);
      if (n.dir) {
        const from = a + "/";
        for (const [k, v] of [...files]) if (k.startsWith(from)) {
          files.delete(k);
          files.set(b + "/" + k.slice(from.length), v);
        }
      }
      if (watching) emit({ kind: "fs:changed", root: watching, paths: [a, b] });
      return entry(b);
    },
    async remove(path) {
      const p = norm(path);
      if (!get(p)) throw new BridgeError("NotFound", p);
      for (const k of [...files.keys()]) if (k === p || k.startsWith(p + "/")) files.delete(k);
      if (watching) fireTreeChange(p);
    },
    async exists(path) {
      const n = get(norm(path));
      return { exists: !!n, isDir: !!n?.dir };
    },
    async stat(path) {
      const p = norm(path);
      if (!get(p)) throw new BridgeError("NotFound", p);
      return entry(p);
    },
    async listTree(path, extensions) {
      const p = norm(path);
      const n = get(p);
      if (!n) throw new BridgeError("NotFound", p);
      if (!n.dir) throw new BridgeError("InvalidPath", "not a directory");
      const exts = (extensions ?? []).map((e) => e.replace(/^\./, "").toLowerCase());
      const prefix = p + "/";
      const out: string[] = [];
      let truncated = false;
      for (const [full, node] of files) {
        if (!full.startsWith(prefix) || node.dir) continue;
        const rel = full.slice(prefix.length);
        if (rel.split("/").some((seg) => IGNORE_DIRS.has(seg) || seg.startsWith("."))) continue;
        const ext = (rel.slice(rel.lastIndexOf(".") + 1) || "").toLowerCase();
        if (exts.length && !exts.includes(ext)) continue;
        if (out.length >= MAX_TREE_ENTRIES) {
          truncated = true;
          break;
        }
        out.push(rel);
      }
      out.sort();
      return { paths: out, truncated };
    },
    /**
     * FR-search-04 over the in-memory FS — the same pure scan engine the unit
     * tests pin (src/search/scanFiles.ts), which is also the reference the
     * Rust scanner mirrors. Emits search:batch / search:progress exactly like
     * the Tauri adapter so panel code paths are shared.
     */
    async search(req: SearchRequest): Promise<SearchResponse> {
      const maxHits = Math.max(1, req.maxHits ?? DEFAULT_MAX_HITS);
      const flags = { caseSensitive: req.caseSensitive, wholeWord: req.wholeWord, regex: req.regex };
      const inc = buildGlobSet(req.globInclude ?? "");
      const exc = buildGlobSet(req.globExclude ?? "");
      const all: SearchHit[] = [];
      let filesScanned = 0;
      let truncated = false;
      let cancelled = false;
      let batch: SearchHit[] = [];
      // deterministic walk order (Rust walkdir order is FS-dependent; tests pin
      // the *content* contract, not visit order)
      const prefix = req.root === ROOT ? ROOT + "/" : req.root + "/";
      const walked = [...files.keys()].filter((k) => k.startsWith(prefix)).sort();
      for (const full of walked) {
        const node = files.get(full);
        if (!node || node.dir) continue;
        const rel = full.slice(prefix.length);
        if (relIgnored(rel)) continue;
        if (cancelledFlag.has(req.searchId)) {
          cancelled = true;
          break;
        }
        filesScanned++;
        if (!globAllows(inc, exc, rel)) continue;
        const r = scanText(full, (node.text ?? "").replace(/\r\n/g, "\n"), req.query, flags, maxHits, all.length);
        if (r.error) {
          cancelledFlag.delete(req.searchId);
          return { searchId: req.searchId, hits: [], filesScanned: 0, truncated: false, cancelled: false, error: r.error };
        }
        all.push(...r.hits);
        batch.push(...r.hits);
        if (batch.length >= 100) {
          emit({ kind: "search:batch", searchId: req.searchId, hits: batch });
          batch = [];
        }
        if (r.truncated) {
          truncated = true;
          break;
        }
      }
      if (batch.length) emit({ kind: "search:batch", searchId: req.searchId, hits: batch });
      cancelledFlag.delete(req.searchId);
      emit({
        kind: "search:progress",
        searchId: req.searchId,
        filesScanned,
        hits: all.length,
        done: true,
        cancelled,
      });
      return { searchId: req.searchId, hits: all, filesScanned, truncated, cancelled };
    },
    async cancelSearch(searchId: string) {
      cancelledFlag.add(searchId);
    },
    async watchRoot(path) {
      watching = norm(path);
    },
    async unwatchRoot() {
      watching = null;
    },
    async revealInFolder(path) {
      (globalThis as Record<string, unknown>).__mditor_lastReveal = norm(path);
    },
    async copyText(text) {
      (globalThis as Record<string, unknown>).__mditor_lastCopy = text;
    },
    async addRoot() {
      /* everything under /Root is authorized */
    },
    async takePendingOpens() {
      const out = pendingOpens;
      pendingOpens = [];
      return out;
    },
    onEvent(cb) {
      eventCbs.add(cb);
      return () => eventCbs.delete(cb);
    },
    async openExternal(url) {
      if (!/^https?:\/\//i.test(url)) throw new BridgeError("InvalidPath", "http(s) only");
      // E2E/test: record instead of navigating
      (globalThis as Record<string, unknown>).__mditor_lastExternal = url;
    },
    async confirm(title, message) {
      if (typeof window !== "undefined") return window.confirm(`${title}\n${message}`);
      return true;
    },
    async alert(title, message) {
      if (typeof window !== "undefined") window.alert(`${title}\n${message}`);
    },
    async closeWindow() {
      // dev/browser/E2E: record the intent as a counter; a page has no authority
      // to close the browser tab, and the tests assert on this instead.
      const g = globalThis as Record<string, unknown>;
      g.__mditor_windowCloses = Number(g.__mditor_windowCloses ?? 0) + 1;
    },
    async cancelWindowClose() {
      // no native veto exists in the browser, so the release is only counted —
      // the FR-file-08 handshake tests assert the *page* half of the protocol.
      const g = globalThis as Record<string, unknown>;
      g.__mditor_closeCancels = Number(g.__mditor_closeCancels ?? 0) + 1;
    },
    async touchWindowClose() {
      const g = globalThis as Record<string, unknown>;
      g.__mditor_closeTouches = Number(g.__mditor_closeTouches ?? 0) + 1;
    },
    async setTitle(title) {
      // FR-file-08: the `*` dirty marker. In the browser/E2E/Harmony shell the
      // document title *is* the window title, so this is the faithful mapping.
      if (typeof document !== "undefined") document.title = title;
      (globalThis as Record<string, unknown>).__mditor_lastTitle = title;
    },
    async readAppData(name) {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem("mditor:" + name) : null;
      return raw;
    },
    async writeAppData(name, text) {
      if (typeof localStorage !== "undefined") localStorage.setItem("mditor:" + name, text);
    },
    assetUrl(path) {
      // seed asset protocol: data urls built from mem text? only used for images in dev
      return "about:blank#asset-" + encodeURIComponent(path);
    },
  };

  function entry(p: string): FsEntry {
    const n = files.get(p)!;
    const name = p.slice(p.lastIndexOf("/") + 1);
    return { name, path: p, dir: !!n.dir, size: nodeSize(n), mtimeMs: n.mtimeMs };
  }
}
