/**
 * FR-nav-04/05: Go to Line (Ctrl+G) and Go to Heading (Ctrl+R).
 *
 * Why this file exists: `view.gotoLine` / `view.gotoHeading` were registered in
 * M1 and the menu bar has advertised them ever since, but they only flipped
 * `ui.quickPanel` to `"line"` / `"heading"` — kinds no component rendered, so the
 * menu item closed the menu and *nothing at all happened* (`commands.run`
 * swallows unknown behaviour by design, §7.1). Found in the M4 exe smoke.
 *
 * Both pickers reuse the `.quick` shell so every overlay panel shares one look and one
 * keyboard model. 前往标题 is a `QuickPicker` (shared combobox ARIA and consumed keys);
 * 前往行号 is not — it has no result list, and a combobox that names no listbox would be a
 * lie (`tests/p0-aria.test.tsx` pins that it claims none).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useOutline, useTabs, useUi } from "../app/stores.js";
import { gotoHeadingItem } from "../app/goto.js";
import { editorSessions } from "../editor/sessions.js";
import { t } from "../i18n/index.js";
import { fuzzyMatch } from "../fs/fuzzy.js";
import { QUICK_ROW_ID } from "./quickAria.js";
import { QuickPicker, type QuickPickerRow } from "./quickPicker.js";

/**
 * Cap on the rendered rows: well past what the 360px list can show, so the panel scrolls
 * instead of hiding matches behind a short cap, while a pathological 10k-heading document
 * cannot make every keystroke rebuild thousands of rows.
 */
const MAX_ROWS = 50;

export function GotoLine() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const tabId = useTabs((s) => s.activeId);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const open = kind === "line";

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  if (!open) return null;

  // line count comes from the session's *state* (getText), not the view: the
  // panel can open a tick before/without an attached EditorView, and the hint
  // must not claim "no document" while a tab is plainly open.
  const docText = tabId ? editorSessions.getText(tabId) : "";
  const lineCount = docText ? docText.split("\n").length : 0;

  const jump = (raw: string): void => {
    setQuickPanel(null);
    if (!tabId) return;
    // Sublime's goto-line also accepts `:col`; we ignore the column instead of
    // refusing the whole input.
    const n = Number.parseInt(raw.split(":")[0]!.trim(), 10);
    if (!Number.isFinite(n)) return;
    const clamped = Math.min(Math.max(1, n), lineCount || 1);
    editorSessions.withView(tabId, (view) => {
      const l = view.state.doc.line(clamped);
      view.dispatch({ selection: { anchor: l.from }, scrollIntoView: true });
      view.focus();
    });
  };

  return (
    <div
      className="quickmask"
      data-testid="goto-line"
      onMouseDown={(e) => e.target === e.currentTarget && setQuickPanel(null)}
    >
      <div className="quick quick--line">
        <input
          ref={inputRef}
          className="quick__input"
          placeholder={t("quick.linePlaceholder")}
          value={query}
          inputMode="numeric"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Every key the panel handles must be preventDefault()ed. Without
            // it the keypress's *default action* still runs after we hand focus
            // back to the editor, and in the exe that meant Enter in goto-line
            // inserted a blank line at the caret — content corruption found only
            // by driving the real browser (jsdom fires no default action, so no
            // test could see it).
            if (e.key === "Escape" || e.key === "Enter") e.preventDefault();
            if (e.key === "Escape") setQuickPanel(null);
            else if (e.key === "Enter") jump(query);
          }}
          data-testid="goto-line-input"
        />
        <div className="quick__hint" data-testid="goto-line-hint">
          {lineCount ? t("quick.lineHint", { n: String(lineCount) }) : t("quick.noDoc")}
        </div>
      </div>
    </div>
  );
}

export function GotoHeading() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const items = useOutline((s) => s.items);
  const [query, setQuery] = useState("");
  const open = kind === "heading";

  // The panel unmounts when it closes, so the query has to be cleared here rather than by
  // a mount effect: this component stays mounted the whole session.
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const hits = useMemo(() => {
    if (!query) return items.slice(0, MAX_ROWS).map((h) => ({ h, indices: [] as number[] }));
    return items
      .map((h) => {
        const m = fuzzyMatch(query, h.text);
        return m ? { h, indices: m.indices, score: m.score } : null;
      })
      .filter((x): x is { h: (typeof items)[number]; indices: number[]; score: number } => !!x)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_ROWS);
  }, [items, query]);

  if (!open) return null;

  const rows: QuickPickerRow[] = hits.map((r) => ({
    key: r.h.anchorId,
    label: r.h.text,
    indices: r.indices,
    secondary: `L${r.h.line}`,
    testid: `goto-heading-row-${r.h.anchorId}`,
    // 14 is `.quick__row`'s own horizontal padding, so level 1 lines up with every other
    // quick panel; 12 per level is the same step the file tree and the outline use.
    style: { paddingLeft: 14 + (r.h.level - 1) * 12 },
  }));

  return (
    <QuickPicker
      className="quick quick--heading"
      rows={rows}
      query={query}
      onQueryChange={setQuery}
      onClose={() => setQuickPanel(null)}
      onPick={(row) => {
        const hit = hits.find((x) => x.h.anchorId === row.key);
        setQuickPanel(null);
        if (hit) gotoHeadingItem({ anchorId: hit.h.anchorId, line: hit.h.line });
      }}
      placeholder={t("quick.headingPlaceholder")}
      inputLabel={t("cmd.gotoHeading")}
      listLabel={t("quick.results.heading")}
      panelTestId="goto-heading"
      inputTestId="goto-heading-input"
      listId="goto-heading-list"
      rowId={QUICK_ROW_ID.heading}
      emptyTestId="goto-heading-empty"
      empty={items.length ? t("quick.headingEmpty") : t("quick.noHeadings")}
    />
  );
}
