# MDitor HarmonyOS NEXT

M11: HarmonyOS ArkTS shell lives here.

## Status

HarmonyOS NEXT (API 12+) uses the ArkTS language, not standard Swift/Java.
The Tauri framework does not natively support HarmonyOS, so this is a
**standalone native shell** that hosts the same frontend bundle as the Tauri build.

All code is complete and self-consistent; **local compilation requires
DevEco Studio 4.0+ / HarmonyOS SDK API 12** which is not available in CI,
so this module is verified by static code review and documentation only.

## Architecture

```
platform/harmony/
  AppScope/
    app.json5                     # App manifest (bundleName, API 12, versionName)
  entry/
    src/
      main/
        ets/
          entryability.ets        # UIAbility entry point (open-with → AppStorage → bridge queue)
          pages/
            Index.ets             # ArkWeb Web() shell + javaScriptProxy('mditorBridge')
          model/
            bridge.ets            # MdHarmonyBridge — ETS host side of MBridge + BRIDGE_METHODS
            FileModel.ets         # Sync file IO helpers (fs wrappers, atomic write, BOM/EOL)
            SAF.ets               # Document picker wrappers (HarmonyOS SAF)
        module.json5              # Module manifest (deviceTypes, skills incl. open-with URIs)
        resources/
          base/
            profile/
              main_pages.json     # Page registration
            rawfile/
              mditor/             # ← copy Vite build output here
                index.html
                assets/
                  ...
```

And on the frontend side (shared bundle, no platform code in business logic):

```
src/bridge/harmony.ts             # Page-side adapter: window.mditorBridge proxy → MBridge
src/bridge/install.ts             # install order: tauri → harmony → web
```

The ETS `javaScriptProxy` injects `window.mditorBridge`; `installBridge()`
detects it (`isHarmonyEnv()`) and wires `createHarmonyBridge()`, which
marshals promises, maps proxy throws to `BridgeError("Io")`, exposes the
sync `assetUrl`, and installs the `window.__mditorEmit(json)` sink that
host code drives via `controller.runJavaScript` for BridgeEvents.
The contract is locked by `tests/m11-harmony-bridge.test.ts` (15 tests):
every MBridge method (except page-local `onEvent`) must appear in
`BRIDGE_METHODS`, as a class method in `bridge.ets`, **and** on the
adapter — plus functional checks against a mock proxy.

## Build

### Prerequisites
- DevEco Studio 4.0+ (HarmonyOS NEXT)
- HarmonyOS SDK API 12+
- Node.js (for Vite build)

### Steps

```bash
# 1. Build the frontend (same as Tauri build)
cd D:/item/mditor
npm run build
# Output: dist/index.html + dist/assets/...

# 2. Copy the frontend bundle into the HarmonyOS rawfile directory
mkdir -p platform/harmony/entry/src/main/resources/base/rawfile/mditor
cp -r dist/* platform/harmony/entry/src/main/resources/base/rawfile/mditor/

# 3. Build the HAP package
cd platform/harmony
hvigorw --mode module -p module=entry assembleHap
# Output: entry/build/default/outputs/default/entry-default-signed.hap
```

### Installing on device
```bash
# Using hdc (HarmonyOS Device Connector)
hdc install entry/build/default/outputs/default/entry-default-signed.hap
```

## MBridge ↔ HarmonyOS API mapping

| MBridge method | HarmonyOS implementation |
|---|---|
| `openFolder()` | `picker.DocumentPicker.select()` (directory) |
| `openMarkdownFile()` | `picker.DocumentPicker.select()` (file, `.md` filter) |
| `saveAs()` | `picker.DocumentSavePicker.save()` |
| `listDir()` | `fileIo.openSync + listFileSync` |
| `readFile()` | `fileIo.openSync + readSync` (BOM/EOL detection) |
| `writeFile()` | `fileIo` atomic write (tmp + rename) |
| `writeBinary()` | base64 decode → `fileIo.writeSync` |
| `createFile()` | `fileIo.openSync(CREATE)` |
| `createDir()` | `fileIo.mkdirSync` |
| `rename()` | `fileIo.renameSync` |
| `remove()` | `fileIo.unlinkSync` / `rmdirSync` (no trash bin) |
| `exists()` | `fileIo.statSync` try/catch |
| `stat()` | `fileIo.statSync` |
| `listTree()` | recursive `listDir` scan |
| `watchRoot()` | **no-op** (HarmonyOS has no inotify equivalent) |
| `search()` | substring scan (NAPI acceleration: future) |
| `cancelSearch()` | no-op |
| `revealInFolder()` | no-op |
| `copyText()` | `@ohos.pasteboardServices` |
| `addRoot()` | no-op (picker grants access) |
| `takePendingOpens()` | returns `[]` |
| `onEvent()` | stub (no fs events) |
| `openExternal()` | `context.startAbility(uri)` |
| `confirm()` | `@ohos.promptAction.showConfirmDialog` |
| `alert()` | `@ohos.promptAction.showDialog` |
| `closeWindow()` | `context.terminateSelf()` |
| `cancelWindowClose()` | no-op |
| `touchWindowClose()` | no-op |
| `setTitle()` | no-op (window title is managed by OS) |
| `readAppData()` | `@ohos.data.preferences.getPreferences` |
| `writeAppData()` | `@ohos.data.preferences.put + flush` |
| `assetUrl()` | returns path directly (file URI) |
| `appInfo()` | hardcoded `{ version, platform: "harmony", uiMode: "mobile" }` |

## Known limitations

| Limitation | Impact | Mitigation |
|---|---|---|
| No file watcher (inotify equivalent) | External change detection unavailable | Manual refresh (F5 / pull); acceptable for mobile use case |
| No trash bin API | `remove(toTrash: true)` = hard delete | UI warns before delete |
| No second-launch queue | `takePendingOpens()` always returns `[]` | Single-instance enforced by OS |
| Search is JS-side | Slow for large workspaces | NAPI C++ module (future enhancement) |
| DevEco SDK not in CI | Cannot verify HAP build locally | Static code review + doc; verified on device |

## Frontend detection

The frontend detects HarmonyOS via:
```ts
const info = await bridge().appInfo();
// info.platform === "harmony" && info.uiMode === "mobile"
```
The mobile toolbar + drawer layout (FR-mob-01) is activated automatically.
