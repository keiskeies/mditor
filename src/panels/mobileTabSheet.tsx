/**
 * F-13 (《02》 §7 移动端 / 标签选择 Sheet).
 *
 * The mobile shell hides `.tabbar`, so before this the only way to change document on
 * a phone was the file tree — i.e. only files inside the opened folder were reachable,
 * and an unsaved `untitled` buffer was stranded. The title in the toolbar is the entry
 * point; this is what it opens.
 *
 * Two structural decisions:
 *
 *  - The row is *not* an `option` in a listbox. Each row carries its own close button,
 *    and an option may not contain focusable children (the listbox pattern puts the
 *    selection on the container's arrow keys, so a nested control is either unreachable
 *    or steals the arrows). A plain list of two buttons per row is what the finger
 *    actually does here, and 《02》 asks for exactly that split: 「README 的脏点与关闭
 *    分离，避免误触」.
 *  - Closing goes through `closeTab`/`closeOtherTabs`/`closeAllTabs` from `fs/docs`,
 *    the same guarded helpers the desktop tab bar and the context menu use, so a dirty
 *    buffer still asks 保存 / 不保存 / 取消 instead of being dropped. The sheet is a new
 *    door, not a second set of rules behind it.
 */
import { useEffect, useRef } from "react";
import { t } from "../i18n/index.js";
import { useTabs, type TabMeta } from "../app/stores.js";
import { closeAllTabs, closeOtherTabs, closeTab } from "../fs/docs.js";
import { Icon } from "./icons.js";
import { MOB_CSS_VARS } from "./mobileLayout.js";

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function MobileTabSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const sheetRef = useRef<HTMLDivElement>(null);

  // Focus enters the sheet on open and returns to the title button on close (§7
  // 「打开时焦点移入 Sheet，关闭后回到标题按钮」). Captured while the sheet is still
  // mounted: `document.activeElement` is `<body>` again the moment it unmounts.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = setTimeout(() => sheetRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus(), 0);
    return () => {
      clearTimeout(id);
      if (opener && document.contains(opener) && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const dlg = sheetRef.current;
      if (!dlg) return;
      const stops = [...dlg.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (stops.length === 0) return;
      const first = stops[0]!;
      const last = stops[stops.length - 1]!;
      const from = e.target instanceof HTMLElement ? e.target : null;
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
  }, [open, onClose]);

  if (!open) return null;

  const pick = (tab: TabMeta) => {
    useTabs.getState().setActive(tab.id);
    onClose();
  };

  return (
    <div
      className="mob-sheet-mask"
      data-testid="mob-tab-sheet-mask"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={sheetRef}
        className="mob-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("mob.tabs")}
        data-testid="mob-tab-sheet"
        style={MOB_CSS_VARS as React.CSSProperties}
      >
        <span className="mob-sheet__handle" aria-hidden />
        <div className="mob-sheet__head">
          <h2 className="mob-sheet__title">{t("mob.tabs")}</h2>
          <span className="mob-sheet__count" data-testid="mob-sheet-count">
            {tabs.length}
          </span>
          <button
            type="button"
            className="mob-sheet__x"
            data-testid="mob-sheet-close"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <Icon className="mob-sheet__ico" kind="close" size={18} />
          </button>
        </div>

        <ul className="mob-sheet__list" data-testid="mob-sheet-list">
          {tabs.map((tab) => {
            const on = tab.id === activeId;
            return (
              <li className="mob-sheet__item" key={tab.id} data-active={on ? "1" : "0"}>
                <button
                  type="button"
                  className="mob-sheet__row"
                  data-testid={`mob-sheet-row-${tab.id}`}
                  data-cmd={tab.path ?? tab.name}
                  aria-current={on ? "true" : undefined}
                  onClick={() => pick(tab)}
                >
                  <Icon className="mob-sheet__ico" kind="file" />
                  <span className="mob-sheet__name">{tab.name}</span>
                  {tab.dirty && (
                    // The dot is 《02》's mark, but a bare span is invisible to a reader —
                    // and 「which tabs still have unsaved edits」 is precisely what a
                    // 关闭全部 decision needs. `tree.dirty` is the existing wording for it.
                    <span className="mob-sheet__dirty" data-testid={`mob-sheet-dirty-${tab.id}`} role="img" aria-label={t("tree.dirty")} />
                  )}
                  {on && <Icon className="mob-sheet__ico mob-sheet__check" kind="check" />}
                </button>
                <button
                  type="button"
                  className="mob-sheet__rowx"
                  data-testid={`mob-sheet-close-${tab.id}`}
                  onClick={() => void closeTab(tab.id)}
                  aria-label={t("mob.closeTabNamed", { name: tab.name })}
                >
                  <Icon className="mob-sheet__ico" kind="close" />
                </button>
              </li>
            );
          })}
        </ul>

        <div className="mob-sheet__foot">
          <button
            type="button"
            className="mob-sheet__btn"
            data-testid="mob-sheet-close-others"
            disabled={tabs.length < 2}
            onClick={() => void (activeId && closeOtherTabs(activeId))}
          >
            {t("mob.closeOthers")}
          </button>
          <button
            type="button"
            className="mob-sheet__btn"
            data-testid="mob-sheet-close-all"
            disabled={tabs.length === 0}
            onClick={() => void closeAllTabs()}
          >
            {t("mob.closeAll")}
          </button>
        </div>
      </div>
    </div>
  );
}
