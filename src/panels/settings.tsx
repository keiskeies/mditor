/**
 * FR-set-01 (M8, B56) + FR-set-02 keymap view (M8, B57) — 「设置界面：分组表单 +
 * 搜索过滤；修改即生效即持久化」 and 「所有键位可在 Settings→Keymap 查看」.
 *
 * Design constraints that shaped this file:
 *  - Every control writes through `useSettings.patch()`, which applies the live
 *    effect and schedules the 400 ms persist (FR-set-01 + FR-set-03). There is
 *    no 确定/取消: the panel is a live surface, and Escape/backdrop only close it.
 *  - The form is described by a schema, not hand-written markup, so the labels,
 *    keys, ranges and search terms come from one table — and the ranges are the
 *    same `RANGES` the loader sanitizes against (no control can produce a value
 *    the next start would drop).
 *  - Only keys that actually do something are offered (FR-nav-06, the same
 *    no-dead-affordance rule the menus follow): `imagePasteDir` and `autoSave`
 *    have no consumer yet — M9 work — so they are listed as read-only
 *    「将在 … 提供」 rows rather than as controls that lie. Their values
 *    stay editable by hand in `settings.json` (FR-set-03). `keymapStyle` is a
 *    live control as of B57: it selects the table the global keymap dispatches
 *    from (`bindingsForStyle`) *and* decides the 键位 tab's 全局 group.
 *  - The 键位 tab is the read-only rendering of appendix A (FR-set-02). It is a
 *    tab of this dialog rather than a second surface because appendix A addresses
 *    the user as one person finishing a sentence — 「所有键位可在 Settings→Keymap
 *    查看」 — and the search box, the Escape/backdrop rules and the foot buttons
 *    are the same. The strip is a real ARIA `tablist` (F-11): one tab stop, arrow
 *    keys move selection *and* focus, `aria-controls` names the single panel. It
 *    keeps its choice while the dialog stays open and resets on reopen, like the query.
 *  - A number field is committed on change/blur, and the DOM value is corrected
 *    when the parsed number is out of range or unparseable: the invariant is that
 *    no control may *display* a value the store does not hold.
 *
 * F-10 / F-11 (《01》 §5.4 「section/search/no-result/reset-confirm」 + 「focus trap +
 * 返回焦点」, 《02》 画板 4) added the dialog-shaped parts of the same surface:
 *  - 760×620 with a 160px section nav (the numbers are `src/app/settingsLayout.ts`,
 *    published as `--set-*` and mirrored as CSS fallbacks — ruling 19). The nav jumps
 *    to a section and carries the 「当前项」 mark for whichever section the body is
 *    showing, so it stays true while the user scrolls; it never filters rows out, which
 *    keeps the search semantics unchanged (a query narrows the whole set at once, and
 *    the nav lists only the sections that still have rows — no jump to an empty target).
 *  - Modal focus: a Tab press never leaves the dialog, and closing returns focus to
 *    whatever opened it. `aria-modal` alone hides the rest of the page from a screen
 *    reader but leaves every control of the shell in the Tab ring, so a keyboard user
 *    tabbing past 完成 edits the document blind.
 *  - 恢复默认 is destructive and irreversible, so it is a two-step confirm now
 *    (§5.4 「reset-confirm」) instead of an immediate write plus a toast.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useSettings, type Settings } from "../app/settings.js";
import { RANGES, clampNum, parseExtensions } from "../app/settings.js";
import { SETTINGS_CSS_VARS, SETTINGS_FOCUSABLE } from "../app/settingsLayout.js";
import { platformName, uiModeName } from "../app/aboutModel.js";
import { useUi } from "../app/stores.js";
import { commands } from "../app/commands.js";
import { keymapGroups, renderChords, type KeymapEntry } from "../app/keymapModel.js";
import { bridge, type AppInfo } from "../bridge/index.js";
import { t } from "../i18n/index.js";
import { BrandMark } from "./BrandMark.js";
import { EmptyState } from "./EmptyState.js";
import { Icon } from "./icons.js";
import type { ViewMode } from "../app/settings.js";

type GroupId = "appearance" | "editor" | "preview" | "files" | "advanced";
/**
 * The dialog's three tabs (《02》 画板 4 「外观 / 编辑器 / 文件与搜索 / 键位 / 关于」 —
 * 《01》 §6.3 counts 关于页 in the F-16 brand layer, and 《00》 §5.3 names AboutDialog a
 * page-owned component). One array, because the strip is a roving group whose arrow
 * contract needs to know what comes next and F-11's focus trap needs to know how many
 * stops it publishes; a second hand-written ring would be the thing that goes stale.
 */
const TAB_ORDER = ["settings", "keymap", "about"] as const;
type SettingsTab = (typeof TAB_ORDER)[number];
/** The dialog and its body take their accessible name from the selected tab (F-11). */
const TAB_LABEL: Record<SettingsTab, string> = {
  settings: "settings.title",
  keymap: "settings.tab.keymap",
  about: "settings.tab.about",
};

