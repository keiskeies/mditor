/**
 * MDitor HarmonyOS MBridge implementation (ETS side).
 *
 * `MdHarmonyBridge` is injected into the ArkWeb page as the global
 * `mditorBridge` object via `Web().javaScriptProxy()`. The frontend's
 * `src/bridge/harmony.ts` adapter wraps it into the MBridge contract
 * (§3.4) — method names and argument shapes here must match that file
 * exactly; the BRIDGE_METHODS export is the single source of truth for
 * the proxy methodList.
 *
 * API mapping (README has the full table):
 *   - file IO      → @ohos.file.fs (via FileModel.ets helpers)
 *   - pickers      → @ohos.file.picker (via SAF.ets helpers)
 *   - persistence  → @ohos.data.preferences
 *   - clipboard    → @ohos.pasteboard
 *   - events ETS→JS → controller.runJavaScript('window.__mditorEmit(...)')
 *
 * ETS→JS event contract:
 *   The page installs `window.__mditorEmit(json)` (harmony.ts). Host code
 *   pushes events with:
 *     controller.runJavaScript(
 *       `window.__mditorEmit && window.__mditorEmit(${JSON.stringify(JSON.stringify(evt))})`)
 */
import { pasteboard } from '@kit.BasicServicesKit';
import { common, Want } from '@kit.AbilityKit';
import { promptAction } from '@kit.ArkUI';
import { preferences } from '@kit.ArkData';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  listDirSync, readFileSync, writeFileSync, writeBinarySync, readBinarySync,
  createFileSync, createDirSync, renameSync, removeSync, statSync, existsSync,
  type FsEntry,
} from './FileModel';
import { pickFolder, pickImageFile, pickMarkdownFile, pickSaveLocation } from './SAF';

const DOMAIN = 0x8000;
const TAG = 'MDitorBridge';

/** Every method the page may call on `mditorBridge` (proxy methodList). */
export const BRIDGE_METHODS: string[] = [
  'appInfo', 'openFolder', 'openMarkdownFile', 'openImageFile', 'saveAs',
  'listDir', 'readFile', 'writeFile', 'writeBinary', 'readBinary',
  'createFile', 'createDir', 'rename', 'remove', 'exists', 'stat',
  'listTree', 'watchRoot', 'unwatchRoot',
  'search', 'cancelSearch',
  'revealInFolder', 'copyText', 'addRoot', 'takePendingOpens',
  'openExternal', 'confirm', 'alert',
  'closeWindow', 'cancelWindowClose', 'touchWindowClose', 'setTitle',
  'readAppData', 'writeAppData', 'assetUrl',
];

/** Sync-callable methods: in methodList but NOT asyncMethodList. */
export const BRIDGE_SYNC_METHODS: string[] = ['assetUrl'];

/** MBridge methods the frontend adapter implements client-side instead. */
export const BRIDGE_PAGE_LOCAL_METHODS: string[] = ['onEvent'];

export class MdHarmonyBridge {

  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  // ------------------------------------------------------------------
  // Platform meta
  // ------------------------------------------------------------------

  /** appInfo() — uiMode is hardcoded "mobile" per design §5.5. */
  appInfo(): Promise<{ version: string; platform: string; uiMode: string }> {
    return Promise.resolve({
      version: '0.1.0',
      platform: 'harmony',
      uiMode: 'mobile',
    });
  }

  // ------------------------------------------------------------------
  // Pickers (FR-mob-01/02) — SAF.ets helpers
  // ------------------------------------------------------------------

  openFolder(): Promise<string | null> {
    return pickFolder(this.context);
  }

  openMarkdownFile(): Promise<string | null> {
    return pickMarkdownFile(this.context);
  }

  /** openImageFile() — 《03》 R-07: 插入图片 picker (image-filtered SAF picker). */
  openImageFile(): Promise<string | null> {
    return pickImageFile(this.context);
  }

  saveAs(): Promise<string | null> {
    return pickSaveLocation(this.context);
  }

  // ------------------------------------------------------------------
  // File IO — FileModel.ets helpers (paths are picker-granted file:// URIs)
  // ------------------------------------------------------------------

  listDir(path: string): Promise<FsEntry[]> {
    return Promise.resolve(listDirSync(path));
  }

  readFile(path: string): Promise<{
    text: string; mtimeMs: number; size: number; eol: string; hadBom: boolean;
  }> {
    return Promise.resolve(readFileSync(path));
  }

