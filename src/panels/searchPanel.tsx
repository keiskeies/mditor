/**
 * FR-search-04: global find-in-files panel (sidebar "search" tab).
 *
 * Query + flags + include/exclude globs; results grouped file -> hits; the
 * match inside each preview is highlighted by *character* offsets (Appendix C
 * contract; sliceChars keeps astral text correct). Progress, cancellation,
 * truncation and regex errors all render inline — never a toast storm.
 *
 * 《03》 R-05 adds the replace row and the 「全局替换」 command. The confirmation is
 * an in-panel two-step (the settings 「恢复默认」 precedent) rather than
 * `bridge().confirm`, for one reason: the dialog takes a title and a string, and
 * a destructive bulk write whose preview is "will touch 12 files" is exactly the
 * case where the *names* are the point. The same two-step also re-plans from the
 * live store on confirm, so a search that was re-run between the click and the
 * answer cannot be executed against a stale plan.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/index.js";
import { useSearch, useUi } from "../app/stores.js";
import { useWorkspace } from "../fs/docs.js";
import { basename } from "../fs/pathUtil.js";
import {
  cancelGlobalSearch,
  openSearchHit,
  runGlobalSearch,
  takeReplaceArm,
} from "../app/searchOps.js";
import { sliceChars } from "../search/utf16.js";
import { EmptyState } from "./EmptyState.js";
import type { SearchHit } from "../bridge/index.js";
import { PREVIEW_MAX_CHARS } from "../search/scanFiles.js";
import { REPLACE_CAP, type PlanSkip, type ReplacePlan, type SkipReason } from "../search/replacePlan.js";
import {
  canReplaceAll,
  executeReplaceAll,
  planFromCurrentSearch,
  type ReplaceOutcome,
} from "../search/applyReplace.js";
import { Icon } from "./icons.js";

/** sliceChars has no open-ended form; previews never exceed this many chars */
const PREVIEW_MAX_SLICE = PREVIEW_MAX_CHARS + 8;

/**
 * How many skipped files the confirmation names before collapsing the rest into
 * a count. The panel column is ~320px and a skip line is one row; four is what
 * fits above the buttons without pushing 「全部替换」 below the fold — the question
 * must stay answerable without scrolling (《01》 §5.2 「确认不得躲起来」).
 */
const SKIP_LIST_MAX = 4;