type Field =
  | { kind: "bool"; key: keyof Settings; group: GroupId; label: string; terms?: string }
  | {
      kind: "enum";
      key: keyof Settings;
      group: GroupId;
      label: string;
      options: { value: string; labelKey: string }[];
      hintKey?: string;
      terms?: string;
    }
  | { kind: "num"; key: keyof Settings; group: GroupId; label: string; range: { min: number; max: number; step: number }; hintKey?: string; terms?: string }
  | { kind: "slider"; key: keyof Settings; group: GroupId; label: string; range: { min: number; max: number; step: number }; fmt: "percent" | "ratio"; terms?: string }
  | {
      kind: "text";
      key: keyof Settings;
      group: GroupId;
      label: string;
      placeholderKey?: string;
      /**
       * What an emptied field falls back to. `fontFamily` falls back to `"auto"`
       * (the token chain); `imagePasteDir` falls back to `"images"`. Without this
       * the blur handler had to hard-code `"auto"`, which would have silently
       * written a font sentinel into the paste directory (M9 slice 2).
       */
      fallback: string;
      hintKey?: string;
      terms?: string;
    }
  | { kind: "ext"; key: keyof Settings; group: GroupId; label: string; terms?: string }
  | { kind: "later"; key: keyof Settings; group: GroupId; label: string; milestone: string; terms?: string };

/**
 * Exported for the contract test (tests/m8-settings-contract): the schema is
 * the single source for which Settings keys are offered, and which of them are
 * honestly marked as future work rather than rendered as dead controls.
 */