  writeFile(path: string, text: string, eol?: string, bom?: boolean): Promise<{ mtimeMs: number }> {
    const normalizedEol = eol === 'crlf' ? 'crlf' : 'lf';
    return Promise.resolve(writeFileSync(path, text, normalizedEol, bom === true));
  }

  writeBinary(path: string, base64: string): Promise<{ mtimeMs: number }> {
    return Promise.resolve(writeBinarySync(path, base64));
  }

  /** readBinary(path, maxBytes?) — F-18: HTML export inlines local images. */
  readBinary(path: string, maxBytes?: number): Promise<{ base64: string; size: number; mtimeMs: number }> {
    return Promise.resolve(readBinarySync(path, maxBytes));
  }

  createFile(path: string): Promise<FsEntry> {
    return Promise.resolve(createFileSync(path));
  }

  createDir(path: string): Promise<FsEntry> {
    return Promise.resolve(createDirSync(path));
  }

  rename(path: string, newPath: string): Promise<FsEntry> {
    return Promise.resolve(renameSync(path, newPath));
  }

  remove(path: string, toTrash?: boolean): Promise<void> {
    removeSync(path, toTrash === true);
    return Promise.resolve();
  }

  exists(path: string): Promise<{ exists: boolean; isDir: boolean }> {
    return Promise.resolve(existsSync(path));
  }

  stat(path: string): Promise<FsEntry> {
    return Promise.resolve(statSync(path));
  }

  // ------------------------------------------------------------------
  // Recursive tree (FR-file-14 quick-open)
  // ------------------------------------------------------------------

  listTree(path: string, extensions: string[]): Promise<{ paths: string[]; truncated: boolean }> {
    const paths: string[] = [];
    const truncated = this.walkTree(path, path, extensions, 10000, paths);
    return Promise.resolve({ paths, truncated });
  }

