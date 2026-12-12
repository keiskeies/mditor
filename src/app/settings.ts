import { debounce } from "../util/async.js";
import type { CountUnit } from "./docLength.js";
import { applyTheme, type ThemePref } from "./themeMode.js";
import { factoryLang, PRODUCT_LANG } from "./uiLang.js";
import type { Lang } from "../i18n/index.js";

export type ViewMode = "source" | "split" | "live";
/**
 * F-16: the *preference*. `system` is not a palette — it is a request to follow the OS, and
 * only `resolveTheme()` turns it into the dark/light that `data-theme` needs.
 */
export type ThemeId = ThemePref;
export type AutoSave = "off" | "5s" | "focusout";
/** Re-exported for existing import sites; the union itself lives next to the dictionaries. */
export type { Lang } from "../i18n/index.js";

export interface Settings {
  v: 1;
  theme: ThemeId;
  fontFamily: string;
  fontSize: number; // 10..24
  lineHeight: number; // 1.1..2.2
  wordWrap: boolean;
  showLineNumbers: boolean;
  showMinimap: boolean;
  showSidebar: boolean;
  showStatusbar: boolean;
  defaultViewMode: ViewMode;
  splitRatio: number; // editor fraction 0.2..0.8
  previewFollow: boolean;
  previewNarrow: boolean; // center the column at 40em (F-06 / 《01》§5.3.2)
  previewFontScale: number; // 0.7..1.6, independent of editor font (FR-mode-07)
  liveHideMarkers: "dim" | "hide";
  /**
   * F-17 (《01》 §3.3 / §6.3): 专注模式 hides the shell chrome and dims everything
   * but the paragraph under the caret; 打字机模式 keeps that paragraph vertically
   * centred. Both are opt-in — 「不进入默认路径」/「默认关闭」 — and both are *views*
   * of the document, never a different document, which is why they sit next to
   * `wordWrap` rather than next to `showSidebar`: they never rewrite the user's
   * persisted chrome preferences (see `writingMode.ts`).
   */
  focusMode: boolean;
  typewriterMode: boolean;
  renderMath: boolean;
  enableRawHtml: boolean;
  imagePasteDir: string;
  /**
   * 「纯文本编辑」(2026-12-09): which extensions count as **Markdown** — the
   * verdict that unlocks split/live, the preview and the md-only format
   * commands for a document. It no longer filters the file tree or quick-open
   * (every file is shown there now); a file outside this list still opens and
   * edits as plain text.
   */
  fileExtensions: string[];
  /** FR-file-03: max simultaneously open tabs (1..300, default 25) */
  maxTabs: number;
  autoSave: AutoSave;
  restoreSession: boolean;
  language: Lang;
  /**
   * F-12: which measure the statusbar shows. `auto` picks 字数 for CJK-dominant
   * documents and 词数 otherwise; the other two pin it.
   */
  countUnit: CountUnit;
  /**
   * §5.8「文件大小（可选）」: the statusbar's payload-size cell. It shows the live UTF-8
   * byte size of the current buffer, so it is a *view* of the document (the same family as
   * `countUnit`), not chrome. §5.8 says 可选, so it is off by default — the statusbar's
   * 一级/二级 cells already own the width, and a fifth right-side readout only earns its
   * place for the user who turns it on.
   */
  showFileSize: boolean;
  keymapStyle: "sublime" | "default";
  /** M6 FR-search-05: in-doc find state remembered across opens */
  findMemory: FindMemory;
  /** M6 FR-search-04: global search filters remembered */
  searchMemory: SearchMemory;
}

export interface FindMemory {
  pattern: string;
  replace: string;
  flags: { caseSensitive: boolean; wholeWord: boolean; regex: boolean };
}

