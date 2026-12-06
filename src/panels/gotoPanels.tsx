/**
 * FR-nav-04/05: Go to Line (Ctrl+G) and Go to Heading (Ctrl+R).
 *
 * Why this file exists: `view.gotoLine` / `view.gotoHeading` were registered in
 * M1 and the menu bar has advertised them ever since, but they only flipped
 * `ui.quickPanel` to `"line"` / `"heading"` — kinds no component rendered, so the
 * menu item closed the menu and *nothing at all happened* (`commands.run`
 * swallows unknown behaviour by design, §7.1). Found in the M4 exe smoke.
 *
 * Both pickers reuse the `.quick` shell so all four overlay panels share one
 * look and one keyboard model.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useOutline, useTabs, useUi } from "../app/stores.js";
import { gotoHeadingItem } from "../app/goto.js";
import { editorSessions } from "../editor/sessions.js";
import { t } from "../i18n/index.js";
import { fuzzyMatch } from "../fs/fuzzy.js";
import { Highlight } from "./commandPalette.js";
import { QUICK_ROW_ID, quickActiveDescendant, quickRowId } from "./quickAria.js";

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
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const open = kind === "heading";

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIdx(0);
    setTimeout(() => inputRef.current?.focus(), 0);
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

  useEffect(() => setIdx(0), [query]);

  if (!open) return null;

  const pick = (anchorId: string, line: number): void => {
    setQuickPanel(null);
    gotoHeadingItem({ anchorId, line });
  };

  return (
    <div
      className="quickmask"
      data-testid="goto-heading"
      onMouseDown={(e) => e.target === e.currentTarget && setQuickPanel(null)}
    >
      <div className="quick quick--heading">
        <input
          ref={inputRef}
          className="quick__input"
          placeholder={t("quick.headingPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // F-11 / §5.2: same combobox contract as the command palette (see quickAria.ts)
          role="combobox"
          aria-label={t("cmd.gotoHeading")}
          aria-expanded="true"
          aria-controls="goto-heading-list"
          aria-autocomplete="list"
          aria-activedescendant={quickActiveDescendant(QUICK_ROW_ID.heading, hits.length, idx)}
          onKeyDown={(e) => {
            // same default-action contract as goto-line; pick() focuses the
            // editor, so an unconsumed Enter would type a newline into the doc
            if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
            }
            if (e.key === "Escape") setQuickPanel(null);
            else if (e.key === "ArrowDown") setIdx((i) => Math.min(hits.length - 1, i + 1));
            else if (e.key === "ArrowUp") setIdx((i) => Math.max(0, i - 1));
            else if (e.key === "Enter") {
              const h = hits[idx];
              if (h) pick(h.h.anchorId, h.h.line);
            }
          }}
          data-testid="goto-heading-input"
        />
        <ul className="quick__list" id="goto-heading-list" role="listbox" aria-label={t("quick.results.heading")}>
          {hits.map((r, i) => (
            // role=presentation so the option stays a direct child of the listbox
            <li key={r.h.anchorId} role="presentation">
              <button
                role="option"
                id={quickRowId(QUICK_ROW_ID.heading, i)}
                aria-selected={i === idx}
                tabIndex={-1}
                className={"quick__row" + (i === idx ? " quick__row--on" : "")}
                style={{ paddingLeft: 14 + (r.h.level - 1) * 12 }}
                onMouseEnter={() => setIdx(i)}
                onClick={() => pick(r.h.anchorId, r.h.line)}
                data-testid={`goto-heading-row-${r.h.anchorId}`}
              >
                <Highlight text={r.h.text} indices={r.indices} />
                <span className="quick__sub">L{r.h.line}</span>
              </button>
            </li>
          ))}
          {hits.length === 0 && (
            <li className="quick__empty" role="presentation" data-testid="goto-heading-empty">
              {items.length ? t("quick.headingEmpty") : t("quick.noHeadings")}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
