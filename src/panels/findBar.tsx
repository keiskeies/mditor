/**
 * Floating find bar (M6, FR-search-01/02/03; §5.3: top-right, row 34px,
 * replace row +34px, 8px from the editor top / 18px right).
 *
 * Semantics live in the CM find field (src/editor/find/state.ts); this
 * component owns only the text in the two inputs. All navigation/replace goes
 * through findOps so menu, keymap and bar behave identically.
 *
 * B31 rule: every key the bar handles (Enter / Shift+Enter / F3 / Shift+F3 /
 * Escape) calls preventDefault() — the contract test asserts the synthetic
 * window event is consumed (dispatchEvent returns false for the handler).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/index.js";
import { useTabs } from "../app/stores.js";
import {
  closeFind,
  currentFindState,
  focusActiveMatch,
  pushFindQuery,
  replaceAllAction,
  replaceCurrent,
  setFindUiBridge,
  stepFind,
  type FindUiBridge,
} from "../app/findOps.js";
import type { FindFlags } from "../search/matchAll.js";
import { Icon } from "./icons.js";

type Flags3 = FindFlags;

export function FindBar() {
  const [open, setOpen] = useState(false);
  const [withReplace, setWithReplace] = useState(false);
  const [pattern, setPattern] = useState("");
  const [replace, setReplace] = useState("");
  const [flags, setFlags] = useState<Flags3>({ caseSensitive: false, wholeWord: false, regex: false });
  const [stats, setStats] = useState({ total: 0, activeIdx: -1, truncated: false, error: undefined as string | undefined });
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  /** bump to force a re-read after an editor-side change (nav/replace/doc) */
  const [, setTick] = useState(0);

  const readStats = useCallback(() => {
    const st = currentFindState();
    setStats({ total: st.total, activeIdx: st.activeIdx, truncated: st.truncated, error: st.error });
  }, []);

  useEffect(() => {
    const bridge: FindUiBridge = {
      onOpen(opts) {
        const st = currentFindState();
        setOpen(true);
        setWithReplace(st.withReplace || opts.withReplace);
        setPattern(st.pattern);
        setReplace(st.replace);
        setFlags(st.flags);
        readStats();
        // focus + select-all so a re-open is ready to type (Sublime behavior)
        requestAnimationFrame(() => {
          const el = opts.withReplace ? replaceRef.current : inputRef.current;
          el?.focus();
          el?.select();
        });
      },
      onClose() {
        setOpen(false);
      },
      refresh() {
        setTick((n) => n + 1);
        readStats();
      },
      syncInputs(p, r, f, wr) {
        setPattern(p);
        setReplace(r);
        setFlags(f);
        setWithReplace(wr);
        readStats();
      },
    };
    setFindUiBridge(bridge);
    return () => setFindUiBridge(null);
  }, [readStats]);

  // re-read on tab switch (per-tab field state)
  const activeId = useTabs((s) => s.activeId);
  useEffect(() => {
    readStats();
  }, [activeId, readStats]);

  // Escape while the *editor* has focus (bar input path is handled by
  // onKeyDown; that one stops propagation before reaching this listener)
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault(); // B31
        closeFind();
      }
    };
    window.addEventListener("keydown", h, false);
    return () => window.removeEventListener("keydown", h, false);
  }, [open]);

  if (!open) return null;

  const commit = (p: string, r: string, f: Flags3, wr = withReplace) => {
    setPattern(p);
    setReplace(r);
    setFlags(f);
    setWithReplace(wr);
    pushFindQuery({ pattern: p, replace: r, flags: f, withReplace: wr });
    readStats();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault(); // B31
      if (stats.total > 0 && stats.activeIdx >= 0) stepFind(e.shiftKey ? false : true);
      else focusActiveMatch(true);
      readStats();
    } else if (e.key === "Escape") {
      e.preventDefault(); // B31
      e.stopPropagation();
      closeFind();
    }
    // F3 / Shift+F3 are handled by the global keymap (capture phase,
    // INPUT_SAFE) — handled here too would double-step.
  };

  const toggleFlag = (k: keyof FindFlags) => commit(pattern, replace, { ...flags, [k]: !flags[k] });

  const countLabel = (() => {
    if (stats.error) return ".*?"; // shown via aria + red border; text below
    if (!pattern) return "";
    if (stats.total === 0) return t("find.noMatches");
    if (stats.truncated) return `${stats.activeIdx + 1}/${stats.total}+`;
    return stats.activeIdx >= 0 ? `${stats.activeIdx + 1}/${stats.total}` : `${stats.total}`;
  })();

  return (
    <div
      className={"findbar" + (withReplace ? " findbar--replace" : "")}
      data-testid="findbar"
      onKeyDown={onKeyDown}
      role="search"
    >
      <div className="findbar__row">
        <input
          ref={inputRef}
          className="findbar__input"
          data-testid="findbar-pattern"
          placeholder={t("find.placeholder")}
          value={pattern}
          spellCheck={false}
          onChange={(e) => commit(e.target.value, replace, flags)}
          aria-label={t("cmd.findInDoc")}
        />
        <span
          className={
            "findbar__count" +
            (stats.error ? " findbar__count--error" : stats.total === 0 && pattern ? " findbar__count--empty" : "")
          }
          data-testid="findbar-count"
          // §5.2 FindBar row / F-11: the count changes as the user types, without
          // focus moving, so nothing would announce it. `polite` because a search
          // count is an update, not an interruption — the alternative reads the whole
          // match list mid-keystroke.
          role="status"
          aria-live="polite"
          aria-atomic="true"
          title={stats.error ? stats.error : undefined}
        >
          {countLabel}
        </span>
        <button
          className="findbar__btn findbar__tog"
          data-testid="findbar-tog-case"
          data-on={flags.caseSensitive ? "1" : "0"}
          title={t("find.caseTitle")}
          aria-pressed={flags.caseSensitive}
          onClick={() => toggleFlag("caseSensitive")}
        >
          Aa
        </button>
        <button
          className="findbar__btn findbar__tog"
          data-testid="findbar-tog-word"
          data-on={flags.wholeWord ? "1" : "0"}
          title={t("find.wordTitle")}
          aria-pressed={flags.wholeWord}
          onClick={() => toggleFlag("wholeWord")}
        >
          \b
        </button>
        <button
          className="findbar__btn findbar__tog"
          data-testid="findbar-tog-regex"
          data-on={flags.regex ? "1" : "0"}
          title={t("find.regexTitle")}
          aria-pressed={flags.regex}
          onClick={() => toggleFlag("regex")}
        >
          .*
        </button>
        <button
          className="findbar__btn"
          data-testid="findbar-prev"
          title={t("find.prevTitle")}
          onClick={() => {
            stepFind(false);
            readStats();
          }}
        >
          ↑
        </button>
        <button
          className="findbar__btn"
          data-testid="findbar-next"
          title={t("find.nextTitle")}
          onClick={() => {
            stepFind(true);
            readStats();
          }}
        >
          ↓
        </button>
        <button
          className="findbar__btn findbar__close"
          data-testid="findbar-close"
          aria-label={t("find.closeTitle")}
          title={t("find.closeTitle")}
          onClick={() => closeFind()}
        >
          <Icon className="ico" kind="close" />
        </button>
      </div>
      {withReplace && (
        <div className="findbar__row">
          <input
            ref={replaceRef}
            className="findbar__input"
            data-testid="findbar-replace"
            placeholder={t("find.replacePlaceholder")}
            value={replace}
            spellCheck={false}
            onChange={(e) => commit(pattern, e.target.value, flags)}
            aria-label={t("cmd.replace")}
          />
          <button
            className="findbar__btn findbar__act"
            data-testid="findbar-replace-one"
            title={t("cmd.replaceOne")}
            onClick={() => {
              // commands go through findOps so the enabled-gating and the
              // toast path stay identical to the menu item
              replaceCurrent();
              readStats();
            }}
          >
            {t("cmd.replaceOne")}
          </button>
          <button
            className="findbar__btn findbar__act"
            data-testid="findbar-replace-all"
            title={t("cmd.replaceAll")}
            onClick={() => {
              replaceAllAction();
              readStats();
            }}
          >
            {t("cmd.replaceAll")}
          </button>
        </div>
      )}
    </div>
  );
}
