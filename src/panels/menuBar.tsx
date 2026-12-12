import { useEffect, useRef, useState } from "react";
import { useUi, useTabs } from "../app/stores.js";
import { runCommand, commands } from "../app/commands.js";
import { t } from "../i18n/index.js";
import { useSettings } from "../app/settings.js";
import { MenuAccel } from "./chord.js";

interface MenuItem {
  command?: string;
  label?: string;
  /**
   * F-19: the chord in the keymap's own spelling (`Mod+S`), never a printed `Ctrl+S`.
   * `Mod` is what the dispatcher matches (`ctrlKey || metaKey`), and `MenuAccel` renders
   * appendix A's platform form from it, so the column says ⌘S on mac instead of promising
   * a chord that would do nothing there. `tests/m8-keymap.test.tsx` fails if a row here
   * promises a chord that no keymap binds.
   */
  accel?: string;
  sep?: boolean;
}

interface Menu {
  id: string;
  labelKey: string;
  items: MenuItem[];
}

export const MENUS: Menu[] = [
  {
    id: "file",
    labelKey: "menu.file",
    items: [
      { command: "file.new", accel: "Mod+N" },
      { command: "file.open", accel: "Mod+O" },
      { command: "file.openFolder", accel: "Mod+Shift+O" },
      // 《03》 R-08 · FR-file-10 「最近文件夹菜单」. The menu is a flat structure, so the
      // history is not a submenu — this row opens the 最近文件夹 picker, which names each
      // folder before anything is switched. No accel (裁决 41).
      { command: "file.openRecentFolder" },
      { sep: true },
      { command: "file.newFolder" },
      { command: "file.rename" },
      { command: "file.remove" },
      { command: "file.copyPath" },
      { command: "file.revealInFolder" },
      { command: "file.refreshTree" },
      { sep: true },
      { command: "file.save", accel: "Mod+S" },
      { command: "file.saveAs", accel: "Mod+Shift+S" },
      { command: "file.saveAll", accel: "Mod+Alt+S" },
      // 《03》 R-15: 「重新载入」 existed only as the conflict banner's answer. No
      // accel — 裁决 41 freezes 附录 A.
      { command: "file.reloadFromDisk" },
      { sep: true },
      // 《01》 F-18: the export/print commands existed but were only reachable from the
      // preview toolbar's `⋯`, which does not exist in the default 源码 mode. No accel —
      // 裁决 41 freezes 附录 A and assigns none (precedent `edit.trimTrailingWhitespace`).
      { command: "view.exportHtml" },
      { command: "view.printDoc" },
      { sep: true },
      { command: "tab.close", accel: "Mod+W" },
      // FR-tab-02: the same actions the tab right-click menu offers, so they are
      // reachable without a mouse (and through the command palette)
      { command: "tab.closeOthers" },
      { command: "tab.closeToRight" },
      { command: "tab.closeAll" },
      // 《03》 R-06: the undo for a mis-close, next to the rows that close tabs.
      // The chord is documented in 附录 A as of v1.0.42, so unlike the R-03 rows
      // above it does print an accel (裁决 41 only freezes what was there before).
      { command: "tab.reopen", accel: "Mod+Shift+T" },
      { sep: true },
      { command: "window.close", accel: "Mod+Shift+W" },
    ],
  },
  {
    id: "edit",
    labelKey: "menu.edit",
    items: [
      { command: "edit.undo", accel: "Mod+Z" },
      { command: "edit.redo", accel: "Mod+Shift+Z" },
      { sep: true },
      { command: "edit.bold", accel: "Mod+Alt+B" },
      { command: "edit.italic", accel: "Mod+Alt+I" },
      { command: "edit.link", accel: "Mod+K" },
      { command: "edit.inlineCode", accel: "Mod+Alt+C" },
      { sep: true },
      { command: "edit.toggleTask", accel: "Mod+Enter" },
      { command: "edit.heading1", accel: "Mod+1" },
      { command: "edit.heading2", accel: "Mod+2" },
      { command: "edit.heading3", accel: "Mod+3" },
      { command: "edit.heading4", accel: "Mod+4" },
      { command: "edit.heading5", accel: "Mod+5" },
      { command: "edit.heading6", accel: "Mod+6" },
      { command: "edit.paragraph", accel: "Mod+0" },
      { command: "edit.headingUp", accel: "Mod+Shift+." },
      { command: "edit.headingDown", accel: "Mod+Shift+," },
      { sep: true },
      { command: "edit.toggleComment", accel: "Mod+/" },
      { sep: true },
      { command: "edit.selectLine", accel: "Mod+L" },
      { command: "edit.selectSyntax", accel: "Mod+Shift+M" },
      { sep: true },
      { command: "edit.insertTable", accel: "Mod+Alt+T" },
      // C-10 (design doc §5.6): table alignment + row/column editing. No accels —
      // 裁决 41 freezes appendix A and this batch is menu/palette-only like
      // edit.insertImage / edit.trimTrailingWhitespace below. Grouped under the
      // 插入表格 row so the table surface is one place.
      { command: "edit.table.alignLeft" },
      { command: "edit.table.alignCenter" },
      { command: "edit.table.alignRight" },
      { command: "edit.table.insertRowAbove" },
      { command: "edit.table.insertRowBelow" },
      { command: "edit.table.insertColBefore" },
      { command: "edit.table.insertColAfter" },
      { command: "edit.table.deleteRow" },
      { command: "edit.table.deleteCol" },
      // FR-ed-11 (B63): deliberately **no accel** — appendix A freezes the chord
      // table and assigns none to this command, and m8-keymap asserts every accel
      // printed here is a real keymap chord. The precedent for an accel-less item
      // is `view.toggleMinimap` below.
      { command: "edit.trimTrailingWhitespace" },
      // 《03》 R-07: the paste path already existed; this is the same flow for anyone who
      // would rather pick the file. No accel (裁决 41).
      { command: "edit.insertImage" },
    ],
  },
  {
    id: "find",
    labelKey: "menu.find",
    items: [
      { command: "find.inDoc", accel: "Mod+F" },
      { command: "find.replace", accel: "Mod+H" },
      { command: "find.inFiles", accel: "Mod+Shift+F" },
      // 《03》 R-05: 「全局替换」 sits under its own scope, not next to
      // `find.replaceAll`. Accel-less — appendix A freezes the chord table and
      // assigns none (裁决 41). The row arms the panel's confirmation; it never
      // writes on its own.
      { command: "search.replaceAll" },
      { sep: true },
      { command: "find.next", accel: "F3" },
      { command: "find.prev", accel: "Shift+F3" },
      { sep: true },
      { command: "find.replaceOne" },
      { command: "find.replaceAll" },
    ],
  },
  {
    id: "view",
    labelKey: "menu.view",
    items: [
      { command: "view.modeSource", accel: "Mod+Alt+1" },
      { command: "view.modeSplit", accel: "Mod+Alt+2" },
      { command: "view.modeLive", accel: "Mod+Alt+3" },
      { sep: true },
      { command: "view.toggleSidebar", accel: "Mod+B" },
      { command: "view.wordWrap", accel: "Alt+Z" },
      // FR-ed-08 (B59): the minimap is a surface now, so it gets the same menu
      // treatment as the other editor-surface switches. No chord: appendix A does
      // not assign one to it, and inventing one would break the keymap contract.
      // It stays directly after 自动换行 — the two are the「正文怎么排」pair.
      { command: "view.toggleMinimap" },
      // 《03》 R-15: same treatment as 缩略图 — a live setting whose command was
      // missing, so only the preview toolbar and Settings could reach it. Accel-less
      // for the same reason (裁决 41).
      { command: "view.togglePreviewFollow" },
      // F-17: 专注模式 takes the F11 chord 《00》 FR-ui-05 itself names. 打字机模式
      // gets none — appendix A freezes the chord table and assigns none to it
      // (裁决 41, same precedent as `view.toggleMinimap` above).
      { command: "view.focusMode", accel: "F11" },
      { command: "view.typewriterMode" },
      { command: "view.zoomIn", accel: "Mod+=" },
      { command: "view.zoomOut", accel: "Mod+-" },
      { command: "view.zoomReset", accel: "Mod+Alt+0" },
      { sep: true },
      { command: "view.themeToggle" },
      { command: "view.settings" },
    ],
  },
  {
    id: "go",
    labelKey: "menu.go",
    items: [
      { command: "view.commandPalette", accel: "Mod+Shift+P" },
      { command: "view.quickOpen", accel: "Mod+P" },
      { command: "view.gotoLine", accel: "Mod+G" },
      { command: "view.gotoHeading", accel: "Mod+R" },
    ],
  },
  {
    id: "help",
    labelKey: "menu.help",
    items: [{ command: "help.about" }],
  },
];

