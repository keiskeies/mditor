/**
 * MDitor HarmonyOS EntryAbility.
 *
 * UIAbility entry point. Hosts a single ArkWeb page (pages/Index) that
 * loads the same frontend bundle as the Tauri build; the page injects
 * `mditorBridge` (model/bridge.ets) implementing the MBridge seam.
 *
 * Open-with intake: when another app shares a .md file (want.uri), the
 * URI is stashed in AppStorage under 'mditor.pendingOpen'; Index.ets
 * drains it into the bridge's pending-opens queue so the page picks it
 * up via `takePendingOpens()` (same contract as the desktop
 * single-instance queue, FR-tab-04).
 */
import { UIAbility, AbilityConstant, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';

const DOMAIN = 0x8000;
const TAG = 'MDitorHAR';
export const PENDING_OPEN_KEY = '***';

export default class EntryAbility extends UIAbility {

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onCreate');
    if (want.uri) {
      hilog.info(DOMAIN, TAG, 'Launched with URI: %{public}s', want.uri);
      AppStorage.setOrCreate(PENDING_OPEN_KEY, want.uri);
    }
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    // Single-instance relaunch: a second share while running.
    if (want.uri) {
      AppStorage.setOrCreate(PENDING_OPEN_KEY, want.uri);
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
        return;
      }
      hilog.info(DOMAIN, TAG, 'loadContent succeeded');
    });
  }

  onForeground(): void {}
  onBackground(): void {}
  onDestroy(): void {}
}
