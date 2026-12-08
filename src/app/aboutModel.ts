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

/**
 * 《03》 R-16: whether a version string may be printed as a version *badge*.
 *
 * The web host reports `version: "web"` (there is no app build to number), and the
 * welcome page spells its badge as `v{version}` — which rendered 「vweb」, a string
 * that looks like a release number and is not one. A badge asserts "this is release
 * X", so it renders only for a string that could be one: a major and a minor digit
 * group. A future `1.0.42-rc1` still qualifies; a renamed or unknown host does not,
 * and simply shows no badge rather than a false one.
 *
 * The 关于 page is deliberately unaffected: it prints the version as a labelled data
 * row (「版本 · web」), which states the host instead of impersonating a release.
 */
export function isVersionBadge(version: string | null | undefined): boolean {
  return !!version && /^\d+\.\d+/.test(version);
}