export const FIELDS: Field[] = [
  // ---- 外观 ----
  {
    kind: "enum",
    key: "theme",
    group: "appearance",
    label: "settings.field.theme",
    options: [
      // F-16: 跟随系统 is the third preset. It is a *preference*, not a palette: `themeMode`
      // resolves it before `data-theme` is written, so this row never publishes "system".
      { value: "dark", labelKey: "settings.theme.dark" },
      { value: "light", labelKey: "settings.theme.light" },
      { value: "system", labelKey: "settings.theme.system" },
    ],
    terms: "dark light system follow auto 深色 浅色 跟随系统 主题",
  },
  {
    kind: "enum",
    key: "language",
    group: "appearance",
    label: "settings.field.language",
    options: [
      { value: "zh", labelKey: "settings.lang.zh" },
      { value: "en", labelKey: "settings.lang.en" },
    ],
    terms: "chinese english 中文 语言 locale",
  },
  { kind: "bool", key: "showSidebar", group: "appearance", label: "settings.field.showSidebar", terms: "sidebar panel 侧栏 面板 ctrl+b" },
  { kind: "bool", key: "showStatusbar", group: "appearance", label: "settings.field.showStatusbar", terms: "status bar 状态栏" },
  // ---- 编辑器 ----
  { kind: "num", key: "fontSize", group: "editor", label: "settings.field.fontSize", range: RANGES.fontSize, terms: "font size zoom 字号 字体大小 缩放" },
  { kind: "slider", key: "lineHeight", group: "editor", label: "settings.field.lineHeight", range: RANGES.lineHeight, fmt: "ratio", terms: "leading 行高" },
  { kind: "text", key: "fontFamily", group: "editor", label: "settings.field.fontFamily", placeholderKey: "settings.font.auto", fallback: "auto", hintKey: "settings.hint.fontFamily", terms: "typeface mono 字体 家族" },
  { kind: "bool", key: "wordWrap", group: "editor", label: "settings.field.wordWrap", terms: "soft wrap alt+z 换行" },
  {
    // FR-ed-08 (B59): was a `later` row pointing at M7; the minimap is now the real
    // 90px column, so this is a live control for the same setting the
    // `view.toggleMinimap` command patches (§5.1 「minimap | 宽 90px」).
    kind: "bool",
    key: "showMinimap",
    group: "editor",
    label: "settings.field.showMinimap",
    terms: "minimap overview 缩略图 导轨 视图",
  },
  { kind: "bool", key: "showLineNumbers", group: "editor", label: "settings.field.showLineNumbers", terms: "line number 行号" },
  // F-17 (《01》 §6.3 「专注模式 / 打字机模式（可选，默认关闭）」). Both are views of the
  // document rather than preferences about the chrome, so they sit with the other editor
  // switches even though focus mode is what hides the chrome (see `writingMode.ts` for
  // why it only overlays `showSidebar`/`showStatusbar` instead of writing them).
  { kind: "bool", key: "focusMode", group: "editor", label: "settings.field.focusMode", terms: "focus zen immersive 专注 沉浸 禅 f11" },
  { kind: "bool", key: "typewriterMode", group: "editor", label: "settings.field.typewriterMode", terms: "typewriter centred caret 打字机 居中" },
  {
    kind: "enum",
    key: "defaultViewMode",
    group: "editor",
    label: "settings.field.defaultViewMode",
    options: [
      { value: "source", labelKey: "mode.source" },
      { value: "split", labelKey: "mode.split" },
      { value: "live", labelKey: "mode.live" },
    ],
    terms: "view mode 视图模式 默认",
  },
  {
    kind: "enum",
    key: "liveHideMarkers",
    group: "editor",
    label: "settings.field.liveHideMarkers",
    options: [
      { value: "dim", labelKey: "settings.markers.dim" },
      { value: "hide", labelKey: "settings.markers.hide" },
    ],
    terms: "markers syntax 语法标记 淡化 隐藏",
  },
  { kind: "slider", key: "splitRatio", group: "editor", label: "settings.field.splitRatio", range: RANGES.splitRatio, fmt: "percent", terms: "split pane ratio 双栏 比例 分栏" },
  {
    // FR-set-02 (B57): live. Consumed twice — by the global keymap
    // (`bindingsForStyle` in App.tsx) and by the 键位 tab below. The 键位 tab is
    // what makes the difference between the two presets *visible*.
    kind: "enum",
    key: "keymapStyle",
    group: "editor",
    label: "settings.field.keymapStyle",
    options: [
      { value: "sublime", labelKey: "settings.keymap.sublime" },
      { value: "default", labelKey: "settings.keymap.default" },
    ],
    // C-09 (04 §5.5): the two presets differ by exactly the four editor-context
    // chords; the hint says so, so the control stops being an empty promise.
    hintKey: "settings.hint.keymapStyle",
    terms: "keymap chord shortcut key sublime 键位 快捷键 风格",
  },
  {
    // F-12: 中文文档的「词」没有意义，所以状态栏按字幅自动选口径。这里的三档
    // 是给「我就是要看词数」留的固定口径，不是自动判定的开关。
    kind: "enum",
    key: "countUnit",
    group: "editor",
    label: "settings.field.countUnit",
    options: [
      { value: "auto", labelKey: "settings.count.auto" },
      { value: "chars", labelKey: "settings.count.chars" },
      { value: "words", labelKey: "settings.count.words" },
    ],
    terms: "word count characters 字数 词数 统计 计数 状态栏",
  },
  {
    // §5.8「文件大小（可选）」: the statusbar's payload-size cell, in the 编辑器 group
    // beside `countUnit` (both are views of the document, not chrome). Off by default —
    // the cell only takes its width when the user asks for it.
    kind: "bool",
    key: "showFileSize",
    group: "editor",
    label: "settings.field.showFileSize",
    terms: "file size bytes kb mb payload 文件大小 字节 状态栏 可选",
  },
  // ---- 预览 ----
  { kind: "bool", key: "previewFollow", group: "preview", label: "settings.field.previewFollow", terms: "scroll sync 跟随 滚动" },
  { kind: "bool", key: "previewNarrow", group: "preview", label: "settings.field.previewNarrow", terms: "center column width 居中 排版 宽度" },
  { kind: "slider", key: "previewFontScale", group: "preview", label: "settings.field.previewFontScale", range: RANGES.previewFontScale, fmt: "percent", terms: "preview font 预览字号" },
  { kind: "bool", key: "renderMath", group: "preview", label: "settings.field.renderMath", terms: "katex latex formula 公式 数学" },
  { kind: "bool", key: "enableRawHtml", group: "preview", label: "settings.field.enableRawHtml", terms: "html raw 原文 安全" },
  // ---- 文件 ----
  { kind: "ext", key: "fileExtensions", group: "files", label: "settings.field.fileExtensions", terms: "extension suffix md markdown txt 扩展名" },
  { kind: "num", key: "maxTabs", group: "files", label: "settings.field.maxTabs", range: RANGES.maxTabs, hintKey: "settings.hint.maxTabs", terms: "tab limit 标签 上限 数量" },
  { kind: "bool", key: "restoreSession", group: "files", label: "settings.field.restoreSession", terms: "session restore restart 会话 恢复 重启" },
  {
    // M9 slice 1 (FR-set-02): live. The three answers are the model's three
    // modes, spelled the way the design doc spells them (关 / 5s / 失焦).
    kind: "enum",
    key: "autoSave",
    group: "files",
    label: "settings.field.autoSave",
    options: [
      { value: "off", labelKey: "settings.autosave.off" },
      { value: "5s", labelKey: "settings.autosave.5s" },
      { value: "focusout", labelKey: "settings.autosave.focusout" },
    ],
    terms: "autosave save interval 自动 保存 定时",
  },
  // M9 slice 2 (FR-ed-10): live. Relative names resolve beside the document;
  // an absolute path is used as-is. Empty falls back to `images/`.
  {
    kind: "text",
    key: "imagePasteDir",
    group: "files",
    label: "settings.field.imagePasteDir",
    placeholderKey: "settings.imagePasteDir.placeholder",
    fallback: "images",
    hintKey: "settings.hint.imagePasteDir",
    terms: "image paste folder 图片 粘贴 目录",
  },
  // ---- 高级（尚未实装的项目：只读说明，不给假控件）----
  // showMinimap moved to the 编辑器 group in B59: the minimap is live now (FR-ed-08),
  // so a "coming in M7" row beside the real control would be a second, false claim.
];

