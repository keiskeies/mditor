import { useEffect, useRef, useState } from "react";
import { useTabs, useUi } from "../app/stores.js";
import { closeTab, closeAllTabs, closeOtherTabs, closeTabsToRight } from "../fs/docs.js";
import { TAB_DRAG_TYPE } from "../editor/frEd11Model.js";
import { Icon } from "./icons.js";
import { t } from "../i18n/index.js";

/** FR-tab-01 tabbar with dirty dot, close button, middle-click close, overflow scroll.
 *
 * FR-tab-01 拖拽换序 (B63, P1): HTML5 drag-and-drop. It only reaches the page once
 * `tauri.conf.json` sets `dragDropEnabled: false` — with the default `true`, wry
 * `RegisterDragDrop`s its own IDropTarget on the native window and no `dragstart`
 * ever fires in the webview (the whole chain is documented in
 * `src/editor/dropLinks.ts`). The drag carries the private
 * `application/x-mditor-tab` type only and deliberately **no** `text/plain`: the
 * app's window-level drop handler classifies a drop by its types, and a text
 * payload would make a tab drag look like an editor content drag. Reordering goes
 * through `useTabs.reorder`, the reducer the P0 half of FR-tab-01 already tests.
 */
export function TabBar() {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const setActive = useTabs((s) => s.setActive);
  const openUntitled = useTabs((s) => s.openUntitled);
  const reorder = useTabs((s) => s.reorder);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  // FR-tab-02 right-click menu (关闭其他 / 关闭右侧 / 关闭所有). Anchored to the
  // tab that was right-clicked, so the actions target *that* tab — not whatever
  // happens to be active.
  const [ctx, setCtx] = useState<{ x: number; y: number; id: string } | null>(null);
  const anchor = ctx ? tabs.findIndex((tb) => tb.id === ctx.id) : -1;
  const menuRef = useRef<HTMLDivElement>(null);
  // FR-tab-01 拖拽换序: the id in flight and the index being hovered (the drop
  // marker). Local, not the store, because a drag released outside the strip must
  // leave the tab order untouched.
  const dragRef = useRef<string | null>(null);
  const [overIdx, setOverIdx] = useState(-1);

  // same dismissal contract as the tree context menu: Escape or a click
  // anywhere outside closes it (the menu must never trap the user)
  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setCtx(null);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setCtx(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [ctx]);

  return (
    <div className="tabbar" data-testid="tabbar">
      {/* F-11: the accessible name has to say what the button does. `title` was
          "Ctrl+B", so a screen reader announced a chord and nothing else; the chord
          now rides along *after* the function name. `aria-expanded` is the state the
          button toggles, and it is the only place that state is published. */}
      <button
        className="tabbar__hamburger"
        onClick={toggleSidebar}
        title={`${t("cmd.toggleSidebar")} · Ctrl+B`}
        aria-label={t("cmd.toggleSidebar")}
        aria-expanded={sidebarOpen}
        data-testid="sidebar-toggle"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
          <path d="M1 2h14M1 8h14M1 14h14" stroke="currentColor" strokeWidth="1.4" fill="none" />
        </svg>
      </button>
      <div className="tabbar__strip" role="tablist">
        {tabs.map((tab, idx) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            className={
              "tab" +
              (tab.id === activeId ? " tab--active" : "") +
              (overIdx === idx && dragRef.current && dragRef.current !== tab.id ? " tab--droptarget" : "")
            }
            draggable
            onDragStart={(e) => {
              dragRef.current = tab.id;
              setOverIdx(idx);
              // `move`, not `copy`: the tab is relocated, not duplicated. Only the
              // private type goes on the transfer (see the component doc above).
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
            }}
            onDragOver={(e) => {
              if (!dragRef.current) return; // an external (file) drag is not ours
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setOverIdx(idx);
            }}
            onDrop={(e) => {
              const id = dragRef.current;
              if (!id) return; // a file drop belongs to the window-level handler
              e.preventDefault();
              // the drop index is the *insertion* index, which is exactly what
              // `reorder` computes by splice-out-then-splice-in
              const from = tabs.findIndex((tb) => tb.id === id);
              if (from >= 0 && from !== idx) reorder(from, idx);
              dragRef.current = null;
              setOverIdx(-1);
            }}
            onDragEnd={() => {
              dragRef.current = null;
              setOverIdx(-1);
            }}
            onClick={() => setActive(tab.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY, id: tab.id });
            }}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                void closeTab(tab.id);
              }
            }}
            data-testid={`tab-${tab.id}`}
          >
            <span className={"tab__dot" + (tab.dirty ? " tab__dot--dirty" : "")} />
            <span className="tab__name">{tab.name}</span>
            <button
              className="tab__close"
              aria-label={t("cmd.closeTab")}
              // F-21 / §5.4 「图标按钮 aria-label+tooltip」: the button is icon-only, so
              // the hover text has to carry the same name a screen reader gets.
              title={t("cmd.closeTab")}
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(tab.id);
              }}
              data-testid={`tab-close-${tab.id}`}
            >
              <Icon className="ico" kind="close" />
            </button>
          </div>
        ))}
        <button className="tabbar__new" onClick={() => openUntitled()} title={t("cmd.newFile")} data-testid="tab-new">
          +
        </button>
      </div>
      {ctx && (
        <div
          className="ctxmenu ctxmenu--tabs"
          ref={menuRef}
          style={{ left: Math.min(ctx.x, window.innerWidth - 220), top: ctx.y }}
          data-testid="tab-ctxmenu"
          role="menu"
        >
          <CtxRow
            labelKey="cmd.closeTab"
            data="ctx-tab-close"
            onClose={() => setCtx(null)}
            onClick={() => void closeTab(ctx.id)}
          />
          <CtxRow
            labelKey="cmd.closeOtherTabs"
            data="ctx-tab-close-others"
            disabled={tabs.length < 2}
            onClose={() => setCtx(null)}
            onClick={() => void closeOtherTabs(ctx.id)}
          />
          <CtxRow
            labelKey="cmd.closeTabsRight"
            data="ctx-tab-close-right"
            disabled={anchor < 0 || anchor >= tabs.length - 1}
            onClose={() => setCtx(null)}
            onClick={() => void closeTabsToRight(ctx.id)}
          />
          <div className="menu__sep" />
          <CtxRow
            labelKey="cmd.closeAllTabs"
            data="ctx-tab-close-all"
            onClose={() => setCtx(null)}
            onClick={() => void closeAllTabs()}
          />
        </div>
      )}
    </div>
  );
}

function CtxRow({
  labelKey,
  onClick,
  onClose,
  disabled,
  data,
}: {
  labelKey: string;
  onClick(): void;
  onClose(): void;
  disabled?: boolean;
  data: string;
}) {
  return (
    <button
      role="menuitem"
      className="menu__row"
      disabled={disabled}
      data-testid={data}
      onClick={() => {
        onClose();
        onClick();
      }}
    >
      <span className="menu__label">{t(labelKey)}</span>
    </button>
  );
}
