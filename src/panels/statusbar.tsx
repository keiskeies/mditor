import { useTabs, useUi, useMode, useEditorInfo, useOutline, type TabMeta, type Toast } from "../app/stores.js";
import type { ViewMode } from "../app/settings.js";
import { DEFAULT_FONT_SIZE, useSettings } from "../app/settings.js";
import { t } from "../i18n/index.js";
import { commands, runCommand } from "../app/commands.js";
import { gotoHeadingItem } from "../app/goto.js";
import { languageNameForPath } from "../editor/language.js";
import { useConflict } from "../fs/conflict.js";
import { statusCells, statusTier, useViewportWidth } from "../app/breakpoints";
import { encodingLabel, encodingTooltip } from "../app/encodingLabel";
import { groupThousands, primaryCount, formatFileSize, type DocLength } from "../app/docLength";
import { readingLabel, readingMinutes, readingSplitLabel } from "../app/readingTime";
import { formatClock, saveStateKey, saveStateOf } from "../app/saveState";
import { BREADCRUMB_MAX_CRUMBS, crumbTitle, headingCrumb, trimCrumb, type HeadingCrumb } from "./breadcrumbModel.js";
import { BrandMark } from "./BrandMark.js";
import { Icon } from "./icons.js";

const MODES: { id: ViewMode; key: string; cmd: string }[] = [
  { id: "source", key: "mode.source", cmd: "view.modeSource" },
  { id: "split", key: "mode.split", cmd: "view.modeSplit" },
  { id: "live", key: "mode.live", cmd: "view.modeLive" },
];

/**
 * FR-ui-03 statusbar: logo+path breadcrumb left; row/col, words, mode switch, zoom right.
 *
 * F-03 (§5.5.1): the statusbar is the only permanent entry point for 模式切换 /
 * 缩放 / 行列, so a narrow window must not remove it — the old 600–1023px
 * `display:none` left those commands with no visible home. It shrinks by priority
 * instead, from the same functions the CSS tier attribute comes from:
 * 一级 保存状态 + 行列 + 模式切换 (never dropped), 二级 字数 + 编码 + 语言 (<900),
 * 三级 缩放 (<760).
 */