const GROUP_ORDER: GroupId[] = ["appearance", "editor", "preview", "files", "advanced"];

function matches(f: Field, groupLabel: string, query: string): boolean {
  if (!query) return true;
  // the group name is part of the haystack: 「预览 公式」 must find 渲染数学公式,
  // which never says 预览 in its own label but lives under 预览
  const hay = (t(f.label) + " " + f.key + " " + (f.terms ?? "") + " " + groupLabel).toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

/** the search field of the keymap tab: command title + both chord spellings */
function keymapMatches(e: KeymapEntry, query: string): boolean {
  if (!query) return true;
  const hay = (entryLabel(e) + " " + entryChords(e))
    .replace(/\s+/g, " ")
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

function patch(p: Partial<Settings>): void {
  useSettings.getState().patch(p);
}

function NumberRow({ f, value }: { f: Extract<Field, { kind: "num" }>; value: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const commit = (raw: string) => {
    const parsed = Number(raw);
    const next = clampNum(Number.isFinite(parsed) ? parsed : f.range.min, f.range.min, f.range.max);
    const rounded = f.range.step >= 1 ? Math.round(next) : next;
    patch({ [f.key]: rounded } as Partial<Settings>);
    // the DOM value is corrected whenever the store disagrees with what the box
    // shows, so a rejected 999 can never linger as the visible number
    if (ref.current && ref.current.value !== String(rounded)) ref.current.value = String(rounded);
  };
  useEffect(() => {
    // an outside change (zoom commands, reset) repaints the box, but never while
    // the user is mid-edit in it — no remount, no lost caret, no lost focus
    if (ref.current && document.activeElement !== ref.current) ref.current.value = String(value);
  }, [value]);
  return (
    <div className="settings__row" data-testid={`set-${f.key}`}>
      <label className="settings__label" htmlFor={`input-${f.key}`}>
        {t(f.label)}
      </label>
      <div className="settings__ctrl">
        <input
          ref={ref}
          id={`input-${f.key}`}
          type="number"
          className="settings__num"
          min={f.range.min}
          max={f.range.max}
          step={f.range.step}
          defaultValue={value}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
          }}
          // the stepper arrows change the DOM value without any React-visible
          // event, so key-up is the earliest safe commit point (ruling 15g)
          onKeyUp={(e) => {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") commit((e.target as HTMLInputElement).value);
          }}
        />
      </div>
      {"hintKey" in f && f.hintKey ? <div className="settings__hint">{t(f.hintKey)}</div> : null}
    </div>
  );
}

function SliderRow({ f, value }: { f: Extract<Field, { kind: "slider" }>; value: number }) {
  const pct = f.fmt === "percent" ? Math.round(value * 100) + "%" : value.toFixed(2);
  return (
    <div className="settings__row" data-testid={`set-${f.key}`}>
      <label className="settings__label" htmlFor={`input-${f.key}`}>
        {t(f.label)}
      </label>
      <div className="settings__ctrl settings__ctrl--slider">
        <input
          id={`input-${f.key}`}
          type="range"
          className="settings__slider"
          min={f.range.min}
          max={f.range.max}
          step={f.range.step}
          value={value}
          data-testid={`slider-${f.key}`}
          onChange={(e) => patch({ [f.key]: Number(e.target.value) } as Partial<Settings>)}
        />
        <span className="settings__value" data-testid={`val-${f.key}`}>
          {pct}
        </span>
      </div>
    </div>
  );
}

function ExtRow({ value }: { value: string[] }) {
  const ref = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState<string[]>([]);
  const commit = (raw: string) => {
    const { ok, bad: rejected } = parseExtensions(raw);
    if (ok.length === 0) {
      // an empty list would make *no* extension count as Markdown — the tree
      // shows every file regardless, so the stored list stands and the box is
      // put back to what the store holds
      setBad(["*"]);
      if (ref.current) ref.current.value = value.join(", ");
      return;
    }
    setBad(rejected);
    patch({ fileExtensions: ok });
    if (ref.current && rejected.length) ref.current.value = ok.join(", ");
  };
  return (
    <div className="settings__row" data-testid="set-fileExtensions">
      <label className="settings__label" htmlFor="input-fileExtensions">
        {t("settings.field.fileExtensions")}
      </label>
      <div className="settings__ctrl settings__ctrl--wide">
        <input
          ref={ref}
          id="input-fileExtensions"
          type="text"
          className="settings__text"
          defaultValue={value.join(", ")}
          key={value.join(",")}
          spellCheck={false}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
      <div className={"settings__hint" + (bad.length ? " settings__hint--bad" : "")} data-testid="ext-invalid">
        {bad.length ? t("settings.extInvalid", { list: bad.join(", ") }) : t("settings.extHint")}
      </div>
    </div>
  );
}

function FieldRow({ f, s }: { f: Field; s: Settings }) {
  const value = s[f.key];
  if (f.kind === "bool")
    return (
      <div className="settings__row" data-testid={`set-${f.key}`}>
        <label className="settings__label" htmlFor={`input-${f.key}`}>
          {t(f.label)}
        </label>
        <div className="settings__ctrl settings__ctrl--switch">
          {/* The native checkbox stays the control (FR-nav-06: one honest switch per
              row, and `getByRole("checkbox")` is how the suites drive it); the track is
              decoration behind it, sized 34×18 with a 24px hit area, so the row matches
              the other controls instead of shipping a 13px system box (F-10). The input
              comes first so CSS can style the track from `:checked`, and it is stretched
              over the track transparently so the whole 34×24 is a target. */}
          <input
            id={`input-${f.key}`}
            type="checkbox"
            className="settings__check"
            checked={Boolean(value)}
            onChange={(e) => patch({ [f.key]: e.target.checked } as Partial<Settings>)}
          />
          <span className="settings__toggle" aria-hidden="true" />
        </div>
      </div>
    );
  if (f.kind === "enum")
    return (
      <div className="settings__row" data-testid={`set-${f.key}`}>
        <label className="settings__label" htmlFor={`input-${f.key}`}>
          {t(f.label)}
        </label>
        <div className="settings__ctrl">
          <select
            id={`input-${f.key}`}
            className="settings__select"
            value={String(value)}
            onChange={(e) => {
              const v = e.target.value;
              if (f.key === "defaultViewMode") patch({ defaultViewMode: v as ViewMode });
              else patch({ [f.key]: v } as Partial<Settings>);
            }}
          >
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {t(o.labelKey)}
              </option>
            ))}
          </select>
        </div>
        {f.hintKey ? <div className="settings__hint">{t(f.hintKey)}</div> : null}
      </div>
    );
  if (f.kind === "num") return <NumberRow f={f} value={Number(value)} />;
  if (f.kind === "slider") return <SliderRow f={f} value={Number(value)} />;
  if (f.kind === "ext") return <ExtRow value={Array.isArray(value) ? value : []} />;
  if (f.kind === "text")
    return (
      <div className="settings__row" data-testid={`set-${f.key}`}>
        <label className="settings__label" htmlFor={`input-${f.key}`}>
          {t(f.label)}
        </label>
        <div className="settings__ctrl settings__ctrl--wide">
          <input
            id={`input-${f.key}`}
            type="text"
            className="settings__text"
            defaultValue={String(value ?? "")}
            key={String(value)}
            placeholder={t(f.placeholderKey ?? "settings.font.auto")}
            spellCheck={false}
            onBlur={(e) => patch({ [f.key]: e.target.value.trim() || f.fallback } as Partial<Settings>)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
        {f.hintKey ? <div className="settings__hint">{t(f.hintKey)}</div> : null}
      </div>
    );
  // f.kind === "later": no control, just the truth about when it arrives
  return (
    <div className="settings__row settings__row--later" data-testid={`set-${f.key}`}>
      <span className="settings__label">{t(f.label)}</span>
      <span className="settings__ctrl settings__later" data-testid={`later-${f.key}`}>
        {t("settings.comingSoon", { milestone: f.milestone })}
      </span>
    </div>
  );
}

