import { useEffect, useRef, useState } from "react";
import { useTabs, useUi } from "../app/stores.js";
import { closeTab, closeAllTabs, closeOtherTabs, closeTabsToRight } from "../fs/docs.js";
import { TAB_DRAG_TYPE } from "../editor/frEd11Model.js";
import { Icon } from "./icons.js";
import { usePopupMenu } from "./popupMenu.js";
import { useCursorPopupPosition } from "./popupPlacement.js";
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
 *
 * §5.4「TabItem」adds the keyboard contract to the same widget: `role=tab` plus
 * 方向键, a close button named 「关闭 {文件名}」, and the overflow row whose 90/200 px
 * bounds the strip scrolls inside. `onTabKeyDown` below is the roving group
 * (selection and focus move together, as in settings.tsx), and the effect above it
 * keeps the active tab inside that scroll window however it was activated.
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
  // §5.4: the right-click menu is a named `role="menu"` that takes focus, walks with the
  // arrows and hands focus back to the tab it was opened from (panels/popupMenu.ts). The
  // owner is resolved by id rather than captured, because 「关闭标签」 on the anchor removes
  // the very element focus would otherwise be returned to.
  const tabMenu = usePopupMenu({
    open: !!ctx,
    close: () => setCtx(null),
    owner: () => (ctx ? document.getElementById(`tab-btn-${ctx.id}`) : null),
  });
  // §5.4's other half: the menu has to stay in the window it was opened in. The right-click
  // row of a tab strip sitting at the top of the screen is fine vertically, but the strip is at
  // the *right* of nothing — a right-click near its end used to hang a 210px menu off the
  // window's right edge, clamped only on the left.
  const tabMenuStyle = useCursorPopupPosition(tabMenu.ref, {
    open: !!ctx,
    x: ctx?.x ?? 0,
    y: ctx?.y ?? 0,
  });
  // FR-tab-01 拖拽换序: the id in flight and the index being hovered (the drop
  // marker). Local, not the store, because a drag released outside the strip must
  // leave the tab order untouched.
  const dragRef = useRef<string | null>(null);
  const [overIdx, setOverIdx] = useState(-1);

  // §5.4「TabItem overflow」: per-tab min 90 / max 200 px means the strip scrolls
  // horizontally, so a tab can be active and off-screen at the same time. Every
  // path that changes the active tab lands here — arrow key, click, middle-click
  // and the close fallback — which is why this is an effect on `activeId` rather
  // than a call inside the key handler. `nearest` keeps a fully-visible tab from
  // jumping to an edge.
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(`tab-btn-${activeId}`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs]);

  /** §5.4「TabItem 键盘方向键」on a roving tablist: the arrows move *selection*,
   * and selection and focus stay together (settings.tsx's `settings__tabs` is the
   * in-repo precedent for the whole pattern).
   *
   * The handler sits on the tab element, not on the strip, for one concrete reason:
   * the strip also contains `.tabbar__new`, which is a button rather than a tab, so
   * a strip-level handler would have to work out which element the key came from —
   * whereas here "the focused tab" is literal, and `idx` is that tab's index.
   *
   * Delete closes the focused tab. The key is collision-checked, not assumed:
   * `src/app/keymap.ts` binds no Delete chord and 《00》附录 A's frozen table has no
   * entry for it, and 裁决 41 only restricts new *accelerators* for global commands
   * — this is a widget-scoped key on the focused tab, the same shape as the tree's
   * Delete-to-remove. It routes through the guarded `closeTab`, so FR-file-08's
   * 保存/不保存/取消 prompt cannot be bypassed by the keyboard. */
  function onTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>, idx: number) {
    if (ctx) return; // the context menu owns the keys while it is open
    const self = tabs[idx];
    if (!self) return;
    const go = (next: number) => {
      const target = tabs[(next + tabs.length) % tabs.length]!;
      setActive(target.id);
      // focus follows the selection: this is a roving group, so the key that moved
      // the selection has to move the caret too, or the next press would arrive
      // still on the old tab (or on nothing, once the old tab is gone).
      document.getElementById(`tab-btn-${target.id}`)?.focus();
    };
    switch (e.key) {
      case "ArrowRight":
        e.preventDefault();
        go(idx + 1);
        break;
      case "ArrowLeft":
        e.preventDefault();
        go(idx - 1);
        break;
      case "Home":
        e.preventDefault();
        go(0);
        break;
      case "End":
        e.preventDefault();
        go(tabs.length - 1);
        break;
      case "Delete": {
        e.preventDefault();
        void closeTab(self.id).then(() => {
          // The close reducer already chose the survivor; follow it. On a 取消 answer
          // (or a failed save) `activeId` is unchanged, so focus returns to the tab
          // the user was standing on.
          document.getElementById(`tab-btn-${useTabs.getState().activeId ?? self.id}`)?.focus();
        });
        break;
      }
    }
  }

  // Escape, click-away, the arrow walk and the focus hand-off all live in `usePopupMenu`.
  // (There used to be a local Escape + outside-click effect here — the third copy of that
  // contract in this codebase, and the copy that had no focus hand-back in it.)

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
            id={`tab-btn-${tab.id}`}
            aria-selected={tab.id === activeId}
            // §5.4「TabItem 键盘方向键」roving tabIndex: the whole strip is one tab
            // stop, occupied by the selected tab (settings.tsx idiom). Without the
            // `-1`, Tab would step through every open document before reaching the
            // editor; without the `0`, a roving group has no way in at all.
            tabIndex={tab.id === activeId ? 0 : -1}
            // The name is truncated by max-width, so the hover text carries the full
            // name plus the path — the same information the status bar path shows.
            title={tab.path ? `${tab.name} — ${tab.path}` : tab.name}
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
            onKeyDown={(e) => onTabKeyDown(e, idx)}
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
              // §5.4「TabItem」关闭按钮名称「关闭 {文件名}」: tabbing through six
              // identical「关闭标签页」buttons, a screen reader cannot tell which
              // document is about to close. Same key the mobile sheet already uses
              // for the same row, so the two surfaces cannot drift in wording.
              aria-label={t("mob.closeTabNamed", { name: tab.name })}
              // F-21 / §5.4 「图标按钮 aria-label+tooltip」: the button is icon-only, so
              // the hover text has to carry the same name a screen reader gets.
              title={t("mob.closeTabNamed", { name: tab.name })}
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
          className="ctxmenu"
          ref={tabMenu.ref}
          style={tabMenuStyle}
          data-testid="tab-ctxmenu"
          role="menu"
          aria-label={t("ctx.tabMenu")}
          onKeyDown={tabMenu.onKeyDown}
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
            off={tabs.length < 2}
            onClose={() => setCtx(null)}
            onClick={() => void closeOtherTabs(ctx.id)}
          />
          <CtxRow
            labelKey="cmd.closeTabsRight"
            data="ctx-tab-close-right"
            off={anchor < 0 || anchor >= tabs.length - 1}
            onClose={() => setCtx(null)}
            onClick={() => void closeTabsToRight(ctx.id)}
          />
          <div className="menu__sep" role="separator" />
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

/**
 * Same `aria-disabled` rule as `CtxItem` in sidebar.tsx, and for the same reason: 「关闭右侧
 * 标签」 on the rightmost tab is the row that tells you there is nothing to the right, so it
 * has to stay in the walk and in the accessibility tree. `disabled` deleted it from both.
 * The row is also why `onClose` runs *after* the guard — an unavailable row must not dismiss
 * the menu that is explaining itself.
 */
function CtxRow({
  labelKey,
  onClick,
  onClose,
  off,
  data,
}: {
  labelKey: string;
  onClick(): void;
  onClose(): void;
  off?: boolean;
  data: string;
}) {
  return (
    <button
      role="menuitem"
      className="menu__row"
      aria-disabled={off || undefined}
      tabIndex={-1}
      data-testid={data}
      onClick={() => {
        if (off) return;
        onClose();
        onClick();
      }}
    >
      <span className="menu__label">{t(labelKey)}</span>
    </button>
  );
}
