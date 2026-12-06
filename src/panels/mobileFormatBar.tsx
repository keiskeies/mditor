/**
 * F-23 移动端底部快速格式条 (《01》 §6.3 Phase 2 「移动端底部快速格式条（可选）」).
 *
 * On a phone there is no menu bar and no chord: 加粗/斜体/链接 live in the 编辑 menu on
 * the desktop and behind `Ctrl+Alt+B` there, so on touch they were effectively unavailable.
 * A bar of format buttons at the bottom edge — above the soft keyboard, where the thumb
 * already is — is the standard answer, and it is a second door onto the desktop 编辑 menu
 * rather than a new command set: every button runs a command the menu and the palette
 * already expose, which is what 《00》 §7.1's 「命令是唯一动作面」 requires. No command is
 * invented here, so the frozen menu/palette row census is untouched (and 裁决 41 keeps them
 * chord-free in the palette, as the doc requires of new entry points).
 *
 * Two rules decide the shape:
 *
 * 1. **No tab, no bar.** With nothing to format the row would be six inert buttons, and
 *    FR-nav-06 forbids affordances that go nowhere. Within that, each button still reads
 *    `commands.isEnabled`, so the moment between "a tab is open" and "CodeMirror has
 *    attached" shows an inert row rather than a button that silently does nothing.
 * 2. **A tap must not cost the user the selection or the keyboard.** The default `mousedown`
 *    moves focus out of CodeMirror, which on a phone dismisses the soft keyboard and leaves
 *    a DOM selection the editor no longer owns. Preventing it keeps the editor focused;
 *    `formatWith` re-focuses after its dispatch anyway, so the caret lands back where the
 *    user left it and a second tap formats the same span again.
 *
 * Sizes come from `mobileLayout.ts` like the toolbar's: same 40px visual box, same 44×44
 * hot zone, one shorter bar (48px) because this bar buys its room from the editing surface.
 */
import { useIsMobile } from "../app/mobileMode";
import { useTabs } from "../app/stores";
import { commands, runCommand } from "../app/commands";
import { t } from "../i18n";
import { Icon, type IconKind } from "./icons.js";
import { MOB_CSS_VARS, MOB_ICON_PX } from "./mobileLayout.js";

/** The 编辑 menu's inline vocabulary, in the order a thumb reaches for it. */
const FORMAT_CMDS: readonly { id: string; icon: IconKind }[] = [
  { id: "edit.heading1", icon: "heading" },
  { id: "edit.bold", icon: "bold" },
  { id: "edit.italic", icon: "italic" },
  { id: "edit.inlineCode", icon: "code" },
  { id: "edit.link", icon: "link" },
  { id: "edit.toggleTask", icon: "task" },
];

export function MobileFormatBar() {
  const isMobile = useIsMobile();
  const hasTab = useTabs((s) => s.activeId !== null);

  if (!isMobile || !hasTab) return null;

  return (
    <div
      className="mob-format"
      data-testid="mob-format-bar"
      role="toolbar"
      aria-label={t("mob.formatBar")}
      style={MOB_CSS_VARS as React.CSSProperties}
    >
      {FORMAT_CMDS.map((f) => {
        const on = commands.isEnabled(f.id);
        const label = commands.title(f.id);
        return (
          <button
            key={f.id}
            type="button"
            className="mob-format__btn"
            data-testid={`mob-format-${f.id}`}
            data-enabled={on ? "1" : "0"}
            aria-disabled={!on}
            aria-label={label}
            title={label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => on && runCommand(f.id)}
          >
            <Icon kind={f.icon} size={MOB_ICON_PX} />
          </button>
        );
      })}
    </div>
  );
}
