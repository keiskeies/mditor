/**
 * The one list-style quick panel: a filter input over a scrollable option list.
 *
 * Quick Open, 前往标题 and 《03》 R-08's 最近文件夹 picker are the same widget with a
 * different array behind it — same combobox ARIA (`quickAria.ts`), same four consumed
 * keys, same row markup. Before this file the contract was written out twice and each
 * copy had to be re-remembered by the next panel: `tests/m4-goto.test.tsx` enumerates the
 * panels whose keys must be preventDefault()ed (an unconsumed Enter closed the panel,
 * focused the editor and typed a newline into the user's file — proved only in the exe,
 * because jsdom runs no default action) and `tests/p0-aria.test.tsx` pins the
 * combobox/listbox/option ownership. Both now cover every list panel by covering this one.
 *
 * What stays outside on purpose: *which* rows and *what happens on pick*. The query is
 * controlled by the caller because Quick Open's `>` launcher handoff has to intercept the
 * keystroke, and 前往标题 needs the string to compute its matches.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Highlight } from "./commandPalette.js";
import { QUICK_ROW_ID, quickActiveDescendant, quickRowId } from "./quickAria.js";

/** One option row, already resolved to what it should print. */
export interface QuickPickerRow {
  /** Stable React key; also what the caller uses to identify the pick. */
  key: string;
  /** Primary label. `indices` highlight into this string, not into `secondary`. */
  label: string;
  indices?: number[];
  /** Quiet trailing column — the directory, the line number, anything that disambiguates. */
  secondary?: string;
  /** Full-value tooltip, for rows whose label is a truncatable path. */
  title?: string;
  testid: string;
  style?: CSSProperties;
}

export interface QuickPickerProps {
  /** Root class pair, e.g. `quick quick--file` (the modifier owns the row's flex). */
  className: string;
  rows: readonly QuickPickerRow[];
  query: string;
  onQueryChange(value: string): void;
  onPick(row: QuickPickerRow): void;
  /** Escape and a backdrop click: 「not now」, one rule for every list panel. */
  onClose(): void;
  placeholder: string;
  /** Accessible names: the input's (`aria-label`) and the listbox's. */
  inputLabel: string;
  listLabel: string;
  panelTestId: string;
  inputTestId: string;
  listId: string;
  /** Which `QUICK_ROW_ID` entry prefixes the option ids. */
  rowId: (typeof QUICK_ROW_ID)[keyof typeof QUICK_ROW_ID];
  emptyTestId: string;
  /** The row shown when nothing matches — already localised by the caller. */
  empty: ReactNode;
  /** Optional trailing notice row below the results (e.g. a truncated scan). */
  footer?: ReactNode;
  disabled?: boolean;
}

/** Highlight wants an array identity it can test; an unhighlighted row has none. */
const NO_INDICES: number[] = [];

export function QuickPicker(props: QuickPickerProps) {
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { rows } = props;

  useEffect(() => {
    // The caller unmounts the panel when it closes, so mounting *is* opening: focus the
    // input rather than leaving the first arrow key to a click. Timeout, not autofocus:
    // the overlay's own backdrop `onMouseDown` would otherwise land on the input last.
    const raf = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(raf);
  }, []);

  useEffect(() => setIdx(0), [props.query]);

  const pick = (row: QuickPickerRow | undefined) => {
    if (row) props.onPick(row);
  };

  return (
    <div
      className="quickmask"
      data-testid={props.panelTestId}
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div className={props.className}>
        <input
          ref={inputRef}
          className="quick__input"
          placeholder={props.placeholder}
          value={props.query}
          disabled={props.disabled}
          onChange={(e) => props.onQueryChange(e.target.value)}
          role="combobox"
          aria-label={props.inputLabel}
          aria-expanded="true"
          aria-controls={props.listId}
          aria-autocomplete="list"
          aria-activedescendant={quickActiveDescendant(props.rowId, rows.length, idx)}
          onKeyDown={(e) => {
            // Consume every key handled here: pick() hands focus to the editor, and an
            // unconsumed Enter would run its default action against the freshly focused
            // document. See the module header for what that did in the exe.
            if (e.key === "Escape" || e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
            }
            if (e.key === "Escape") props.onClose();
            else if (e.key === "ArrowDown") setIdx((i) => Math.min(rows.length - 1, i + 1));
            else if (e.key === "ArrowUp") setIdx((i) => Math.max(0, i - 1));
            else if (e.key === "Enter") pick(rows[idx]);
          }}
          data-testid={props.inputTestId}
        />
        <ul className="quick__list" id={props.listId} role="listbox" aria-label={props.listLabel}>
          {rows.map((r, i) => (
            // role=presentation so the option stays a direct child of the listbox
            <li key={r.key} role="presentation">
              <button
                role="option"
                id={quickRowId(props.rowId, i)}
                aria-selected={i === idx}
                tabIndex={-1}
                className={"quick__row" + (i === idx ? " quick__row--on" : "")}
                style={r.style}
                title={r.title}
                onMouseEnter={() => setIdx(i)}
                onClick={() => pick(r)}
                data-testid={r.testid}
              >
                <Highlight text={r.label} indices={r.indices ?? NO_INDICES} />
                {r.secondary ? <span className="quick__sub">{r.secondary}</span> : null}
              </button>
            </li>
          ))}
          {rows.length === 0 && (
            <li className="quick__empty" role="presentation" data-testid={props.emptyTestId}>
              {props.empty}
            </li>
          )}
          {props.footer}
        </ul>
      </div>
    </div>
  );
}