export function SearchPanel() {
  const q = useSearch((s) => s.query);
  const replaceWith = useSearch((s) => s.replace);
  const include = useSearch((s) => s.include);
  const exclude = useSearch((s) => s.exclude);
  const flags = useSearch((s) => s.flags);
  const state = useSearch((s) => s.state);
  const results = useSearch((s) => s.results);
  const filesScanned = useSearch((s) => s.filesScanned);
  const truncated = useSearch((s) => s.truncated);
  const cancelled = useSearch((s) => s.cancelled);
  const error = useSearch((s) => s.error);
  const focusTick = useUi((s) => s.searchFocusTick);
  const armTick = useUi((s) => s.replaceArmTick);

  const inputRef = useRef<HTMLInputElement>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [confirm, setConfirm] = useState<ReplacePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ReplaceOutcome | null>(null);
  const busyRef = useRef(false);

  /**
   * Arm the two-step. Re-planned from the live store here rather than reused from
   * an earlier click, so a search that was re-run between the click and this call
   * cannot be confirmed against a plan that no longer describes the results.
   */
  const askReplace = useCallback(() => {
    if (busyRef.current) return; // a write in flight answers for both invocations
    setOutcome(null);
    const p = planFromCurrentSearch();
    if (!p) return;
    if (p.error) {
      useUi.getState().toast({ kind: "error", msg: t("search.invalidRegex") });
      return;
    }
    if (!p.apply.length) {
      // Every hit is in a guarded file. Saying 「nothing to replace」 would be the
      // same lie the trim command's 「干净」 was: the work is blocked, not absent.
      useUi.getState().toast({ kind: "warn", msg: t("search.replaceSkipped", { n: p.skipped.length }) });
      setOutcome(emptyOutcome(p.skipped));
      return;
    }
    setConfirm(p);
  }, []);

  // Ctrl+Shift+F focuses (and selects) the query box
  useEffect(() => {
    if (focusTick > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusTick]);

  // The command bus armed the confirmation (menu row / palette). The intent is
  // consumed whether or not it produces a question — a latch left set would
  // re-ask on the next mount of an unrelated sidebar tab.
  useEffect(() => {
    if (armTick === 0) return;
    if (!takeReplaceArm()) return;
    askReplace();
  }, [armTick, askReplace]);

  const groups = useMemo(() => groupHits(results), [results]);
  const rootMissing = !useWorkspace((s) => s.rootPath);
  // The button and the `search.replaceAll` command ask the same function, because
  // a button that lights up for something the menu refuses (or vice versa) is the
  // FR-nav-06 bug in the other direction. It also settles a query question: `"  "`
  // is a legitimate search — for two spaces — so the gate is "has a query", never
  // "has a non-blank one". Called during render, and reactive through the `state` /
  // `results` / `q` / `rootPath` subscriptions above, which are its whole input set.
  const canReplace = canReplaceAll();

  const runReplace = async () => {
    if (!confirm || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const r = await executeReplaceAll(confirm);
      setOutcome(r);
      setConfirm(null);
      if (r.failed) {
        // A write failure is the rule-6 stop: files before it *are* changed. Only
        // naming the error would leave the user to discover the half-done state,
        // so a run that wrote anything says how much of it landed.
        useUi.getState().toast({
          kind: "error",
          msg: r.written.length
            ? t("search.replacePartial", { f: r.written.length, n: r.total, e: 1 })
            : t("search.replaceFailed", { msg: r.failed.error }),
        });
      } else if (r.written.length) {
        useUi.getState().toast({
          kind: "success",
          msg: t("search.replaceDone", { f: r.written.length, n: r.total }),
        });
      } else {
        useUi.getState().toast({ kind: "info", msg: t("search.replaceNothing") });
      }
      // The document behind an open hit changed under the editor; the results
      // list still shows the *old* preview lines, so it re-runs rather than
      // leaving a list that no longer matches its own files.
      if (r.written.length) void runGlobalSearch();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="searchpanel" data-testid="search-panel">
      <div className="searchpanel__bar">
        <input
          ref={inputRef}
          className="searchpanel__input"
          data-testid="search-input"
          placeholder={t("search.runPlaceholder")}
          value={q}
          spellCheck={false}
          onChange={(e) => useSearch.getState().setInputs({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault(); // B31
              void runGlobalSearch();
            } else if (e.key === "Escape") {
              if (confirm) {
                e.preventDefault();
                setConfirm(null); // Esc answers the open question, never the search
              } else if (state === "run") {
                e.preventDefault(); // B31
                cancelGlobalSearch();
              }
            }
          }}
        />
        <button
          className="searchpanel__tog"
          data-testid="search-tog-case"
          data-on={flags.caseSensitive ? "1" : "0"}
          title={t("find.caseTitle")}
          onClick={() => useSearch.getState().setInputs({ flags: { ...flags, caseSensitive: !flags.caseSensitive } })}
        >
          Aa
        </button>
        <button
          className="searchpanel__tog"
          data-testid="search-tog-word"
          data-on={flags.wholeWord ? "1" : "0"}
          title={t("find.wordTitle")}
          onClick={() => useSearch.getState().setInputs({ flags: { ...flags, wholeWord: !flags.wholeWord } })}
        >
          \b
        </button>
        <button
          className="searchpanel__tog"
          data-testid="search-tog-regex"
          data-on={flags.regex ? "1" : "0"}
          title={t("find.regexTitle")}
          onClick={() => useSearch.getState().setInputs({ flags: { ...flags, regex: !flags.regex } })}
        >
          .*
        </button>
        <button
          className="searchpanel__tog"
          data-testid="search-toggle-filters"
          data-on={showFilters ? "1" : "0"}
          aria-label={t("search.showFilters")}
          title={t("search.showFilters")}
          onClick={() => setShowFilters((v) => !v)}
        >
          <Icon className="ico" kind="dots" />
        </button>
      </div>
      {/* 《03》 R-05: the replace row shares the query's flag buttons — the flags
          decide the *match*, and a second set would let the two disagree. */}
      <div className="searchpanel__bar searchpanel__bar--replace">
        <input
          className="searchpanel__input searchpanel__input--replace"
          data-testid="search-replace-input"
          placeholder={t("search.replacePlaceholder")}
          value={replaceWith}
          spellCheck={false}
          onChange={(e) => useSearch.getState().setInputs({ replace: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape" && confirm) {
              e.preventDefault();
              setConfirm(null);
            }
          }}
        />
        <button
          className="searchpanel__btn"
          data-testid="search-replace-all"
          onClick={askReplace}
          aria-disabled={!canReplace || busy || undefined}
          title={flags.regex ? t("search.replaceRegexHelp") : undefined}
        >
          {/* 「全部替换」 is the spec's own button label (§5.5 目标态), which is
              already in the catalog as `cmd.replaceAll`. Reusing it beats a second
              key with the same value; the command's palette title is the broader
              「全局替换」 so the two replace-alls stay one keystroke apart. */}
          {t("cmd.replaceAll")}
        </button>
      </div>
      {confirm && (
        <div className="searchpanel__confirm" data-testid="search-replace-confirm" role="group" aria-label={t("search.replaceConfirmTitle")}>
          <div className="searchpanel__confirm-head">
            <span data-testid="search-replace-summary">
              {t("search.replaceSummary", { f: confirm.apply.length, n: confirm.total })}
            </span>
            {confirm.skipped.length > 0 && (
              <span data-testid="search-replace-skipped">
                {t("search.replaceSkipped", { n: confirm.skipped.length })}
              </span>
            )}
          </div>
          <ul className="searchpanel__confirm-list">
            {confirm.skipped.slice(0, SKIP_LIST_MAX).map((s) => (
              <li key={s.path} data-skip={s.reason} title={s.path}>
                {basename(s.path)} — {t(skipKey(s.reason))}
              </li>
            ))}
            {confirm.skipped.length > SKIP_LIST_MAX && (
              <li>{t("search.replaceSkipped", { n: confirm.skipped.length - SKIP_LIST_MAX })}</li>
            )}
          </ul>
          <div className="searchpanel__confirm-acts">
            <button
              type="button"
              className="searchpanel__btn searchpanel__btn--quiet"
              data-testid="search-replace-no"
              onClick={() => setConfirm(null)}
            >
              {t("search.cancel")}
            </button>
            <button
              type="button"
              className="searchpanel__btn searchpanel__btn--danger"
              data-testid="search-replace-yes"
              onClick={() => void runReplace()}
              aria-disabled={busy || undefined}
            >
              {t("cmd.replaceAll")}
            </button>
          </div>
        </div>
      )}
      {outcome && !confirm && (outcome.skipped.length > 0 || outcome.stale.length > 0 || outcome.unreachable.length > 0 || outcome.failed !== null || outcome.truncated) && (
        <div className="searchpanel__status" data-testid="search-replace-report">
          {outcome.skipped.length > 0 && (
            <span data-testid="search-replace-skipped-report">
              {t("search.replaceSkipped", { n: outcome.skipped.length })}
            </span>
          )}
          {outcome.stale.length > 0 && (
            <span data-testid="search-replace-stale">
              {outcome.stale.length} · {t("search.skipStale")}
            </span>
          )}
          {outcome.unreachable.length > 0 && (
            <span>{outcome.unreachable.length} · {t("search.skipUnreachable")}</span>
          )}
          {/* The toast is transient; this line is not. The error text and the count
              it cost stay until the next search or replace. */}
          {outcome.failed && (
            <span className="searchpanel__error" data-testid="search-replace-failed">
              {t("search.replaceFailed", { msg: outcome.failed.error })}
            </span>
          )}
          {outcome.notReached.length > 0 && (
            <span className="searchpanel__error">{t("search.replaceNotReached", { n: outcome.notReached.length })}</span>
          )}
          {outcome.truncated && <span>{t("search.replaceTruncated", { n: REPLACE_CAP })}</span>}
        </div>
      )}
      {showFilters && (
        <>
          <input
            className="searchpanel__input searchpanel__filter"
            data-testid="search-include"
            placeholder={t("search.includePlaceholder")}
            value={include}
            spellCheck={false}
            onChange={(e) => useSearch.getState().setInputs({ include: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runGlobalSearch();
              }
            }}
          />
          <input
            className="searchpanel__input searchpanel__filter"
            data-testid="search-exclude"
            placeholder={t("search.excludePlaceholder")}
            value={exclude}
            spellCheck={false}
            onChange={(e) => useSearch.getState().setInputs({ exclude: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runGlobalSearch();
              }
            }}
          />
        </>
      )}

      <div className="searchpanel__status" data-testid="search-status">
        {state === "run" && (
          <>
            <span>{t("search.scanning", { f: filesScanned })}</span>
            <button className="searchpanel__act" data-testid="search-cancel" onClick={cancelGlobalSearch}>
              {t("search.cancel")}
            </button>
          </>
        )}
        {state === "done" && !error && (results.length > 0 || cancelled) && (
          // §5.6 gives 「没有找到匹配内容」 to the panel body below, so the status line stays
          // quiet instead of saying the same thing twice (the F-09 complaint in miniature).
          <span data-testid="search-summary">
            {results.length
              ? t("search.resultsIn", { n: results.length, f: groups.length })
              : t("search.cancelled")}
            {results.length && cancelled ? ` · ${t("search.cancelled")}` : ""}
          </span>
        )}
        {truncated && <span data-testid="search-truncated">{t("search.truncated", { n: results.length })}</span>}
        {error && (
          <span className="searchpanel__error" data-testid="search-error">
            {flags.regex ? t("search.invalidRegex") : error}
          </span>
        )}
      </div>

      {rootMissing && state !== "run" && (
        <EmptyState
          icon="folder"
          title={t("search.noRoot")}
          titleTestId="search-no-root"
        />
      )}

      <div className="searchpanel__results" data-testid="search-results">
        {!rootMissing && state === "done" && !error && !cancelled && results.length === 0 && (
          // A cancelled search is not "nothing matched" — its status line says 已取消, so
          // the body stays silent rather than blaming the user's query.
          <EmptyState
            icon="file"
            title={t("search.noResults")}
            titleTestId="search-no-results"
            desc={t("search.noResults.desc")}
            action={
              <button
                type="button"
                className="searchpanel__act"
                data-testid="search-clear-filters"
                onClick={() => {
                  useSearch.getState().setInputs({ include: "", exclude: "", flags: { ...flags, caseSensitive: false, wholeWord: false } });
                  void runGlobalSearch();
                }}
              >
                {t("search.clearFilters")}
              </button>
            }
          />
        )}
        {groups.map((g, gi) => (
          <div key={g.file} className="searchfile" data-file={g.file}>
            <div className="searchfile__head" title={g.file} data-testid={`search-file-${gi}`}>
              {g.file}
              <span className="searchfile__n">{g.hits.length}</span>
            </div>
            {g.hits.map((h, i) => (
              <button
                key={`${h.line}:${h.col}:${i}`}
                className="searchhit"
                data-testid={`search-hit-${gi}-${h.line}-${h.col}`}
                onClick={() => void openSearchHit(h)}
              >
                <span className="searchhit__ln">{h.line}</span>
                <span className="searchhit__line">
                  {renderPreview(h)}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Char-space slicing (Appendix C offsets are code points). */
function renderPreview(h: SearchHit) {
  const before = sliceChars(h.preview, 0, h.matchStart);
  const hit = sliceChars(h.preview, h.matchStart, h.matchStart + h.matchLen);
  const after = sliceChars(h.preview, h.matchStart + h.matchLen, PREVIEW_MAX_SLICE);
  return (
    <>
      <span>{before}</span>
      <mark className="searchhit__mark">{hit}</mark>
      <span>{after}</span>
    </>
  );
}

interface FileGroup {
  file: string;
  hits: SearchHit[];
}

/** The skip reason translated to the one i18n key that phrases it as a clause. */
function skipKey(reason: SkipReason): string {
  return reason === "dirty"
    ? "search.skipDirty"
    : reason === "conflict"
      ? "search.skipConflict"
      : "search.skipUnreachable";
}

/**
 * An outcome with nothing written. Used when the planner refused *every* file:
 * the report row still has to exist so the 「N 个文件已跳过」 count stays visible
 * after the toast disappears (裁决 50 rule 7 — a refusal is reported, not flashed).
 */
function emptyOutcome(skipped: PlanSkip[]): ReplaceOutcome {
  return { written: [], skipped, stale: [], unreachable: [], failed: null, notReached: [], total: 0, truncated: false };
}

/** stable grouping: first-seen file order, then first-seen hit order */
function groupHits(hits: SearchHit[]): FileGroup[] {
  const map = new Map<string, FileGroup>();
  const order: FileGroup[] = [];
  for (const h of hits) {
    let g = map.get(h.file);
    if (!g) {
      g = { file: h.file, hits: [] };
      map.set(h.file, g);
      order.push(g);
    }
    g.hits.push(h);
  }
  return order;
}