export interface SearchMemory {
  query: string;
  include: string;
  exclude: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

const DEFAULT_FLAGS = { caseSensitive: false, wholeWord: false, regex: false };

/** FR-file-03 hard ceiling for the `maxTabs` setting (the *default* is 25). */
export const MAX_TABS_LIMIT = 300;
export const DEFAULT_MAX_TABS = 25;

/** §4.2 zoom readout is expressed relative to this (Ctrl+Alt+0 restores it). */
export const DEFAULT_FONT_SIZE = 14;

/**
 * FR-set-01 (B56): the accepted ranges are declared once, here, so the settings
 * panel's controls and `sanitizeSettings` cannot drift apart — a slider that
 * allowed 26px while the loader rejected it would silently undo itself on the
 * next start ("修改即生效" must also mean "生效即保留").
 */
export const RANGES = {
  fontSize: { min: 10, max: 24, step: 1 },
  lineHeight: { min: 1.1, max: 2.2, step: 0.1 },
  splitRatio: { min: 0.2, max: 0.8, step: 0.05 },
  previewFontScale: { min: 0.7, max: 1.6, step: 0.1 },
  maxTabs: { min: 1, max: MAX_TABS_LIMIT, step: 1 },
} as const;

export function clampNum(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** FR-file-02 / FR-set-01: bare extension tokens, no dots, lowercase. */
const EXT_RE = /^[a-z0-9]{1,10}$/i;

/**
 * Parse the extension box. Returns the accepted tokens *and* the rejected ones
 * so the panel can show which input the sanitizer will drop instead of silently
 * discarding it.
 */
export function parseExtensions(input: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const piece of input.split(/[,\s]+/)) {
    if (!piece) continue;
    const bare = piece.replace(/^\.+/, "");
    if (EXT_RE.test(bare)) {
      const lower = bare.toLowerCase();
      if (!ok.includes(lower)) ok.push(lower);
    } else bad.push(piece);
  }
  return { ok, bad };
}

export const DEFAULT_SETTINGS: Settings = {
  v: 1,
  theme: "dark",
  fontFamily: "auto", // auto -> token font chain
  fontSize: DEFAULT_FONT_SIZE,
  lineHeight: 1.5,
  wordWrap: true,
  showLineNumbers: true,
  showMinimap: true,
  showSidebar: true,
  showStatusbar: true,
  defaultViewMode: "source",
  splitRatio: 0.5,
  previewFollow: true,
  // 《01》§5.2.2 「预览正文：默认最大宽度 40em 居中」 / P1 「预览正文默认 40em」 — the
  // WCAG 1.4.8 measure is the out-of-the-box reading, not an opt-in the user must find.
  previewNarrow: true,
  previewFontScale: 1,
  liveHideMarkers: "dim",
  focusMode: false,
  typewriterMode: false,
  renderMath: true,
  enableRawHtml: false,
  imagePasteDir: "images",
  fileExtensions: ["md", "markdown", "mdown", "mdx", "txt"],
  maxTabs: DEFAULT_MAX_TABS,
  autoSave: "off",
  restoreSession: true,
  // F-19: the *static* factory value is the product language, the one that has no gap. The live
  // "no persisted value" paths (`load()` with no/corrupt file, `reset()`, and `sanitizeSettings`
  // on an object without a language key) resolve `factoryLang()` at call time instead, so a
  // first launch follows the OS while this object stays a stable, testable default.
  language: PRODUCT_LANG,
  countUnit: "auto",
  // §5.8「文件大小（可选）」: the payload-size cell is opt-in, so a fresh 恢复默认 / first
  // launch hides it and the statusbar keeps its 一级/二级 cells at full width.
  showFileSize: false,
  keymapStyle: "sublime",
  findMemory: { pattern: "", replace: "", flags: { ...DEFAULT_FLAGS } },
  searchMemory: { query: "", include: "", exclude: "", caseSensitive: false, wholeWord: false, regex: false },
};

export function sanitizeSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const inRange = (n: unknown, min: number, max: number): boolean =>
    typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
  if (r.theme === "dark" || r.theme === "light" || r.theme === "system") out.theme = r.theme;
  if (typeof r.fontFamily === "string" && r.fontFamily.length <= 200) out.fontFamily = r.fontFamily;
  if (inRange(r.fontSize, 10, 24)) out.fontSize = r.fontSize as number;
  if (inRange(r.lineHeight, 1.1, 2.2)) out.lineHeight = r.lineHeight as number;
  for (const k of [
    "wordWrap",
    "showMinimap",
    "showLineNumbers",
    "showSidebar",
    "showStatusbar",
    "previewFollow",
    "previewNarrow",
    "restoreSession",
    "showFileSize",
    "focusMode",
    "typewriterMode",
    "renderMath",
    "enableRawHtml",
  ] as const) {
    if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  }
  if (r.defaultViewMode === "source" || r.defaultViewMode === "split" || r.defaultViewMode === "live")
    out.defaultViewMode = r.defaultViewMode;
  if (inRange(r.splitRatio, 0.2, 0.8)) out.splitRatio = r.splitRatio as number;
  if (inRange(r.previewFontScale, 0.7, 1.6)) out.previewFontScale = r.previewFontScale as number;
  if (r.liveHideMarkers === "dim" || r.liveHideMarkers === "hide") out.liveHideMarkers = r.liveHideMarkers;
  if (r.autoSave === "off" || r.autoSave === "5s" || r.autoSave === "focusout") out.autoSave = r.autoSave;
  // F-19: a persisted file that lacks a usable language key (an upgrade from before the key
  // existed) follows the OS instead of freezing to the product language; a present, valid key
  // is the user's real choice and wins.
  if (r.language === "zh" || r.language === "en") out.language = r.language;
  else out.language = factoryLang();
  if (r.countUnit === "auto" || r.countUnit === "chars" || r.countUnit === "words") out.countUnit = r.countUnit;
  if (r.keymapStyle === "sublime" || r.keymapStyle === "default") out.keymapStyle = r.keymapStyle;
  if (typeof r.imagePasteDir === "string" && /^[\w.\- /\\]{0,100}$/.test(r.imagePasteDir))
    out.imagePasteDir = r.imagePasteDir;
  if (Array.isArray(r.fileExtensions)) {
    const ext = r.fileExtensions
      .filter((x): x is string => typeof x === "string" && /^[a-z0-9]{1,10}$/i.test(x))
      .map((x) => x.toLowerCase());
    if (ext.length) out.fileExtensions = Array.from(new Set(ext));
  }
  // FR-file-03: a tab cap is only useful if it is *some* number, so out-of-range
  // values clamp instead of falling back to 25 — a hand-edited 500 means "I want
  // a lot of tabs", and 25 would silently contradict that.
  if (typeof r.maxTabs === "number" && Number.isFinite(r.maxTabs))
    out.maxTabs = Math.min(MAX_TABS_LIMIT, Math.max(1, Math.round(r.maxTabs)));
  // M6 memories: bounded, lenient (a malformed value simply keeps defaults)
  if (r.findMemory && typeof r.findMemory === "object") {
    const m = r.findMemory as Record<string, unknown>;
    const flags = (m.flags && typeof m.flags === "object" ? m.flags : {}) as Record<string, unknown>;
    out.findMemory = {
      pattern: typeof m.pattern === "string" ? m.pattern.slice(0, 1000) : "",
      replace: typeof m.replace === "string" ? m.replace.slice(0, 1000) : "",
      flags: {
        caseSensitive: flags.caseSensitive === true,
        wholeWord: flags.wholeWord === true,
        regex: flags.regex === true,
      },
    };
  }
  if (r.searchMemory && typeof r.searchMemory === "object") {
    const m = r.searchMemory as Record<string, unknown>;
    const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
    out.searchMemory = {
      query: str(m.query, 1000),
      include: str(m.include, 500),
      exclude: str(m.exclude, 500),
      caseSensitive: m.caseSensitive === true,
      wholeWord: m.wholeWord === true,
      regex: m.regex === true,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// store (zustand, persisted via bridge appData; design doc §7.3)
// ---------------------------------------------------------------------------
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { bridge } from "../bridge/index.js";
import { setLang } from "../i18n/index.js";

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  load(): Promise<void>;
  patch(p: Partial<Settings>): void;
  reset(): void;
}

const persist = debounce((s: Settings) => {
  void bridge().writeAppData("settings.json", JSON.stringify(s, null, 2)).catch(() => undefined);
}, 400);

/**
 * `load()` is async, so a patch can land while the file is being read (the user
 * hits a shortcut before the first read resolves, or the app boots and a session
 * restore writes settings immediately). Naively applying the loaded snapshot
 * would then clobber that patch, so every patch is remembered and re-applied on
 * top of the file's values; the file still owns everything else.
 */
let loadSeq = 0;
let patchedSinceLoad: Partial<Settings> = {};

export const useSettings = create<SettingsStore>()(
  subscribeWithSelector((set, get) => ({
    settings: DEFAULT_SETTINGS,
    loaded: false,
    async load() {
      // The "no usable persisted value" result (no file, corrupt, bridge failure) follows the
      // OS via `factoryLang()`, so a first launch on any machine lands in the host language.
      // A valid file still owns every key the user set — `sanitizeSettings` applies on top.
      let settings: Settings = { ...DEFAULT_SETTINGS, language: factoryLang() };
      const seq = ++loadSeq;
      try {
        const raw = await bridge().readAppData("settings.json");
        if (raw !== null) {
          try {
            settings = sanitizeSettings(JSON.parse(raw));
          } catch {
            // corrupt file: keep a .bak copy, fall back to defaults (FR-set-03)
            await bridge().writeAppData("settings.json.bak", raw).catch(() => undefined);
          }
        }
      } catch {
        /* bridge failure -> defaults */
      }
      if (seq === loadSeq) {
        settings = { ...settings, ...patchedSinceLoad };
        patchedSinceLoad = {};
        set({ settings });
        applyTheme(settings.theme);
        applyFontTokens(settings);
      }
      setLang(get().settings.language);
      set({ loaded: true });
    },
    patch(p) {
      patchedSinceLoad = { ...patchedSinceLoad, ...p };
      const settings = { ...get().settings, ...p };
      set({ settings });
      if (p.theme) applyTheme(p.theme);
      if (p.language) setLang(p.language);
      applyFontTokens(settings);
      persist(settings);
    },
    reset() {
      patchedSinceLoad = {};
      loadSeq++; // a pending read must not resurrect the settings we just cleared
      const settings: Settings = { ...DEFAULT_SETTINGS, language: factoryLang() };
      set({ settings });
      setLang(settings.language);
      applyTheme(settings.theme);
      applyFontTokens(settings);
      persist(settings);
    },
  })),
);

export function applyFontTokens(s: Settings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  root.setProperty("--ed-font-size", `${s.fontSize}px`);
  root.setProperty("--ed-line-height", String(s.lineHeight));
  root.setProperty("--ed-font-family", s.fontFamily === "auto" ? "" : s.fontFamily);
}