  private walkTree(
    root: string, dir: string, exts: string[], limit: number, out: string[]
  ): boolean {
    try {
      const entries = listDirSync(dir);
      for (const entry of entries) {
        if (out.length >= limit) return true;
        const ext = '.' + (entry.name.split('.').pop() ?? '').toLowerCase();
        if (entry.dir) {
          if (this.walkTree(root, entry.path, exts, limit, out)) return true;
        } else if (exts.length === 0 || exts.includes(ext)) {
          const rel = entry.path.startsWith(root)
            ? entry.path.slice(root.length)
            : entry.path;
          out.push(rel.startsWith('/') ? rel : '/' + rel);
        }
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'listTree walk failed: %{public}s', JSON.stringify(e));
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Watch (FR-file-11) — HarmonyOS has no fs watcher; explicit no-ops
  // ------------------------------------------------------------------

  watchRoot(path: string): Promise<void> {
    hilog.info(DOMAIN, TAG, 'watchRoot: no-op (no fs watcher on HarmonyOS)');
    return Promise.resolve();
  }

  unwatchRoot(): Promise<void> {
    return Promise.resolve();
  }

  // ------------------------------------------------------------------
  // Search (FR-search-04) — JS-side scan; NAPI acceleration is future work
  // ------------------------------------------------------------------

  search(req: {
    root: string; query: string; caseSensitive: boolean; wholeWord: boolean;
    regex: boolean; globInclude: string; globExclude: string;
    maxHits: number; searchId: string;
  }): Promise<{
    searchId: string; hits: object[]; filesScanned: number;
    truncated: boolean; cancelled: boolean; error?: string;
  }> {
    const hits: object[] = [];
    let filesScanned = 0;
    const exts = req.globInclude
      ? req.globInclude.split(',').map((s) => s.trim()).filter((s) => s.startsWith('.'))
      : ['.md', '.txt', '.markdown'];
    const tree = this.listTreeSyncPaths(req.root, exts);

    for (const rel of tree) {
      if (hits.length >= req.maxHits) break;
      const abs = this.joinPath(req.root, rel);
      let read;
      try {
        read = readFileSync(abs);
      } catch (_) {
        continue; // skip unreadable files
      }
      filesScanned++;
      const lines = read.text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (hits.length >= req.maxHits) break;
        const hay = req.caseSensitive ? lines[i] : lines[i].toLowerCase();
        const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
        const idx = hay.indexOf(needle);
        if (idx >= 0) {
          hits.push({
            file: abs,
            line: i + 1,
            col: idx,
            preview: lines[i].slice(0, 240),
            matchStart: idx,
            matchLen: needle.length,
          });
        }
      }
    }

    return Promise.resolve({
      searchId: req.searchId,
      hits,
      filesScanned,
      truncated: hits.length >= req.maxHits,
      cancelled: false,
    });
  }

  private listTreeSyncPaths(root: string, exts: string[]): string[] {
    const result = this.listTreeCached(root, exts);
    return result.paths;
  }

  private listTreeCached(path: string, extensions: string[]): { paths: string[]; truncated: boolean } {
    const paths: string[] = [];
    const truncated = this.walkTree(path, path, extensions, 10000, paths);
    return { paths, truncated };
  }

  private joinPath(root: string, rel: string): string {
    const base = root.endsWith('/') ? root.slice(0, -1) : root;
    return rel.startsWith('/') ? base + rel : base + '/' + rel;
  }

  cancelSearch(searchId: string): Promise<void> {
    // Synchronous scan implementation: nothing to cancel.
    return Promise.resolve();
  }

  // ------------------------------------------------------------------
  // Misc
  // ------------------------------------------------------------------

  revealInFolder(path: string): Promise<void> {
    // No file-manager reveal API on HarmonyOS; explicit no-op.
    return Promise.resolve();
  }

  copyText(text: string): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      pasteboard.getSystemPasteboard().setData(data);
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'copyText failed: %{public}s', JSON.stringify(e));
      throw new Error(`copyText: ${JSON.stringify(e)}`);
    }
    return Promise.resolve();
  }

  addRoot(path: string): Promise<void> {
    // Picker grants access per selection; nothing extra to authorize.
    hilog.info(DOMAIN, TAG, 'addRoot: %{public}s', path);
    return Promise.resolve();
  }

  takePendingOpens(): Promise<string[]> {
    // Single-instance launch intake: EntryAbility stores want.uri in
    // pendingFileUri; the page drains it via this method on startup.
    const pending = this.pendingOpens.splice(0);
    return Promise.resolve(pending);
  }

  /** EntryAbility calls this when launched with an open-with URI. */
  pushPendingOpen(uri: string): void {
    this.pendingOpens.push(uri);
  }

  private pendingOpens: string[] = [];

  openExternal(url: string): Promise<void> {
    const want: Want = {
      uri: url,
      action: 'ohos.want.action.viewData',
    };
    return this.context.startAbility(want).then(() => undefined);
  }

  confirm(title: string, message: string): Promise<boolean> {
    return promptAction.showDialog({
      title,
      message,
      buttons: [
        { text: 'Cancel', color: '#888888' },
        { text: 'OK', color: '#007DFF' },
      ],
    }).then((r) => r.index === 1)
      .catch(() => false);
  }

  alert(title: string, message: string): Promise<void> {
    return promptAction.showDialog({
      title,
      message,
      buttons: [{ text: 'OK', color: '#007DFF' }],
    }).then(() => undefined);
  }

  closeWindow(): Promise<void> {
    this.context.terminateSelf();
    return Promise.resolve();
  }

  cancelWindowClose(): Promise<void> {
    return Promise.resolve(); // no native close veto on HarmonyOS
  }

  touchWindowClose(): Promise<void> {
    return Promise.resolve();
  }

  setTitle(title: string): Promise<void> {
    // Window titles are managed by the OS task manager; no-op.
    return Promise.resolve();
  }

  async readAppData(name: string): Promise<string | null> {
    try {
      const prefs = await preferences.getPreferences(this.context, 'mditor');
      const value = await prefs.get(name, '');
      const s = String(value);
      return s === '' ? null : s;
    } catch (_) {
      return null;
    }
  }

  async writeAppData(name: string, text: string): Promise<void> {
    try {
      const prefs = await preferences.getPreferences(this.context, 'mditor');
      await prefs.put(name, text);
      await prefs.flush();
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'writeAppData failed: %{public}s', JSON.stringify(e));
      throw new Error(`writeAppData: ${JSON.stringify(e)}`);
    }
  }

  /** Synchronous (BRIDGE_SYNC_METHODS): file URIs load directly in ArkWeb. */
  assetUrl(path: string): string {
    return path;
  }
}

/** Factory used by Index.ets. */
export function createBridge(context: common.UIAbilityContext): MdHarmonyBridge {
  return new MdHarmonyBridge(context);
}