/** The row indices the arrow-key walk visits — every non-separator row, **including the
 * unavailable ones**. Two precedents agree here, and neither is a preference:
 *
 *  - The ARIA menu pattern states it twice: 「Disabled menu items are focusable but cannot
 *    be activated」 and 「When a menu item is disabled, aria-disabled is set to true」.
 *  - 裁决 18 (《00》 FR-nav-03) already decided exactly this for the command palette —
 *    `enabled() === false` rows stay listed with `aria-disabled` because 「看不见 vs
 *    看得见但禁用，可发现性完全不同」.
 *
 * A row the walk steps over is a row a screen-reader user never hears, so they cannot
 * learn that 关闭右侧标签 exists or that it is greyed because the active tab is rightmost.
 * Native menus (Win32 skips MF_GRAYED, NSMenu skips insensitive items) do jump them, which
 * is the one place this deviates from the desktop look-alike — accepted because the
 * discoverability cost is real and the deviation costs a keyboard user nothing: the row
 * takes the ring but does not act (see the click guard). */
function itemRows(m: Menu): number[] {
  return m.items.map((it, i) => (it.command && !it.sep ? i : -1)).filter((i) => i >= 0);
}

const titleId = (menuId: string): string => `menu-title-${menuId}`;
const rowId = (menuId: string, idx: number): string => `menu-row-${menuId}-${idx}`;

