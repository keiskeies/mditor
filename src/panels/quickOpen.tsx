/**
 * FR-file-14: Quick Open (Ctrl+P). Same visual shell as the command palette,
 * backed by the workspace scan index in fs/quickOpen.ts.
 *
 * F-22 统一启动器 (《01》 §6.3): this box is the file half of one launcher. Typing
 * `>` hands the line to the command list (`>` is the only mode switch, so no chord
 * and no second panel are needed — 附录 A stays frozen); deleting it hands the line
 * back. The line itself travels through `useUi.launcherSeed`, which each side reads
 * exactly once: an empty seed means the panel was opened by its own chord, and must
 * open empty rather than resurrecting a dead query.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useUi } from "../app/stores.js";
import { useWorkspace } from "../fs/docs.js";
import { useQuick, openQuickItem, searchItems, type QuickItem } from "../fs/quickOpen.js";
import { t } from "../i18n/index.js";
import { displayPath } from "../fs/pathUtil.js";
import { Highlight } from "./commandPalette.js";
import { QUICK_ROW_ID, quickActiveDescendant, quickRowId } from "./quickAria.js";

type Hit = { item: QuickItem; match: { score: number; indices: number[] } };
const NO_HITS: Hit[] = [];

export function QuickOpen() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const rootPath = useWorkspace((s) => s.rootPath);
  const items = useQuick((s) => s.items);
  const loading = useQuick((s) => s.loading);
  const truncated = useQuick((s) => s.truncated);
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const loadedFor = useRef<{ root: string | null; rev: number } | null>(null);

  useEffect(() => {
    if (kind !== "file") return;
    // A seed means the palette handed this line back (the `>` was deleted); with no
    // seed this is a fresh Ctrl+P and the box must be empty.
    setQuery(useUi.getState().consumeLauncherSeed());
    setIdx(0);
    const rev = useQuick.getState().scanRev;
    if (!loadedFor.current || loadedFor.current.root !== rootPath || loadedFor.current.rev !== rev) {
      loadedFor.current = { root: rootPath, rev };
      if (rootPath) void useQuick.getState().load(rootPath);
    }
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [kind, rootPath]);

  const results = useMemo<Hit[]>(() => (rootPath ? searchItems(items, query, 40) : NO_HITS), [rootPath, query, items]);

  useEffect(() => setIdx(0), [query]);

  if (kind !== "file") return null;

  const pick = (it: QuickItem) => {
    setQuickPanel(null);
    void openQuickItem(it);
  };

  return (
    <div
      className="quickmask"
      data-testid="quick-open"
      onMouseDown={(e) => e.target === e.currentTarget && setQuickPanel(null)}
    >
      <div className="quick quick--file">
        <input
          ref={inputRef}
          className="quick__input"
          placeholder={rootPath ? t("quick.filePlaceholder") : t("quick.fileHintRoot")}
          value={query}
          disabled={!rootPath}
          onChange={(e) => {
            // F-22: `>` is the launcher's mode switch — the line, prefix included,
            // travels to the command list so Backspace there can reverse the switch.
            // Deliberately key-driven, not an effect on the rendered value: a
            // content-driven rule makes a literal `>` query bounce forever.
            const v = e.target.value;
            if (v.startsWith(">")) {
              useUi.getState().setLauncherSeed(v);
              setQuickPanel("cmd");
              return;
            }
            setQuery(v);
          }}
          // F-11 / §5.2: same combobox contract as the command palette (see quickAria.ts)
          role="combobox"
          aria-label={t("cmd.quickOpen")}
          aria-expanded="true"
          aria-controls="quick-open-list"
          aria-autocomplete="list"
          aria-activedescendant={quickActiveDescendant(QUICK_ROW_ID.file, results.length, idx)}
          onKeyDown={(e) => {
            // consume every handled key (same default-action contract as the goto
            // panels: pick() hands focus to the editor, so an unconsumed Enter
            // would type a newline into the freshly opened document)
            if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
            }
            if (e.key === "Escape") setQuickPanel(null);
            else if (e.key === "ArrowDown") setIdx((i) => Math.min(results.length - 1, i + 1));
            else if (e.key === "ArrowUp") setIdx((i) => Math.max(0, i - 1));
            else if (e.key === "Enter") {
              const r = results[idx];
              if (r) pick(r.item);
            }
          }}
          data-testid="quick-open-input"
        />
        <ul className="quick__list" id="quick-open-list" role="listbox" aria-label={t("quick.results.file")}>
          {results.map((r, i) => (
            // role=presentation so the option stays a direct child of the listbox
            <li key={r.item.abs} role="presentation">
              <button
                role="option"
                id={quickRowId(QUICK_ROW_ID.file, i)}
                aria-selected={i === idx}
                tabIndex={-1}
                className={"quick__row" + (i === idx ? " quick__row--on" : "")}
                onMouseEnter={() => setIdx(i)}
                onClick={() => pick(r.item)}
                data-testid={`quick-open-row-${r.item.rel}`}
              >
                <Highlight text={r.item.rel} indices={r.match.indices} />
                <span className="quick__sub">{displayPath(r.item.abs, 46)}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && (
            <li className="quick__empty" role="presentation" data-testid="quick-open-empty">
              {loading ? "…" : rootPath ? t("quick.fileEmpty") : t("quick.fileHintRoot")}
            </li>
          )}
          {truncated && results.length > 0 && (
            <li className="quick__empty" role="presentation">
              {t("tree.truncated")}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
