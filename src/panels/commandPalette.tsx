import { useEffect, useMemo, useRef, useState } from "react";
import { useUi } from "../app/stores.js";
import { commands, runCommand, useRecent, type Command } from "../app/commands.js";
import { bindingsForStyle } from "../app/keymapModel.js";
import { chordFor } from "../app/welcomeLayout.js";
import { useChordPlatform } from "../app/chordPlatform.js";
import { useSettings } from "../app/settings.js";
import { t } from "../i18n/index.js";
import { fuzzyMatch } from "../fs/fuzzy.js";
import { Chord } from "./chord.js";
import { groupOfCommand, paletteGroups } from "./paletteIa.js";
import { QUICK_ROW_ID, quickActiveDescendant, quickRowId } from "./quickAria.js";
import {
  PALETTE_ACCEL_FS,
  PALETTE_GROUP_FS,
  PALETTE_GROUP_H,
  PALETTE_INPUT_H,
  PALETTE_LIST_MAX_H,
  PALETTE_MAX_ROWS,
  PALETTE_RECENT_ROWS,
  PALETTE_ROW_H,
  PALETTE_TOP_VH,
  PALETTE_WIDTH_PX,
  PALETTE_WIDTH_VW,
} from "./paletteGeometry.js";

/**
 * FR-nav-03: command palette (Ctrl+Shift+P). Quick-open/goto-line reuse the same
 * shell (M3/M7). Geometry comes from `paletteGeometry.ts` (§5.1 命令面板 row).
 *
 * 「全部命令模糊过滤 + 最近使用置顶」, and §5's 「最多 12 行内滚」 is load-bearing:
 * every registered command is a candidate, the *whole* match list is rendered, and
 * the 12-row figure is the list's own scroll viewport (PALETTE_LIST_MAX_H ==
 * rows × row height) — arrow keys scroll it. A hard render-cap would make that
 * scroll meaningless and would let a cap masquerade as a filter, so the footer
 * states the total match count instead (B58).
 *
 * FR-nav-06 (no dead affordances) applies here too: placeholder commands
 * (registered, greyed until their milestone) appear greyed and are inert on Enter,
 * exactly like the disabled menu row and the disabled settings row.
 *
 * F-20 (§5.4 命令面板增强) adds information architecture, never a filter. An empty
 * query reads as a table of contents — 「最近使用」 leading 「文件 / 编辑 / 查找 / 视图 /
 * 转到 / 帮助」 — so 66 rows are scannable without reading every label, and every row
 * prints the chord the live keymap actually binds (§5.6: never hardcode one). A typed
 * query drops the headers: they would scatter the fuzzy ranking the footer counts,
 * and 最近使用置顶 already carries through as a score bonus.
 */

/** A candidate command with its translated title and fuzzy hit positions. */
interface Match {
  c: Command;
  title: string;
  indices: number[];
}

/**
 * What the listbox renders: a category header, or a command row.
 *
 * Rows carry their own position in the row sequence (`row`) because that index — not
 * the index among rendered children — is what ↑↓, `aria-activedescendant` and
 * `rowRefs` are keyed on. With headers in between the two would drift apart by one
 * per group, which is the whole class of bug F-11's combobox wiring exists to prevent.
 */
type Line =
  | { kind: "head"; row: -1; key: string; labelKey: string }
  | ({ kind: "row"; row: number; key: string } & Match);

