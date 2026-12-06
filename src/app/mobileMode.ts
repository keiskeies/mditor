/**
 * M10 FR-mob-01: mobile UI mode detection.
 *
 * The `bridge().appInfo()` call is the single source of truth: on Android/iOS
 * the Rust `app_info` command returns `ui_mode: "mobile"`, on desktop it returns
 * `"desktop"`. The web bridge always returns `"desktop"`.
 *
 * This hook is safe to call during SSR or in tests where `bridge()` may not yet
 * be installed — it defaults to `"desktop"` until the first `appInfo()` resolves.
 */
import { useEffect, useState } from "react";
import { bridge } from "../bridge";

export type UiMode = "desktop" | "mobile";

let _cached: UiMode | null = null;

export function getCachedUiMode(): UiMode {
  return _cached ?? "desktop";
}

export async function resolveUiMode(): Promise<UiMode> {
  if (_cached) return _cached;
  try {
    const info = await bridge().appInfo();
    _cached = info.uiMode;
  } catch {
    _cached = "desktop";
  }
  return _cached;
}

export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState<boolean>(_cached === "mobile");
  useEffect(() => {
    let cancelled = false;
    void resolveUiMode().then((m) => {
      if (!cancelled) setMobile(m === "mobile");
    });
    return () => { cancelled = true; };
  }, []);
  return mobile;
}

/**
 * CSS custom property that lets app.css toggle mobile layout without a JS
 * re-render: `data-ui-mode="mobile"` on the root `<div class="app">`.
 */
export function useUiModeAttr(): string {
  const isMobile = useIsMobile();
  return isMobile ? "mobile" : "desktop";
}
