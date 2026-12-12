/**
 * F-13 / M10 FR-mob-01: the mobile toolbar (《02》 §6, 《01》 §5.1 MobileToolbar row).
 *
 * On mobile (`uiMode === "mobile"`) the desktop MenuBar / TabBar / statusbar are gone,
 * so this bar is the shell's *only* chrome. That makes every dead control here a
 * feature that cannot be reached at all — which is what F-13 was: the title's onClick
 * was an empty function (so multi-document work meant the file tree, i.e. only files
 * inside the opened folder, and an unsaved `untitled` buffer was stranded), the mode
 * segments were `S / 1 / 2` (nothing says which is which), and 保存 was `💾` — a colour
 * bitmap that renders from a different font on every platform and ignores the theme.
 *
 * Now: the title is the entry point to the tab Sheet (§7), the mode segments are the
 * three linear icons used elsewhere in the shell with their full names as accessible
 * names, 保存 is a stroked glyph, and the desktop-only commands that have no room
 * (查找 / 设置 / 导出 HTML) collapse into `⋯` instead of vanishing (§6 「设置/导出/查找
 * 收进 ⋯」).
 *
 * Sizes come from `mobileLayout.ts` as custom properties: the 56px bar is what
 * `--drawer-top` already assumes, and the 44px hit box is deliberately larger than the
 * 40px visual box (§6 「视觉 38–40px，实际热区 44×44」).
 */
import { useEffect, useState } from "react";
import { useIsMobile } from "../app/mobileMode";
import { useTabs, useUi, useMode } from "../app/stores";
import { t } from "../i18n";
import { commands, runCommand } from "../app/commands";
import { Icon } from "./icons.js";
import { Chord } from "./chord.js";
import { MOB_CSS_VARS, MOB_ICON_PX, tabSwitcherEnabled } from "./mobileLayout.js";
import { MobileTabSheet } from "./mobileTabSheet.js";
import { usePopupMenu } from "./popupMenu.js";

/**
 * §6 「设置/导出/查找收进 ⋯」 — the desktop chrome these normally live in is hidden.
 *
 * 《01》 §5.5 names the full row set (设置、导出 HTML、查找、切换主题); 打印 joins them
 * because the command exists and the only other entry is the preview toolbar's `⋯`,
 * which a phone in 源码 mode does not have. Row count is capped by
 * `tests/p1-popup-placement-contract.test.ts`: this menu is the one popup that can
 * never overflow, and that claim is a measurement (`rows × 44 + 56 < 360`), so a sixth
 * row has to re-argue it rather than silently extend it.
 */
const OVERFLOW_CMDS = ["view.settings", "view.exportHtml", "find.inDoc", "view.themeToggle", "view.printDoc"] as const;