export function CommandPalette() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const recent = useRecent((s) => s.recent);
  const keymapStyle = useSettings((s) => s.settings.keymapStyle);
  const platform = useChordPlatform();
  const totalCommands = commands.list().length;

  useEffect(() => {
    if (kind === "cmd") {
      // F-22: a seed is the line handed over by Quick Open's `>` prefix; with none
      // this is a fresh Ctrl+Shift+P and the box must be empty.
      setQuery(useUi.getState().consumeLauncherSeed());
      setIdx(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [kind]);

  // The footer's 「{quick} 快速打开」 suffix (§5.4 「页脚提示随平台显示 ⌘/Ctrl」): the
  // chord comes from the live binding table, so the modifier spelling follows the
  // platform for free — and an unbound quick-open drops the suffix instead of
  // printing an empty key.
  const quickChord = chordFor("view.quickOpen", bindingsForStyle(keymapStyle), platform);

  const matches = useMemo(() => {
    // F-22: with the launcher prefix on the line, only what follows it is a query —
    // `>bold` must match 「加粗」, and a bare `>` must read as the grouped table of
    // contents, not as a fuzzy pattern nobody can satisfy.
    const needle = query.startsWith(">") ? query.slice(1) : query;
    const list = commands.list();
    return list
      .map((c) => {
        const title = t(c.titleKey);
        // 最近使用置顶: recents rank above every unused command and among
        // themselves most-recent-first; the query's fuzzy score stacks on top.
        const rank = recent.indexOf(c.id);
        const bonus = rank >= 0 ? 1000 - rank : 0;
        if (!needle) return { c, title, score: bonus, indices: [] as number[] };
        const m = fuzzyMatch(needle, title);
        if (!m) return null;
        return { c, title, score: m.score + bonus, indices: m.indices };
      })
      .filter((x): x is { c: (typeof list)[number]; title: string; score: number; indices: number[] } => !!x)
      .sort((a, b) => b.score - a.score);
  }, [query, recent]);

  // The rendered children. One flat sequence so ↑↓ never has to know whether the
  // palette is grouped, with each row knowing its own position in that sequence.
  //
  // F-22: a bare `>` filters nothing, so it shows the same grouped table of contents
  // as an empty box — the prefix announces *which* list, the text after it selects.
  const barePrefix = query === ">";
  const lines = useMemo<Line[]>(() => {
    const plain: Match[] = matches.map((it) => ({ c: it.c, title: it.title, indices: it.indices }));
    if (query && !barePrefix) return plain.map((m, i) => ({ kind: "row", row: i, key: m.c.id, ...m }));

    const byId = new Map(plain.map((m) => [m.c.id, m] as const));
    const inRegistry = (ids: readonly string[]) =>
      ids.map((id) => byId.get(id)).filter((x): x is Match => !!x);
    const claimed = new Set<string>();
    for (const g of paletteGroups()) for (const id of g.commands) if (byId.has(id)) claimed.add(id);
    const out: Line[] = [];
    const placed = new Set<string>();
    let row = 0;
    const push = (ms: Match[], group: string) => {
      for (const m of ms) {
        if (placed.has(m.c.id)) continue;
        placed.add(m.c.id);
        out.push({ kind: "row", row: row++, key: group + ":" + m.c.id, ...m });
      }
    };
    // 「空查询时先显示最近使用（4–6 条）」 — PALETTE_RECENT_ROWS is the frozen cap. The
    // block *moves* those rows out of their category instead of repeating them: §5.1's
    // row contract is that the empty query lists every command exactly once, and a
    // screen reader announcing 「保存文件」 twice in one listbox teaches nothing.
    const recents = plain.filter((m) => recent.indexOf(m.c.id) >= 0).slice(0, PALETTE_RECENT_ROWS);
    if (recents.length) {
      out.push({ kind: "head", row: -1, key: "head:recents", labelKey: "palette.recents" });
      push(recents, "recents");
    }
    for (const g of paletteGroups()) {
      // Members come from `groupOfCommand`, not only from the menu's own rows: five
      // commands have no menu row (search.run/cancel, tab.next/prev, view.exportHtml)
      // and they belong to a category all the same — 文件 and 查找, per paletteIa.
      const extras = plain.filter((m) => !claimed.has(m.c.id) && groupOfCommand(m.c.id) === g.id);
      const members = [...inRegistry(g.commands), ...extras];
      if (!members.some((m) => !placed.has(m.c.id))) continue; // a header with nothing to say
      out.push({ kind: "head", row: -1, key: "head:" + g.id, labelKey: g.labelKey });
      push(members, g.id);
    }
    // A command no category claimed still gets a block: FR-nav-03 forbids a palette
    // that cannot reach a command, so a missing category may cost it a header but
    // never its row.
    const orphans = plain.filter((m) => groupOfCommand(m.c.id) === undefined);
    if (orphans.length) {
      out.push({ kind: "head", row: -1, key: "head:orphan", labelKey: "palette.other" });
      push(orphans, "orphan");
    }
    return out;
  }, [matches, query, barePrefix, recent]);

  const rowCount = useMemo(() => lines.reduce((n, ln) => (ln.kind === "row" ? n + 1 : n), 0), [lines]);
  // The clamped selection. A new query shrinks the list in the same commit that leaves
  // `idx` where it was, so publishing `idx` straight to `aria-activedescendant` would
  // name an id that does not exist for one paint — a reader announces a row the listbox
  // cannot find. Everything derived (announcement, the selected mark, Enter, the scroll
  // target) reads this instead.
  const sel = rowCount > 0 ? Math.min(idx, rowCount - 1) : 0;

  useEffect(() => setIdx(0), [query]);

  // keep the selection inside the PALETTE_MAX_ROWS-row viewport (B58: arrow keys
  // used to be clamped to a 12-item render cap, so the ranked tail was unreachable)
  useEffect(() => {
    rowRefs.current[sel]?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (kind !== "cmd") return null;

  const run = (id: string) => {
    setQuickPanel(null);
    void runCommand(id);
  };

  const onEnter = () => {
    const ln = lines.find((l) => l.row === sel);
    if (ln && ln.kind === "row" && commands.isEnabled(ln.c.id)) run(ln.c.id);
  };

  // §5.1 freezes 「共 {n} 条命令」 as the anti-truncation guarantee. On an empty query
  // that reading only holds for the registry (the grouped view splits it across
  // blocks, and the mockup says 共 66 条命令); a query counts its matches.
  const total = query ? matches.length : totalCommands;

  return (
    <div
      className="quickmask"
      data-testid="cmd-palette"
      style={{ alignItems: "flex-start" }}
      onMouseDown={(e) => e.target === e.currentTarget && setQuickPanel(null)}
    >
      <div
        className="quick quick--cmd"
        // §5.1 figures as custom properties: app.css composes them
        // (`width: min(var(--pal-w), var(--pal-w-vw))`), and the test suite can
        // read them back verbatim — a literal `min()` in an inline style is
        // silently dropped by jsdom, which would make this untestable.
        style={
          {
            "--pal-top": `${PALETTE_TOP_VH}vh`,
            "--pal-w": `${PALETTE_WIDTH_PX}px`,
            "--pal-w-vw": `${PALETTE_WIDTH_VW}vw`,
          } as React.CSSProperties
        }
      >
        <input
          ref={inputRef}
          className="quick__input"
          style={{ height: PALETTE_INPUT_H }}
          placeholder={t("palette.placeholder")}
          value={query}
          onChange={(e) => {
            // F-22, the symmetric half of Quick Open's `>` rule: deleting the prefix
            // hands the whole line back to the file box. Keyed on the transition
            // (query had `>`, the new value does not) rather than on the rendered
            // value, so the two panels cannot bounce a line back and forth.
            if (query.startsWith(">") && !e.target.value.startsWith(">")) {
              useUi.getState().setLauncherSeed(query.slice(1));
              setQuickPanel("file");
              return;
            }
            setQuery(e.target.value);
          }}
          // F-11 / §5.2 QuickPanel: WAI-ARIA combobox. The list is always open while
          // the panel is up, so `aria-expanded` is constant — what carries the
          // selection is `aria-activedescendant`, which is the whole point: a screen
          // reader announces 「已选中 自动换行」 as the arrows move, without the input
          // ever losing focus (focusing each row instead would drop the caret).
          role="combobox"
          aria-label={t("cmd.commandPalette")}
          aria-expanded="true"
          aria-controls="cmd-list"
          aria-autocomplete="list"
          aria-activedescendant={quickActiveDescendant(QUICK_ROW_ID.cmd, rowCount, sel)}
          onKeyDown={(e) => {
            // consume every handled key: a command run from the palette can hand
            // focus to the editor, and the Enter's default action would then land
            // there as a typed newline (see gotoPanels for the exe repro)
            if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
            }
            if (e.key === "Escape") setQuickPanel(null);
            else if (e.key === "ArrowDown") setIdx((i) => Math.min(rowCount - 1, i + 1));
            else if (e.key === "ArrowUp") setIdx((i) => Math.max(0, i - 1));
            else if (e.key === "Enter") onEnter();
          }}
          data-testid="cmd-input"
        />
        <ul
          className="quick__list"
          id="cmd-list"
          data-testid="cmd-list"
          data-max-rows={PALETTE_MAX_ROWS}
          data-row-h={PALETTE_ROW_H}
          data-grouped={query && !barePrefix ? undefined : "1"}
          role="listbox"
          aria-label={t("quick.results.cmd")}
          // padding 0 so the viewport holds exactly PALETTE_MAX_ROWS whole rows
          style={{ maxHeight: PALETTE_LIST_MAX_H, overflowY: "auto", padding: 0 }}
        >
          {lines.map((ln) => {
            if (ln.kind === "head") {
              // Structure, not a choice: `role=presentation` on the li and no option
              // inside it, so the listbox owns every option and still sees nothing
              // selectable between them. Labels are uppercased by CSS, not by the
              // dictionary (a locale that has no case would silently lose the style).
              return (
                <li
                  key={ln.key}
                  role="presentation"
                  className="quick__group"
                  data-testid="cmd-group"
                  data-group={ln.labelKey}
                  style={{ height: PALETTE_GROUP_H, fontSize: PALETTE_GROUP_FS }}
                >
                  {t(ln.labelKey)}
                </li>
              );
            }
            const on = commands.isEnabled(ln.c.id);
            const group = groupOfCommand(ln.c.id) ?? "";
            return (
              // `role=presentation` on the wrapper: a listbox must own its options
              // directly, and a `listitem` left in between is the one structural thing
              // that silently un-wires the whole pattern (the options stop being
              // options of *this* listbox). The row markup keeps its li for CSS.
              <li
                key={ln.key}
                role="presentation"
                data-group={group}
                style={{ height: PALETTE_ROW_H }}
                onMouseEnter={() => setIdx(ln.row)}
              >
                <button
                  ref={(el) => {
                    rowRefs.current[ln.row] = el;
                  }}
                  // F-11: `role=option` overrides the native button role, which is
                  // what we want — the selection lives on the combobox input (see
                  // aria-activedescendant), so the row must not be its own tab stop.
                  // `tabIndex=-1` keeps it clickable while out of the tab order.
                  role="option"
                  id={quickRowId(QUICK_ROW_ID.cmd, ln.row)}
                  aria-selected={ln.row === sel}
                  tabIndex={-1}
                  className={"quick__row" + (ln.row === sel ? " quick__row--on" : "") + (on ? "" : " quick__row--off")}
                  style={{ height: PALETTE_ROW_H }}
                  aria-disabled={!on}
                  data-cmd={ln.c.id}
                  data-enabled={on ? "1" : "0"}
                  onClick={() => on && run(ln.c.id)}
                >
                  <span className="quick__label">
                    <Highlight text={ln.title} indices={ln.indices} />
                  </span>
                  {/* §5.4 快捷键列 — the chip *is* the current binding, so it follows
                      keymapStyle, prints ⌘ vs Ctrl by platform, and vanishes when the
                      command is unbound rather than showing a stale chord. */}
                  <span className="quick__accel" style={{ fontSize: PALETTE_ACCEL_FS }}>
                    <Chord command={ln.c.id} />
                  </span>
                </button>
              </li>
            );
          })}
          {rowCount === 0 && (
            // The listbox is role=listbox, so its only other child must not look like
            // an option; 「无匹配」 is prose, and the input already announces the empty
            // query via the total in the footer.
            <li className="quick__empty" role="presentation">
              {t("palette.noMatch")}
            </li>
          )}
          {rowCount === 0 && (
            // §5.6 「命令面板无结果」 说明. A sibling of the row above rather than more
            // text inside it: §5.6's 标题 column freezes that row's wording (≤12 字).
            <li className="quick__empty-sub" role="presentation" data-testid="cmd-no-match-hint">
              {t("palette.noMatchHint")}
            </li>
          )}
        </ul>
        <div className="quick__foot" data-testid="cmd-foot">
          <span data-testid="cmd-count">{t("palette.total", { n: total })}</span>
          <span className="quick__foot-hint">
            {t("palette.hint")}
            {quickChord ? ` · ${t("palette.hintQuick", { quick: quickChord })}` : ""}
          </span>
        </div>
      </div>
    </div>
  );
}

export function Highlight({ text, indices }: { text: string; indices: number[] }) {
  if (!indices.length) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {Array.from(text).map((ch, i) => (set.has(i) ? <b key={i} className="quick__hit">{ch}</b> : <span key={i}>{ch}</span>))}
    </>
  );
}