export function StatusBar() {
  const activeTab = useTabs((s) => s.tabs.find((x) => x.id === s.activeId) ?? null);
  const conflicts = useConflict((s) => s.list);
  const mode = useMode((s) => s.mode);
  const statusVisible = useUi((s) => s.statusbarVisible);
  const line = useEditorInfo((s) => s.line);
  const col = useEditorInfo((s) => s.col);
  const length = useEditorInfo((s) => s.length);
  const fontSize = useSettings((s) => s.settings.fontSize);
  const fileExtensions = useSettings((s) => s.settings.fileExtensions);
  const countUnit = useSettings((s) => s.settings.countUnit);
  const showFileSize = useSettings((s) => s.settings.showFileSize);
  const width = useViewportWidth();
  if (!statusVisible) return null;
  const cells = statusCells(width);
  const hasDoc = !!activeTab;
  const primary = primaryCount(length, countUnit);
  const conflicted = !!activeTab && conflicts.some((c) => c.tabId === activeTab.id);
  return (
    <div className="statusbar" data-testid="statusbar" data-status={statusTier(width)}>
      <div className="statusbar__left">
        {/* F-16 一级常驻，且排在整个左端之前：《02》 画板 2 把「已保存 14:32」放在状态栏
            最左，§5.5.1 的收缩口径也是「保存状态 + 路径 + 行列 + 模式」—— 窄窗口里字标先隐藏、
            路径被省略号截断，这一格始终留在原位。*/}
        {hasDoc && <SaveCell tab={activeTab} conflicted={conflicted} />}
        <span className="statusbar__logo">
          <BrandMark tile={false} />
        </span>
        {/* FR-nav-02: one bottom breadcrumb — file path + the heading chain the
            Outline panel is highlighting. See Breadcrumb() below for why the
            heading part is derived from the outline rather than the caret. */}
        <Breadcrumb path={activeTab?.path ?? null} />
      </div>
      <div className="statusbar__right">
        {hasDoc && (
          <span className="statusbar__cell" data-testid="status-cursor">
            {line}:{col}
          </span>
        )}
        {hasDoc && cells.words && (
          <span className="statusbar__cell" data-testid="status-words" title={lengthTitle(length)}>
            {groupThousands(primary.value)} {t(primary.unitKey)}
          </span>
        )}
        {/* §5.8「文件大小（可选）」: the live UTF-8 payload of the buffer, opt-in via
            `showFileSize`. It is a tier-2 detail like the word count (`cells.words`), so it
            drops with 字数/语言 under 900px rather than claiming the 一级 width. It reads
            `length.bytes` (same measurement as the word count) — never a separate disk stat. */}
        {hasDoc && showFileSize && cells.words && (
          <span
            className="statusbar__cell"
            data-testid="status-filesize"
            title={t("status.fileSize")}
            aria-label={`${t("status.fileSize")} ${formatFileSize(length.bytes)}`}
          >
            {formatFileSize(length.bytes)}
          </span>
        )}
        {/* C-13 阅读时长（《04》§3 C-13 / §5.8 / 裁决 58）: the cell after 文件大小 and
            before 编码, gated by the same 二级 `cells.words` as 字数/语言 — it is a
            tier-2 detail like them, so it drops with them under 900px. It reads the same
            `length` (one `measureDoc` pass), never re-scans: `readingMinutes(len)` divides
            `len.chars`/`len.words` by the §5.8 constants; the cell shows
            「阅读 {n} 分钟」/~{n} min read, with 「<1 分钟」/<1 min for anything under a
            minute (spec: never 0); the hover carries the other reading — the
            per-script split (中文 X 分钟 · 英文 Y 分钟), same shape as the words cell. */}
        {hasDoc && cells.words && (
          <span
            className="statusbar__cell"
            data-testid="status-reading"
            title={readingTitle(length)}
            aria-label={readingTitle(length)}
          >
            {readingLabel(readingMinutes(length))}
          </span>
        )}
        {/* §4.2 right end, in contract order: 行列 / 字数 / 编码 / 语言 / 模式 / 缩放.
            编码 (《03》 R-14 / 裁决 53) prints the line ending and BOM the reader already
            detected — FR-file-15 promises 「LF/CRLF 检测并保存时保持」, and a detection with
            no readout is a promise the user cannot check. 语言 = the document's syntax
            (Markdown vs plain text), a readout of what the editor actually loaded — same
            indicator position as in an IDE. 缩放 is the editor font size relative to the
            14px default, i.e. exactly what Ctrl+= / Ctrl+- change; clicking it runs
            Ctrl+Alt+0. */}
        {hasDoc && cells.encoding && activeTab && (
          <span
            className="statusbar__cell"
            data-testid="status-encoding"
            title={encodingTooltip(activeTab)}
            aria-label={`${t("status.encoding")} ${encodingLabel(activeTab)}`}
          >
            {encodingLabel(activeTab)}
          </span>
        )}
        {hasDoc && cells.lang && <LanguageCell tab={activeTab} extensions={fileExtensions} />}
        {/* F-11: the group name was a hardcoded English "view mode", so a Chinese
            screen reader heard 「view mode」. `aria-pressed` instead of `role=radio`:
            three radios would be the textbook markup, but a radiogroup whose children
            are not radios is worse than no role at all, and the buttons stay real
            buttons (clickable, tabbable, announced as toggled) either way. */}
        <div className="modeswitch" role="group" aria-label={t("status.modeGroup")} data-testid="modeswitch">
          {MODES.map((m) => {
            // 「纯文本编辑」: split/live are Markdown-only surfaces, so on a
            // plain-text doc those buttons are visibly greyed (FR-nav-06 — the
            // command gate in App.tsx is the source of truth; this mirrors it).
            const disabled = !commands.isEnabled(m.cmd);
            return (
              <button
                key={m.id}
                className={"modeswitch__btn" + (mode === m.id ? " modeswitch__btn--on" : "")}
                aria-pressed={mode === m.id}
                aria-disabled={disabled || undefined}
                disabled={disabled}
                onClick={() => void runCommand(m.cmd)}
                data-testid={`mode-${m.id}`}
              >
                {t(m.key)}
              </button>
            );
          })}
        </div>
        {/* §4.2 statusbar: right end is 行列/字数/编码/语言/模式/**缩放**. The readout is
            the editor font size relative to the 14px default, i.e. what
            Ctrl+= / Ctrl+- / Ctrl+Alt+0 actually change, so clicking it resets.
            Dropped last (F-03 三级) because the chords still work without it. */}
        {cells.zoom && (
          <button
            className="statusbar__cell statusbar__cell--btn"
            data-testid="status-zoom"
            title={`${t("status.zoom")} · ${t("cmd.zoomReset")}`}
            onClick={() => void runCommand("view.zoomReset")}
          >
            {Math.round((fontSize / DEFAULT_FONT_SIZE) * 100)}%
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * F-16 —— 保存状态格（《01》§5.4 StatusBar「saved/dirty/conflict」+「保存状态
 * `aria-live=polite`」/ §6.4「状态栏显示保存状态」/ 《02》 画板 2 左端「已保存 14:32」）。
 *
 * 三态在 `saveStateOf` 里判一次，这里只负责说三种话：
 *
 * - **时间只在 saved 时出现**。`14:32` 回答的是「磁盘那份什么时候落盘的」，未保存时说
 *   时间是假信息（那个时刻属于上一次保存，不是眼前这份内容）。
 * - **`aria-live=polite`**：保存是用户自己按下 Ctrl+S 触发的，播报要跟着走，但不能抢在
 *   正在输入的语音之前（§4.1.3 状态消息）。`aria-atomic=true` 让「已保存 14:32」整句
 *   重读 —— 只补读一个 `14:32` 听不出状态换了。
 * - **`data-state` 而不是样式类后缀**：颜色属于令牌层（`--warn`/`--success`/`--error`），
 *   状态属于 DOM，测试因此能在不加载样式表的 jsdom 里断言三态。
 */
function SaveCell({ tab, conflicted }: { tab: TabMeta; conflicted: boolean }) {
  const state = saveStateOf(tab, conflicted);
  const label = t(saveStateKey(state));
  const clock = state === "saved" ? formatClock(tab.savedMtimeMs) : "";
  return (
    <span
      className="statusbar__cell statusbar__save"
      data-testid="status-save"
      data-state={state}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      title={clock ? `${label} ${clock}` : label}
    >
      {clock ? `${label} ${clock}` : label}
    </span>
  );
}

/**
 * 「纯文本编辑」(2026-12-09): the 语言 cell now names *the file's actual syntax*.
 * Markdown (incl. untitled) reads 「Markdown」; a known non-md syntax reads its
 * language name (JavaScript, JSON, Python…); anything else is 纯文本. The name
 * comes from `@codemirror/language-data`'s description (`languageNameForPath`),
 * so the readout never contradicts the highlighting the editor eventually
 * installs — both resolve through the same table. The name is a proper noun
 * (JavaScript), so it is shown untranslated.
 */
function LanguageCell({ tab, extensions }: { tab: TabMeta; extensions: string[] }) {
  const name = languageNameForPath(tab.path, extensions);
  const label = name ? (name === "Markdown" ? t("lang.markdown") : name) : t("lang.plain");
  return (
    <span className="statusbar__cell" data-testid="status-lang">
      {label}
    </span>
  );
}

function pathCrumb(path: string | null): string {
  if (!path) return t("status.untitled");
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.slice(-3).join(" › ");
}

/**
 * F-12: the cell shows one number, so the hover text carries the other reading —
 * `1,204 字 · 127 词`. A document written entirely in one script has nothing to
 * compare against, and 「0 词」 is noise rather than a second answer, so the
 * second half appears only when both counters have something to say.
 */
function lengthTitle(len: DocLength): string {
  const chars = `${groupThousands(len.chars)} ${t("status.chars")}`;
  const words = `${groupThousands(len.words)} ${t("status.words")}`;
  return len.chars > 0 && len.words > 0 ? `${chars} · ${words}` : chars;
}

/**
 * C-13: the reading-time cell's hover carries the *other reading* (same shape as
 * `lengthTitle` above — one number in the cell, the derivation in the hover):
 * how many of those minutes are CJK (逐字) vs Latin (词). Both halves go through
 * the same `length` (one `measureDoc` pass), so the hover never disagrees with
 * the cell it sits on. The split itself lives in readingTime.ts next to the
 * speed constants, so the UI string cannot drift from CJK_PER_MIN / LATIN_WPM
 * (which the doc's competitor table says may become user-settable one day).
 */
function readingTitle(len: DocLength): string {
  return readingSplitLabel(len);
}

/**
 * FR-nav-02 (B62): the heading half of the bottom breadcrumb.
 *
 * Two rules decide its shape, both inherited from FR-nav-01 (B60):
 *
 * 1. **It reads the Outline store, never the caret.** §7.4.2 makes the outline
 *    the single truth for 大纲 / 面包屑 / 同步滚动; a caret-based second answer
 *    would give one document two "current headings" and the two surfaces would
 *    disagree by construction. So whatever row the sidebar has highlighted is
 *    exactly what this row shows — including *why* it is that one: an
 *    outline-panel click, a palette jump, an in-text TOC link and a scroll all
 *    write the same store.
 * 2. **A click jumps through `gotoHeadingItem`.** That is the only entry point
 *    that also opens the 350 ms jump-suppression window (B60 裁决 25). Calling
 *    `setActiveAnchor` here would highlight the target for ~80 ms and then let
 *    the scroll the jump itself causes tear it off again — the exact bug B60
 *    closed in the sidebar. B62-1 below.
 *
 * The row carries the full chain as its own `title` and every crumb carries its
 * own, so a visually trimmed row (`BREADCRUMB_MAX_CRUMBS`) still tells the whole
 * story on hover and to a screen reader. The innermost crumb gets an explicit
 * `--current` class rather than a structural selector: the *identity* of "which
 * section am I in" belongs in the DOM (and is therefore testable in jsdom, which
 * applies no stylesheet at all), not in the CSS.
 */
function Breadcrumb({ path }: { path: string | null }) {
  const items = useOutline((s) => s.items);
  const activeAnchorId = useOutline((s) => s.activeAnchorId);
  const chain = headingCrumb(items, activeAnchorId);
  const shown = trimCrumb(chain, BREADCRUMB_MAX_CRUMBS);
  const pathText = pathCrumb(path);
  return (
    <>
      <span className="statusbar__path" data-testid="status-path" title={path ?? ""}>
        {pathText}
      </span>
      {shown.length > 0 && (
        <nav
          className="breadcrumb"
          aria-label={t("nav.breadcrumb")}
          data-testid="breadcrumb"
          title={crumbTitle(chain)}
        >
          {chain.length > shown.length && <span className="breadcrumb__more">…</span>}
          {shown.map((c: HeadingCrumb, i) => (
            <span key={c.anchorId} className="breadcrumb__part">
              {i > 0 && <span className="breadcrumb__sep">›</span>}
              <button
                type="button"
                className={
                  "breadcrumb__crumb" + (c.anchorId === activeAnchorId ? " breadcrumb__crumb--current" : "")
                }
                data-testid={"crumb-" + c.anchorId}
                data-line={c.line}
                data-level={c.level}
                title={c.label}
                onClick={() => gotoHeadingItem({ line: c.line, anchorId: c.anchorId })}
              >
                {c.label}
              </button>
            </span>
          ))}
        </nav>
      )}
    </>
  );
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div className="toasts" data-testid="toasts">
      {toasts.map((x: Toast) => (
        <ToastItem key={x.id} toast={x} onDismiss={() => dismiss(x.id)} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss(): void }) {
  return (
    <div className={`toast toast--${toast.kind}`} role="status" data-testid={`toast-${toast.kind}`}>
      <span>{toast.msg}</span>
      {toast.action && (
        <button
          className="toast__action"
          onClick={() => {
            toast.action!.run();
            onDismiss();
          }}
        >
          {toast.action.label}
        </button>
      )}
      {/* F-11: the label was a hardcoded English "close"; the toast itself is
          translated, so the dismiss control has to follow the same language. */}
      <button className="toast__x" onClick={onDismiss} aria-label={t("common.close")} title={t("common.close")}>
        <Icon className="ico" kind="close" />
      </button>
    </div>
  );
}