export function MobileToolbar() {
  const isMobile = useIsMobile();
  const tabCount = useTabs((s) => s.tabs.length);
  const activeTab = useTabs((s) => s.tabs.find((x) => x.id === s.activeId) ?? null);
  const mode = useMode((s) => s.mode);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  // Mobile keyboard safety: tap the toolbar to move focus away from the editor
  // so the keyboard closes before the toolbar action executes.
  useEffect(() => {
    if (!isMobile) return;
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const el = document.activeElement as HTMLElement | null;
        el?.blur();
      }
    };
    document.addEventListener("keydown", onKeydown, true);
    return () => document.removeEventListener("keydown", onKeydown, true);
  }, [isMobile]);

  // The overflow menu is the fourth context popup in this app, and §5.4's keyboard contract
  // is one contract: `usePopupMenu` owns Escape, the press-outside surface, the first-row
  // focus and the arrow walk for it, exactly as for the tree's, the tab strip's and the
  // preview's. The local Escape + mousedown effects this replaces were the copy that had no
  // focus hand-back and no arrow keys in it.
  const moreMenu = usePopupMenu<HTMLButtonElement>({ open: moreOpen, close: () => setMoreOpen(false) });

  if (!isMobile) return null;

  const title = activeTab?.name ?? t("title.untitled");
  const switchable = tabSwitcherEnabled(tabCount);

  const MODES = [
    { id: "source", icon: "code", labelKey: "mob.modeSource", cmd: "view.modeSource" },
    { id: "split", icon: "columns", labelKey: "mob.modeSplit", cmd: "view.modeSplit" },
    { id: "live", icon: "eye", labelKey: "mob.modeLive", cmd: "view.modeLive" },
  ] as const;

  return (
    <>
      <div
        className="mob-toolbar"
        data-testid="mob-toolbar"
        data-drawer-open={sidebarOpen ? "true" : "false"}
        style={MOB_CSS_VARS as React.CSSProperties}
      >
        {/* Hamburger / drawer toggle */}
        <button
          type="button"
          className="mob-toolbar__btn"
          data-testid="mob-drawer-toggle"
          onClick={() => useUi.getState().toggleSidebar()}
          aria-label={t("mob.drawerToggle")}
          title={t("mob.drawerToggle")}
        >
          <Icon kind="menu" size={MOB_ICON_PX} />
        </button>

        {/* Active tab title → tab Sheet. With one tab there is nothing to switch to, so
            the entry says so (aria-disabled + inert) instead of opening an empty sheet. */}
        <button
          type="button"
          className="mob-toolbar__title"
          data-testid="mob-toolbar-title"
          onClick={() => switchable && setSheetOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={switchable && sheetOpen}
          aria-disabled={!switchable}
          aria-label={switchable ? `${title} · ${t("mob.tabs")} (${tabCount})` : title}
        >
          <span className="mob-toolbar__name">{title}</span>
          {switchable && <span className="mob-toolbar__count" data-testid="mob-tab-count">{tabCount}</span>}
          {switchable && <Icon className="mob-toolbar__caret" kind="chevron-down" size={16} />}
        </button>

        {/* Mode segments: the shell's own icons, named in full for a reader (§6
            「模式按钮 aria-label」). The 1/2/3 they replace meant nothing without
            the legend that only existed in the menu bar. */}
        <div className="mob-toolbar__modes" role="group" aria-label={t("status.modeGroup")}>
          {MODES.map((m) => {
            // 「纯文本编辑」: split/live are Markdown-only surfaces; on a plain
            // text doc they are greyed like the desktop modeswitch (FR-nav-06).
            const enabled = commands.isEnabled(m.cmd);
            return (
              <button
                key={m.id}
                type="button"
                className={`mob-toolbar__mode ${mode === m.id ? "active" : ""}`}
                data-testid={`mob-mode-${m.id}`}
                data-on={mode === m.id ? "1" : "0"}
                data-enabled={enabled ? "1" : "0"}
                disabled={!enabled}
                aria-disabled={!enabled}
                onClick={() => enabled && runCommand(m.cmd)}
                aria-label={t(m.labelKey)}
                aria-pressed={mode === m.id}
                title={t(m.labelKey)}
              >
                <Icon kind={m.icon} size={MOB_ICON_PX} />
              </button>
            );
          })}
        </div>

        {/* Save */}
        <button
          type="button"
          className="mob-toolbar__btn"
          data-testid="mob-save"
          onClick={() => runCommand("file.save")}
          aria-label={t("mob.save")}
          title={t("mob.save")}
        >
          <Icon kind="save" size={MOB_ICON_PX} />
        </button>

        {/* Overflow: 查找 / 设置 / 导出 HTML */}
        <div className="mob-toolbar__more" data-testid="mob-more-wrap">
          <button
            type="button"
            className="mob-toolbar__btn"
            data-testid="mob-more"
            ref={moreMenu.triggerRef}
            onClick={() => setMoreOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-label={t("mob.more")}
            title={t("mob.more")}
          >
            <Icon kind="dots" size={MOB_ICON_PX} />
          </button>
          {moreOpen && (
            <div
              className="mob-menu"
              role="menu"
              aria-label={t("mob.more")}
              data-testid="mob-more-menu"
              ref={moreMenu.ref}
              onKeyDown={moreMenu.onKeyDown}
            >
              {OVERFLOW_CMDS.map((id) => {
                const on = commands.isEnabled(id);
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    className="mob-menu__item"
                    // §5.4 / APG: a menu is one Tab stop, so its rows stay out of the tab
                    // sequence and the hook's arrow walk is the only way through them.
                    tabIndex={-1}
                    data-cmd={id}
                    data-enabled={on ? "1" : "0"}
                    aria-disabled={!on}
                    onClick={() => {
                      setMoreOpen(false);
                      if (on) runCommand(id);
                    }}
                  >
                    <span className="mob-menu__label">{commands.title(id)}</span>
                    <span className="mob-menu__accel">
                      <Chord command={id} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <MobileTabSheet open={sheetOpen} onClose={() => setSheetOpen(false)} />
    </>
  );
}
