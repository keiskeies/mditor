/**
 * FR-search-04: global find-in-files panel (sidebar "search" tab).
 *
 * Query + flags + include/exclude globs; results grouped file -> hits; the
 * match inside each preview is highlighted by *character* offsets (Appendix C
 * contract; sliceChars keeps astral text correct). Progress, cancellation,
 * truncation and regex errors all render inline — never a toast storm.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/index.js";
import { useSearch, useUi } from "../app/stores.js";
import { useWorkspace } from "../fs/docs.js";
import { cancelGlobalSearch, openSearchHit, runGlobalSearch } from "../app/searchOps.js";
import { sliceChars } from "../search/utf16.js";
import { EmptyState } from "./EmptyState.js";
import type { SearchHit } from "../bridge/index.js";
import { PREVIEW_MAX_CHARS } from "../search/scanFiles.js";
import { Icon } from "./icons.js";

/** sliceChars has no open-ended form; previews never exceed this many chars */
const PREVIEW_MAX_SLICE = PREVIEW_MAX_CHARS + 8;

export function SearchPanel() {
  const q = useSearch((s) => s.query);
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

  const inputRef = useRef<HTMLInputElement>(null);
  const [showFilters, setShowFilters] = useState(false);

  // Ctrl+Shift+F focuses (and selects) the query box
  useEffect(() => {
    if (focusTick > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusTick]);

  const groups = useMemo(() => groupHits(results), [results]);
  const rootMissing = !useWorkspace((s) => s.rootPath);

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
            } else if (e.key === "Escape" && state === "run") {
              e.preventDefault(); // B31
              cancelGlobalSearch();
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
