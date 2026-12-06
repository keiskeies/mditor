/**
 * MDitor HarmonyOS main page — ArkWeb WebView shell.
 *
 * Loads the same Vite-built frontend bundle that the Tauri build uses,
 * and injects a `mditorBridge` JavaScriptProxy that implements the
 * MBridge methods (§3.4) using @ohos.file.fs and @ohos.file.picker.
 * The frontend adapter (src/bridge/harmony.ts) wraps the proxy into
 * the MBridge contract and detects it via `window.mditorBridge`.
 *
 * NOTE: the ArkWeb component is `Web` (not `WebView`); `javaScriptProxy`
 * must be registered before the page loads (the object form carries the
 * controller). `methodList` must enumerate every proxy method the page
 * may call — ArkWeb only exposes listed methods.
 */
import { WebviewController } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { MdHarmonyBridge, BRIDGE_METHODS } from '../model/bridge';
import { PENDING_OPEN_KEY } from '../entryability';

const DOMAIN = 0x8000;
const TAG = 'MDitorPage';

@Entry
@Component
struct Index {

  private controller: WebviewController = new WebviewController();
  private bridge: MdHarmonyBridge =
    new MdHarmonyBridge(getContext(this) as common.UIAbilityContext);

  aboutToAppear(): void {
    // Drain an open-with URI stashed by EntryAbility into the bridge's
    // pending queue; the page drains it via takePendingOpens() on boot.
    const uri = AppStorage.get<string>(PENDING_OPEN_KEY);
    if (uri) {
      this.bridge.pushPendingOpen(uri);
      AppStorage.setOrCreate(PENDING_OPEN_KEY, '');
    }
  }

  build() {
    Column() {
      Web({ src: $rawfile('mditor/index.html'), controller: this.controller })
        .javaScriptAccess(true)
        .javaScriptProxy({
          object: this.bridge,
          name: 'mditorBridge',
          methodList: BRIDGE_METHODS,
          controller: this.controller,
        })
        .domStorageAccess(true)
        .fileAccess(true)
        .zoomAccess(false)
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
  }
}
