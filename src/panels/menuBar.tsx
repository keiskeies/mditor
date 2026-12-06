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
      { sep: true },
      { command: "tab.close", accel: "Mod+W" },
      // FR-tab-02: the same actions the tab right-click menu offers, so they are
      // reachable without a mouse (and through the command palette)
      { command: "tab.closeOthers" },
      { command: "tab.closeToRight" },
      { command: "tab.closeAll" },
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
      // FR-ed-11 (B63): deliberately **no accel** — appendix A freezes the chord
      // table and assigns none to this command, and m8-keymap asserts every accel
      // printed here is a real keymap chord. The precedent for an accel-less item
      // is `view.toggleMinimap` below.
      { command: "edit.trimTrailingWhitespace" },
    ],
  },
  {
    id: "find",
    labelKey: "menu.find",
    items: [
      { command: "find.inDoc", accel: "Mod+F" },
      { command: "find.replace", accel: "Mod+H" },
      { command: "find.inFiles", accel: "Mod+Shift+F" },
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

export function MenuBar() {
  const openId = useUi((s) => s.menuOpen);
  const setMenuOpen = useUi((s) => s.setMenuOpen);
  const lang = useSettings((s) => s.settings.language);
  const tabCount = useTabs((s) => s.tabs.length);
  const ref = useRef<HTMLDivElement>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);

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

  const active = openId ?? hoverId;
  void tabCount; // re-render menus when tabs change so enabled() states refresh

  return (
    <div className="menubar" ref={ref} role="menubar" data-testid="menubar">
      {MENUS.map((m) => (
        <div key={m.id} className="menubar__item-wrap" data-menu={m.id}>
          <button
            role="menuitem"
            className={"menubar__item" + (active === m.id ? " menubar__item--open" : "")}
            onClick={() => setMenuOpen(openId === m.id ? null : m.id)}
            onMouseEnter={() => hoverId && setHoverId(m.id)}
            data-testid={`menu-${m.id}`}
          >
            {t(m.labelKey)}
          </button>
          {active === m.id && (
            <div className="menu" role="menu">
              {m.items.map((it, i) =>
                it.sep ? (
                  <div key={i} className="menu__sep" />
                ) : (
                  <button
                    key={i}
                    role="menuitem"
                    className="menu__row"
                    disabled={it.command ? !commands.isEnabled(it.command) : true}
                    data-testid={it.command ? `menuitem-${it.command}` : undefined}
                    onClick={() => {
                      setMenuOpen(null);
                      setHoverId(null);
                      if (it.command) void runCommand(it.command);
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