/* ---------------- keymap tab (FR-set-02, B57) ---------------- */

/** bus title when the row is a bus command, the model's label otherwise */
function entryLabel(e: KeymapEntry): string {
  if (e.id) return commands.title(e.id);
  return e.titleKey ? t(e.titleKey) : "";
}

/** both display columns + the raw spellings, so the search finds a chord */
function entryChords(e: KeymapEntry): string {
  return e.chords.map((c) => `${c.win} ${c.mac} ${c.cmKey}`).join(" ");
}

function KeymapRow({ e, platform }: { e: KeymapEntry; platform: string }) {
  const r = renderChords(e, platform);
  return (
    <div className="keymap__row" data-testid={`km-${e.id ?? e.titleKey}`}>
      <div className="keymap__cmd">
        <span className="keymap__label">{entryLabel(e)}</span>
        {e.scope ? (
          <span className="keymap__tag" data-testid="km-tag">
            {t(e.scope === "editor" ? "keymap.scope.editor" : "keymap.scope.input")}
          </span>
        ) : null}
      </div>
      <div className="keymap__keys">
        <span className="keymap__chips">
          {e.chords.map((c) => (
            <kbd key={c.cmKey} className="keymap__kbd">
              {platform === "macos" ? c.mac : c.win}
            </kbd>
          ))}
        </span>
        <span className="keymap__other">
          {r.same ? t("keymap.sameAsWin") : r.secondary}
        </span>
      </div>
      {e.noteKey ? <div className="keymap__note">{t(e.noteKey)}</div> : null}
    </div>
  );
}