export function MenuBar() {
  const openId = useUi((s) => s.menuOpen);
  const setMenuOpen = useUi((s) => s.setMenuOpen);
  const lang = useSettings((s) => s.settings.language);
  const tabCount = useTabs((s) => s.tabs.length);
  const ref = useRef<HTMLDivElement>(null);
  // Which top-level item owns the group's single Tab stop. `openId` wins while a menu
  // is open (see `stopIdx`), so this is the keyboard/pointer position when nothing is
  // open; it starts at 0 because a roving group needs an entry point before any input.
  const [stopIdx, setStopIdx] = useState(0);
  // A row to focus once the menu it belongs to is in the DOM. Deferred through state
  // because opening a menu and asking for its first row happen in the same key press,
  // and the rows do not exist until React has rendered them.
  const [wantRow, setWantRow] = useState<{ menu: string; row: number } | null>(null);

  useEffect(() => {
    void lang;
  }, [lang]);

  useEffect(() => {
    if (!openId) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openId, setMenuOpen]);

  // Focus the row some key press asked for. Runs after the commit that created it,
  // which is the whole reason this is an effect rather than a call in the handler.
  useEffect(() => {
    if (!wantRow) return;
    setWantRow(null);
    if (openId !== wantRow.menu) return; // dismissed between the request and the commit
    document.getElementById(rowId(wantRow.menu, wantRow.row))?.focus();
  }, [wantRow, openId]);

  function focusTitle(idx: number): void {
    const m = MENUS[idx];
    if (m) document.getElementById(titleId(m.id))?.focus();
  }

  /** §5.4「MenuBar 键盘」while a top-level item has focus.
   *
   * ←/→ move the *focus* when nothing is open and swap the *open menu* when something
   * is — the second half is what makes a press-and-drag across the strip unnecessary.
   * Both ends wrap: the strip is a closed ring of six headings, and the tab strip this
   * sits above already wraps, so "the last menu" is not a place worth stopping at.
   *
   * ↑/↓ open the menu and land on its first/last row — including a greyed one, because
   * a row the walk steps over is a row a screen reader never announces. Enter and Space
   * are deliberately absent: they already activate the button, and Windows leaves focus
   * on the heading in that case — ArrowDown then enters. Keeping them out of this handler
   * means one activation path (the button's own click) instead of two. */
  function onTitleKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, mi: number) {
    const m = MENUS[mi];
    if (!m) return;
    const isOpen = openId === m.id;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowLeft": {
        e.preventDefault();
        const next = (mi + (e.key === "ArrowRight" ? 1 : -1) + MENUS.length) % MENUS.length;
        setStopIdx(next);
        focusTitle(next);
        if (isOpen) setMenuOpen(MENUS[next]!.id);
        break;
      }
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        setStopIdx(mi);
        if (!isOpen) setMenuOpen(m.id);
        // The menu opens even when every row is unavailable: the greyed rows are the
        // answer to「为什么这条不能用」(裁决 18 says the same of the palette, and
        // FR-nav-06 forbids the dead affordance). `rows.length` only guards the
        // impossible case of a heading with no rows at all, which keeps the ring on the
        // heading instead of reaching for a row that was never rendered.
        const rows = itemRows(m);
        if (rows.length) setWantRow({ menu: m.id, row: e.key === "ArrowDown" ? rows[0]! : rows[rows.length - 1]! });
        break;
      }
    }
  }

  /** §5.4「MenuBar 键盘」inside an open menu.
   *
   * ↑/↓ do **not** wrap, unlike ←/→ above. A heading strip has no meaningful ends, but
   * a 17-row 文件 menu does, and teleporting from its last row to its first is how a
   * keyboard user loses their place; Windows and VS Code both stop at the ends and so
   * does this.
   *
   * Tab dismisses the menu (the row unmounts, so leaving it open would strand a floating
   * panel that no click-away listener can see — mouse dismissal cannot fire for a
   * keyboard user). Escape returns focus to the heading that opened it, per §5.4's
   * 「返回焦点」 idiom in the Settings row. */
  function onRowKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, m: Menu, ri: number) {
    const mi = MENUS.findIndex((x) => x.id === m.id);
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        const rows = itemRows(m);
        const pos = rows.indexOf(ri);
        if (pos < 0) break;
        const nextPos = e.key === "ArrowDown" ? Math.min(pos + 1, rows.length - 1) : Math.max(pos - 1, 0);
        setWantRow({ menu: m.id, row: rows[nextPos]! });
        break;
      }
      case "Home":
      case "End": {
        // APG gives Home/End to a menu precisely when the arrows do not wrap: 「If arrow
        // key wrapping is not supported, moves focus to the first item in the current menu
        // or menubar.」 Our in-menu walk clamps at the ends, so without these two keys a
        // keyboard user at row 2 of the 17-row 文件 menu is 15 presses from the bottom.
        e.preventDefault();
        const rows = itemRows(m);
        if (rows.length) setWantRow({ menu: m.id, row: e.key === "Home" ? rows[0]! : rows[rows.length - 1]! });
        break;
      }
      case "ArrowRight":
      case "ArrowLeft": {
        e.preventDefault();
        const next = (mi + (e.key === "ArrowRight" ? 1 : -1) + MENUS.length) % MENUS.length;
        const nm = MENUS[next]!;
        const rows = itemRows(nm);
        setStopIdx(next);
        setMenuOpen(nm.id);
        // APG allows either "swap the open menu" or "swap and land inside it"; landing
        // inside is what the six-heading strip needs, because ←/→ on a heading *without*
        // an open menu only moves the heading — the user would otherwise have to press ↓
        // again after every horizontal step.
        if (rows.length) setWantRow({ menu: nm.id, row: rows[0]! });
        break;
      }
      case "Escape":
        e.preventDefault();
        setMenuOpen(null);
        setWantRow(null);
        focusTitle(mi);
        break;
      case "Tab":
        // APG: Tab leaves the menu/menubar and closes every open menu. Handing focus back
        // to the heading before the default action runs is what makes "leave" mean
        // *continue from the menubar* (the next stop is the tab strip) instead of
        // restarting at the top of the document, which is what happens if the focused row
        // simply unmounts.
        setMenuOpen(null);
        setWantRow(null);
        focusTitle(mi);
        break;
    }
  }

  const active = openId;
  void tabCount; // re-render menus when tabs change so enabled() states refresh

  return (
    <div className="menubar" ref={ref} role="menubar" aria-label={t("menu.bar")} data-testid="menubar">
      {MENUS.map((m, mi) => (
        <div key={m.id} className="menubar__item-wrap" role="none">
          <button
            role="menuitem"
            id={titleId(m.id)}
            // §5.4「MenuBar」第三格点名这两个属性。haspopup says a submenu exists even
            // when it is closed (without it, a closed heading is indistinguishable from
            // a plain command); expanded is the only thing that says which one is open.
            // "menu" rather than "true" for the same reason as `preview-more` and
            // `.mob-menu` — one spelling for every popup this app opens.
            aria-haspopup="menu"
            aria-expanded={active === m.id}
            // Roving tabIndex: six headings were six Tab stops before the user reached
            // the tab strip. One stop, held by the open menu or by `stopIdx`.
            tabIndex={mi === (active ? MENUS.findIndex((x) => x.id === active) : stopIdx) ? 0 : -1}
            className={"menubar__item" + (active === m.id ? " menubar__item--open" : "")}
            onClick={() => {
              setStopIdx(mi);
              setMenuOpen(openId === m.id ? null : m.id);
            }}
            // Hover only follows an already-open menu — the desktop behaviour the
            // original `hoverId &&` condition was trying (and failing) to express: that
            // handler read a variable only ever set by itself, so it never ran and
            // press-and-drag across the strip did nothing.
            onMouseEnter={() => {
              if (openId) {
                setStopIdx(mi);
                setMenuOpen(m.id);
              }
            }}
            onKeyDown={(e) => onTitleKeyDown(e, mi)}
            data-testid={`menu-${m.id}`}
          >
            {t(m.labelKey)}
          </button>
          {active === m.id && (
            <div className="menu" role="menu" aria-labelledby={titleId(m.id)}>
              {m.items.map((it, i) =>
                it.sep ? (
                  <div key={i} className="menu__sep" role="separator" />
                ) : (
                  <button
                    key={i}
                    role="menuitem"
                    id={rowId(m.id, i)}
                    className="menu__row"
                    // aria-disabled, not the HTML attribute: an HTML-disabled button is
                    // unfocusable, so the row the user most needs an explanation for would
                    // be the one row the keyboard and screen reader skip (see `itemRows`).
                    // `tabIndex={-1}` keeps the strip's own Tab stop intact — APG says Tab
                    // leaves the menu rather than walking it, and the arrow keys own
                    // movement inside.
                    aria-disabled={it.command ? !commands.isEnabled(it.command) : true}
                    tabIndex={-1}
                    onKeyDown={(e) => onRowKeyDown(e, m, i)}
                    data-testid={it.command ? `menuitem-${it.command}` : undefined}
                    onClick={() => {
                      // The row is focusable now, so "cannot be activated" is this guard's
                      // job, not the browser's. `commands.run` re-checks `enabled()` and is
                      // the real gate; dismissing the menu is what must not happen first.
                      const cmd = it.command;
                      if (!cmd || !commands.isEnabled(cmd)) return;
                      setMenuOpen(null);
                      // §5.4「返回焦点」: this button is about to unmount, so without an
                      // explicit hand-off the focus falls to <body> and the next Tab
                      // restarts at the top of the document.
                      focusTitle(mi);
                      void runCommand(cmd);
                    }}
                  >
                    <span className="menu__label">
                      {it.label ?? (it.command ? t(commands.get(it.command)?.titleKey ?? it.command) : "")}
                    </span>
                    <MenuAccel accel={it.accel} />
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
