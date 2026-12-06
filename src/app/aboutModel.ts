/**
 * F-16 关于页 (《01》 §6.3 「品牌层：字标、强调色、空状态插画、关于页」; 《02》 画板 4
 * 「左侧导航 … 键位 / 关于」; 《00》 §5.3 lists AboutDialog among the page-owned parts).
 *
 * The page prints one thing the page cannot invent: what it is running on. The bridge is
 * the only platform seam (§7.1.1 「UI 层不读 navigator.platform」), so `MBridge.appInfo()`
 * supplies the id and this module only says how an id is *spelled* — the way appendix A
 * spells macOS, not `macos`. An id the table has never seen is printed as-is rather than
 * dropped: a sixth platform must not silently erase its own row.
 */

/** `AppInfo.platform` ids, spelled the way the platform spells itself. */
const PLATFORM_NAMES: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
  harmony: "HarmonyOS Next",
  web: "Web",
};

export function platformName(platform: string): string {
  return PLATFORM_NAMES[platform] ?? platform;
}

/**
 * `AppInfo.uiMode` is the shell the host asked for, not the window width (F-02/F-03 split
 * those apart), so 「桌面 / 移动」 is the honest reading and both strings are dictionary
 * entries — the about page is one of the few surfaces a first-time reader judges.
 */
export function uiModeName(mode: string): string {
  return "about.uiMode." + (mode === "mobile" ? "mobile" : "desktop");
}
