/**
 * F-16 空状态插画 — the one shape every 「这里什么都没有」 in the shell is drawn with
 * (《01》 §3.2 F-16 「品牌层：字标、强调色、标题规则、空状态插画」/ §7 验收「品牌字标与
 * 空状态视觉统一」; the wording of each state is §5.6's table).
 *
 * Before this there were four dialects of the same message: the file tree printed one dim
 * line, Welcome a dashed box with two dim lines, the settings body a centred three-part
 * block, and the keymap tab a fourth thing that only had a title. §5.6's writing rules now
 * live in the prop list instead of per call site:
 *
 * - **`action` is a single node, not a list** — §5.6 主行动最多 1 个, so a second primary
 *   cannot be passed at all.
 * - **The illustration contributes no text** (`aria-hidden`, and only `<path>` children):
 *   §5.8 图标与文本分离 means the picture must not repeat a caption a screen reader would
 *   then read twice, and it keeps working when the copy is translated.
 * - **The testid sits on the title alone** — §5.6 gives a state up to three strings, and a
 *   test reading the whole block's textContent could not tell them apart. That is the rule
 *   the settings body had already recorded; the other states now follow it.
 *
 * Row-shaped surfaces (the palette, quick-open, goto, the find bar's count) keep their own
 * markup: they are `<li role="presentation">` rows inside a listbox whose ARIA shape is
 * pinned by p0-aria, they have no room for a 52px picture, and §5.6 gives them no action.
 *
 * The picture is one file sheet plus one `Icon` glyph rather than a scene per state: the
 * `Icon` system is the only vocabulary in the shell that strokes in `currentColor`, so the
 * mark follows `--fg-faint` in both themes with no second asset per theme.
 */
import type { ReactNode } from "react";
import { Icon, type IconKind } from "./icons.js";

export function EmptyState({
  icon,
  title,
  titleTestId,
  desc,
  action,
}: {
  /** The noun of the empty thing: a folder, a file, a magnifier. */
  icon: IconKind;
  /** §5.6 标题 (≤12 字). `titleTestId` is put here, on the title alone. */
  title: string;
  titleTestId?: string;
  /** §5.6 说明 (≤40 字); may carry a `<Chord>`, which is why it is a node. */
  desc?: ReactNode;
  /** §5.6 主行动 — verb first, and the only one this state may have. */
  action?: ReactNode;
}) {
  return (
    <div className="emptystate" data-empty-icon={icon}>
      <span className="emptystate__art" aria-hidden>
        <svg className="emptystate__pic" viewBox="0 0 64 52" aria-hidden>
          <path d="M14.5 6.5h20l9 9v27a3 3 0 0 1-3 3h-26a3 3 0 0 1-3-3v-33a3 3 0 0 1 3-3Z" />
          <path d="M34.5 6.5v9h9" />
          <path d="M21 24h16M21 31h16M21 38h9" />
        </svg>
        <span className="emptystate__mark">
          <Icon kind={icon} size={16} />
        </span>
      </span>
      <div className="emptystate__title" data-testid={titleTestId}>
        {title}
      </div>
      {desc != null && <div className="emptystate__desc">{desc}</div>}
      {action != null && <div className="emptystate__action">{action}</div>}
    </div>
  );
}
