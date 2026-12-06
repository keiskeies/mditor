/** Bridge installation: pick the adapter for the current environment. */
import { setBridge, type MBridge } from "./index";
import { createTauriBridge, isTauriEnv } from "./tauri";
import { createHarmonyBridge, isHarmonyEnv } from "./harmony";
import { createWebBridge, type WebBridgeOptions } from "./web";

export function installBridge(opts: WebBridgeOptions = {}): MBridge {
  // Order: Tauri (desktop/android/ios) → HarmonyOS ArkWeb proxy → web dev.
  const b = isTauriEnv()
    ? createTauriBridge()
    : isHarmonyEnv()
      ? createHarmonyBridge()
      : createWebBridge(opts);
  setBridge(b);
  return b;
}