function KeymapTab({ query, settings, onClearQuery }: { query: string; settings: Settings; onClearQuery(): void }) {
  const [platform, setPlatform] = useState("windows");
  useEffect(() => {
    // appendix A freezes a mac column, so the row layout only needs to know
    // whether *this* runtime is macOS; the bridge is the single platform seam
    // (§7.1.1 — no `navigator.platform` reading in the UI layer).
    let alive = true;
    void bridge()
      .appInfo()
      .then((i) => {
        if (alive) setPlatform(i.platform);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const groups = useMemo(() => {
    // labels come from the bus/ dictionaries, so a language switch must re-run
    // both the labels and the filter (same reason as the settings tab)
    void settings.language;
    const out = keymapGroups(settings.keymapStyle === "default" ? "default" : "sublime")
      .map((g) => ({ ...g, entries: g.entries.filter((e) => keymapMatches(e, query)) }))
      .filter((g) => g.entries.length);
    return out;
  }, [query, settings.keymapStyle, settings.language]);

  return (
    <div className="keymap" data-testid="keymap-view" data-platform={platform}>
      <div className="keymap__intro">
        {t("keymap.intro", { style: t(settings.keymapStyle === "default" ? "settings.keymap.default" : "settings.keymap.sublime") })}
      </div>
      {groups.length === 0 ? (
        <EmptyState
          icon="file"
          title={t("settings.empty")}
          titleTestId="keymap-empty"
          desc={t("settings.emptyHint")}
          action={
            <button type="button" className="settings__btn" data-testid="keymap-clear-search" onClick={onClearQuery}>
              {t("settings.clearSearch")}
            </button>
          }
        />
      ) : (
        groups.map((g) => (
          <section className="settings__group" key={g.id} data-testid={`km-group-${g.id}`}>
            <h3 className="settings__group-title">{t(g.titleKey)}</h3>
            {g.entries.map((e) => (
              <KeymapRow key={e.id ?? e.titleKey} e={e} platform={platform} />
            ))}
          </section>
        ))
      )}
    </div>
  );
}

/**
 * F-16 「关于页」 (《01》 §6.3 brand layer; 《00》 §5.3 names AboutDialog a page-owned
 * component; 《02》 画板 4 puts 关于 in this dialog's nav).
 *
 * It replaces `bridge().alert("MDitor", …)`, which printed the version into a host dialog
 * with a hand-written label — the fourth place the product name was spelled out by hand
 * (see `src/app/brand.ts`). Everything here is either the wordmark component or a value the
 * bridge reports; the page adds no facts of its own, which is why there is no license or
 * author row (neither exists in this project, and a made-up one is worse than a missing one).
 */
function AboutTab() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    // Same seam the 键位 tab uses (§7.1.1: the UI layer never reads `navigator.platform`).
    let alive = true;
    void bridge()
      .appInfo()
      .then((i) => {
        if (alive) setInfo(i);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const rows: { id: string; k: string; v: string }[] = [
    { id: "version", k: t("about.version"), v: info ? info.version : "" },
    { id: "platform", k: t("about.platform"), v: info ? platformName(info.platform) : "" },
    { id: "uiMode", k: t("about.uiMode"), v: info ? t(uiModeName(info.uiMode)) : "" },
  ];

  return (
    <div className="about" data-testid="about-view" data-platform={info?.platform ?? ""}>
      <div className="about__brand" data-testid="about-brand">
        <BrandMark />
      </div>
      <p className="about__desc">{t("about.desc")}</p>
      <dl className="about__rows">
        {rows.map((r) => (
          <div className="about__row" key={r.id}>
            <dt className="about__k">{r.k}</dt>
            <dd className="about__v" data-testid={`about-value-${r.id}`}>
              {r.v}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function SettingsPanel() {
  const panelKind = useUi((s) => s.quickPanel);
  // 「设置」 and 「关于」 are two entry points into one dialog: the menu item answers a
  // question about the product, the toolbar answers a question about the configuration, and
  // both belong to the surface 《02》 画板 4 draws with 关于 as one of its tabs. `view.settings`
  // keeps writing "settings", so every test that waits on the search box is unaffected.
  const open = panelKind === "settings" || panelKind === "about";
  const close = () => useUi.getState().setQuickPanel(null);
  const settings = useSettings((s) => s.settings);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<SettingsTab>("settings");
  const [confirmReset, setConfirmReset] = useState(false);
  const [activeGroup, setActiveGroup] = useState<GroupId>("appearance");
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const kind: SettingsTab = panelKind === "about" ? "about" : "settings";
    setQuery("");
    setTab(kind);
    setConfirmReset(false);
    setActiveGroup("appearance");
    const id = setTimeout(() => {
      // The about page has no search box, so the roving tab stop takes the caret instead —
      // the dialog must own the focus either way (F-11), not leave it on the shell behind it.
      (searchRef.current ?? document.getElementById(`settings-tab-btn-${kind}`))?.focus();
    }, 0);
    return () => clearTimeout(id);
  }, [open, panelKind]);

  // Separate from the reset-on-open effect above: this one re-subscribes whenever the
  // confirmation appears (it has to read it), and a shared effect would re-run its
  // `setQuery("")`/reset block then too — closing the question the user just opened.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // The reset confirmation owns Esc while it is up: dismissing the question,
        // not the dialog, is what a user pressing Esc over 「此操作无法撤销」 means.
        if (confirmReset) {
          e.preventDefault();
          e.stopPropagation();
          setConfirmReset(false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      // F-11 focus trap: `aria-modal` hides the shell from a screen reader but leaves
      // every control of it in the Tab ring, so the keydown has to do the containing.
      if (e.key !== "Tab") return;
      const dlg = dialogRef.current;
      if (!dlg) return;
      const stops = [...dlg.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE)];
      if (stops.length === 0) return;
      const first = stops[0]!;
      const last = stops[stops.length - 1]!;
      const from = e.target instanceof HTMLElement ? e.target : null;
      // Tab from the last stop wraps in (and Shift+Tab from the first wraps out);
      // anything already outside the dialog is pulled back to the front.
      if (e.shiftKey && (from === first || !dlg.contains(from))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (from === last || !dlg.contains(from))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, confirmReset]);

  // F-11 「返回焦点」: focus enters the search box on open and goes back to whoever
  // opened the dialog on close. Captured while the dialog is still mounted, because
  // `document.activeElement` is `<body>` again the moment this panel unmounts.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (opener && document.contains(opener) && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);

  const groups = useMemo(() => {
    // filtering matches against the *current* labels, so a language switch must
    // re-run it: otherwise a query typed in Chinese would keep hiding rows whose
    // (now English) labels still match it. `t()` reads module-global state the
    // linter cannot see, hence the explicit reference (same pattern as menuBar).
    void settings.language;
    const out: { id: GroupId; fields: Field[] }[] = [];
    for (const g of GROUP_ORDER) {
      const glabel = t("settings.group." + g);
      const fields = FIELDS.filter((f) => f.group === g && matches(f, glabel, query));
      if (fields.length) out.push({ id: g, fields });
    }
    return out;
  }, [query, settings.language]);

  if (!open) return null;

  // The nav lists the sections that currently have rows: a 高级 group with nothing in
  // it gets no entry, so the nav can never offer a jump to an empty destination.
  const navGroups = tab === "settings" ? groups : [];
  // The about page has nothing to filter (§5.4 scopes 搜索过滤 to the form), and a row
  // filter that no row can match would leave an input that looks broken.
  const searchHidden = tab === "about";
  const active = navGroups.some((g) => g.id === activeGroup) ? activeGroup : navGroups[0]?.id;

  const jumpTo = (id: GroupId) => {
    setActiveGroup(id);
    // `scrollIntoView` would scroll the window too; the body is the scroll container,
    // so the offset is computed against it. jsdom reports no layout, hence the guard.
    const node = document.getElementById(`group-${id}`);
    const body = bodyRef.current;
    if (node && body && body.getBoundingClientRect().height > 0) {
      body.scrollTop = node.offsetTop - body.offsetTop;
    }
  };

  // The mark follows the scroll in a browser; jsdom has no layout, so there the click
  // alone decides (tests assert the click, Playwright asserts the scroll — see
  // tests/p1-settings-dom).
  const onBodyScroll = () => {
    const body = bodyRef.current;
    if (!body || body.getBoundingClientRect().height <= 0) return;
    let current: GroupId | undefined;
    for (const g of navGroups) {
      const node = document.getElementById(`group-${g.id}`);
      if (node && node.offsetTop - body.offsetTop - body.scrollTop <= 2) current = g.id;
    }
    if (current) setActiveGroup(current);
  };

  return (
    <div
      className="quickmask settings__mask"
      data-testid="settings-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="settings"
        role="dialog"
        aria-modal="true"
        data-testid="settings"
        data-tab={tab}
        style={SETTINGS_CSS_VARS as CSSProperties}
        aria-label={t(TAB_LABEL[tab])}
      >
        <div className="settings__head">
          <div
            className="settings__tabs"
            role="tablist"
            aria-label={t("settings.title")}
            // A tablist publishes itself as arrow-key navigable, so it has to answer
            // the keys. Without this, the roving tabIndex below would leave a
            // keyboard user on the selected tab with no way to reach the other one.
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              // Index arithmetic over TAB_ORDER: a hand-written pair of ternaries worked
              // for two tabs and silently drops the third ring member once there are three.
              const at = TAB_ORDER.indexOf(tab);
              const step = e.key === "ArrowRight" ? 1 : -1;
              const next = TAB_ORDER[(at + step + TAB_ORDER.length) % TAB_ORDER.length]!;
              setTab(next);
              // focus follows the selection: the tabs are a roving group, so the
              // key that moved the selection must also move the caret, otherwise
              // the next press would not be seen by the tablist at all.
              document.getElementById(`settings-tab-btn-${next}`)?.focus();
            }}
          >
            <button
              type="button"
              role="tab"
              id="settings-tab-btn-settings"
              aria-selected={tab === "settings"}
              aria-controls="settings-panel"
              tabIndex={tab === "settings" ? 0 : -1}
              className={"settings__tab" + (tab === "settings" ? " settings__tab--on" : "")}
              data-testid="settings-tab-settings"
              onClick={() => setTab("settings")}
            >
              {t("settings.tab.settings")}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-btn-keymap"
              aria-selected={tab === "keymap"}
              aria-controls="settings-panel"
              tabIndex={tab === "keymap" ? 0 : -1}
              className={"settings__tab" + (tab === "keymap" ? " settings__tab--on" : "")}
              data-testid="settings-tab-keymap"
              onClick={() => setTab("keymap")}
            >
              {t("settings.tab.keymap")}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-btn-about"
              aria-selected={tab === "about"}
              aria-controls="settings-panel"
              tabIndex={tab === "about" ? 0 : -1}
              className={"settings__tab" + (tab === "about" ? " settings__tab--on" : "")}
              data-testid="settings-tab-about"
              onClick={() => setTab("about")}
            >
              {t("settings.tab.about")}
            </button>
          </div>
          {!searchHidden && (
            <input
              ref={searchRef}
              className="settings__search"
              type="text"
              data-testid="settings-search"
              aria-label={t(tab === "keymap" ? "keymap.searchPlaceholder" : "settings.searchPlaceholder")}
              placeholder={t(tab === "keymap" ? "keymap.searchPlaceholder" : "settings.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <button
            type="button"
            className="settings__x"
            data-testid="settings-x"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={close}
          >
            <Icon className="ico" kind="close" />
          </button>
        </div>
        <div className="settings__main">
          {navGroups.length > 0 && (
            <nav className="settings__nav" aria-label={t("settings.navAria")}>
              {navGroups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={"settings__nav-item" + (g.id === active ? " settings__nav-item--on" : "")}
                  data-testid={`settings-nav-${g.id}`}
                  aria-current={g.id === active ? "true" : undefined}
                  onClick={() => jumpTo(g.id)}
                >
                  {t("settings.group." + g.id)}
                </button>
              ))}
            </nav>
          )}
          <div
            ref={bodyRef}
            className="settings__body"
            id="settings-panel"
            role="tabpanel"
            onScroll={onBodyScroll}
            aria-label={t(TAB_LABEL[tab])}
          >
            {tab === "settings" ? (
              groups.length === 0 ? (
                // The testid sits on the title alone (EmptyState's prop): §5.6 gives this
                // state three separate strings (标题 / 说明 / 主行动), and a test reading the
                // whole block's textContent could not tell them apart.
                <EmptyState
                  icon="file"
                  title={t("settings.empty")}
                  titleTestId="settings-empty"
                  desc={t("settings.emptyHint")}
                  action={
                    <button
                      type="button"
                      className="settings__btn"
                      data-testid="settings-clear-search"
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                    >
                      {t("settings.clearSearch")}
                    </button>
                  }
                />
              ) : (
                groups.map((g) => (
                  <section className="settings__group" key={g.id} id={`group-${g.id}`} data-testid={`group-${g.id}`}>
                    <h3 className="settings__group-title">{t("settings.group." + g.id)}</h3>
                    {g.fields.map((f) => (
                      <FieldRow key={String(f.key)} f={f} s={settings} />
                    ))}
                  </section>
                ))
              )
            ) : tab === "keymap" ? (
              <KeymapTab query={query} settings={settings} onClearQuery={() => { setQuery(""); searchRef.current?.focus(); }} />
            ) : (
              <AboutTab />
            )}
          </div>
        </div>
        <div className="settings__foot">
          {tab === "settings" ? (
            confirmReset ? (
              <div className="settings__confirm" data-testid="settings-reset-confirm">
                <span className="settings__confirm-text">{t("settings.resetConfirm")}</span>
                <button
                  type="button"
                  className="settings__btn"
                  data-testid="settings-reset-no"
                  onClick={() => {
                    setConfirmReset(false);
                    searchRef.current?.focus();
                  }}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="settings__btn settings__btn--danger"
                  data-testid="settings-reset-yes"
                  onClick={() => {
                    useSettings.getState().reset();
                    setConfirmReset(false);
                    useUi.getState().toast({ kind: "success", msg: t("settings.resetDone") });
                  }}
                >
                  {t("settings.resetAll")}
                </button>
              </div>
            ) : (
              <button type="button" className="settings__btn settings__btn--quiet" data-testid="settings-reset" onClick={() => setConfirmReset(true)}>
                {t("settings.resetAll")}
              </button>
            )
          ) : (
            <span className="settings__foot-note" data-testid={tab === "about" ? "about-legend" : "keymap-legend"}>
              {t(tab === "about" ? "about.legend" : "keymap.legend")}
            </span>
          )}
          <button type="button" className="settings__btn settings__btn--go" data-testid="settings-close" onClick={close}>
            {t("common.done")}
          </button>
        </div>
      </div>
    </div>
  );
}
