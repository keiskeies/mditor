/**
 * R-01 (《03-体验优化设计文档-第二轮》§5.1, 拟裁决 48) — unsaved-draft snapshots,
 * pure model.
 *
 * What this decides: which buffers are worth persisting for crash/force-quit
 * recovery (dirty, unnamed, readable), how the envelope is encoded, and what a
 * tolerant reader accepts back. Everything here is decidable without a bridge,
 * a store or a DOM; the adapter (`drafts.ts`) owns only *when* to call and
 * *where* the bytes go — the same model/adapter split as
 * `autosaveModel.ts`/`autoSave.ts` and `blocks.ts`/`renderer.ts` (§5 preface).
 *
 * The invariant this file exists to protect (《03》§5.1 实现步骤 4): a restored
 * draft is **dirty**. Recovery is not 「替你保存」 — FR-file-05 save-as semantics
 * are unchanged, and the user still has to choose a filename. That is also why
 * `draftsOf` refuses clean tabs (nothing to recover) and why the adapter resets
 * a restored session's `savedDoc` baseline to the empty string: the buffer was
 * never saved, so any content is a change, and a restored draft must stay dirty
 * even if the user retypes it back to the same bytes.
 */
import type { TabMeta } from "../app/stores.js";

/** One recoverable untitled buffer, as it travels in `drafts.json`. */
export interface DraftDoc {
  /** tab id of the *writing* session; restored under it when still free (see `restoreDrafts`) */
  id: string;
  /** display name as the user saw it (「untitled」 or a rename) */
  name: string;
  /** buffer text, byte-for-byte (CRLF preserved; CodeMirror normalizes on its own) */
  text: string;
  /** main selection as [anchor, head], CodeMirror numbering; absent = restore default */
  sel?: [number, number];
}

/** Outcome of deciding what to persist — the adapter toasts the two drop counts. */
export interface DraftPlan {
  docs: DraftDoc[];
  /** dirty drafts over the per-doc size cap (《03》验收 R-01: 「过长，未能恢复」) */
  droppedTooBig: number;
  /** dirty drafts over the count cap — the oldest were dropped (《03》§5.1 超限保留最近 20) */
  droppedOverCap: number;
}

/**
 * Envelope schema version. 《03》§5.1 存储设计 fixes the shape at
 * `{ v: 1, at, docs: [{ id, name, text, sel? }] }`, 「与 session.json 同风格」;
 * `v: 1` also matches `Settings.v: 1` (`app/settings.ts:18`), the repo's other
 * versioned appData file. The reader accepts *only* this version (unknown v ⇒
 * empty): a newer file was written by a newer app, and guessing its schema
 * risks resurrecting garbage, so the spec's 「unknown version → empty」 is both
 * the tolerant and the safe answer.
 */
export const DRAFT_ENVELOPE_VERSION = 1;

/**
 * Per-document size cap, UTF-8 bytes. Prescribed by 《03》§5.1 存储设计 上限 row
 * (「每篇 1 MiB」); the rationale the row itself gives is 「防止 WriteAppData 被巨
 * 文档拖慢」, and the repo context is what makes 1 MiB the right magnitude:
 * every other appData file is metadata — `session.json` persists only paths
 * (`sessionSnapshot`, `session.ts:19-25`) and `settings.json` a fixed object —
 * while `drafts.json` is the first appData file that persists *content*, sent
 * as one JSON string through the bridge on every debounced tick. 1 MiB covers
 * a very large prose chapter (≥ 350k CJK / 1M latin chars) while bounding the
 * worst burst write; past it, autosave would be the right tool, but autosave
 * provably refuses untitled buffers (`autosaveModel.ts:73` 「autosave cannot
 * invent a filename」), so dropping *with a toast* (`toast.draftsDropped`) is
 * the honest failure, not a silent stall.
 */
export const DRAFT_MAX_DOC_BYTES = 1024 * 1024;

/**
 * Count cap. Prescribed by 《03》§5.1 存储设计 上限 row (「最多 20 篇；超限保留最近
 * 20 并 toast 一次」). 20 sits one-fifth below `DEFAULT_MAX_TABS = 25`
 * (`app/settings.ts:92`, FR-file-03's default): a default-sized window fully
 * filled with untitled buffers still fits its drafts entirely, and draft
 * restore can never, by itself, consume every tab slot a session restore also
 * needs (the restore-time room check in `restoreDrafts`, `draftsRestore.ts`,
 * covers the user-raised-cap case). Worst case file size is the product of the
 * two caps — 20 MiB, written at most once per `DRAFT_WRITE_DEBOUNCE_MS`.
 */
export const DRAFT_MAX_DOCS = 20;

const utf8 = new TextEncoder();

/**
 * UTF-8 byte size — the size the cap protects (what lands on disk and in the
 * JSON IPC payload), not the UTF-16 code-unit count `text.length` reports.
 * Exported because the boundary test must measure the same thing the cap does.
 */
export function draftByteSize(text: string): number {
  return utf8.encode(text).length;
}

/** Buffer text, or null when no editor session holds it (mirrors §5.1's `text !== null`). */
export type GetText = (id: string) => string | null;
/** Main selection, or null when it cannot be read (optional — snapshots work without it). */
export type GetSel = (id: string) => [number, number] | null;

/**
 * The full decision: which tabs become drafts, in tab order, plus what was
 * dropped for each of the two caps so the adapter can honour 「超限…toast 一次」
 * without re-deriving the counts from a truncated list.
 *
 * The filter is verbatim 《03》§5.1 实现步骤 1 — `path === null && dirty &&
 * text !== null`:
 * - `path === null` — saved files live on disk (and autosave, FR-set-02, owns
 *   them); snapshotting them would resurrect stale content over a newer disk
 *   file after an external edit.
 * - `dirty` — a clean empty untitled tab must not come back after restart
 *   (《03》验收: 「新建→空→重启：不出现空标签」). A *dirty* tab whose text is ""
 *   (the user deleted a restored draft entirely) is still a deliberate buffer
 *   state and persists, per the literal `text !== null` rule.
 * - `text !== null` — a tab with no editor session has nothing to serialise.
 *
 * Overflow drops from the *head* of the tab array: session restore already
 * defines "tail = most recently opened" (`App.restoreSession` trims saved
 * sessions to the tail for exactly this reason), so keeping the tail keeps the
 * newest work, matching 《03》验收「按最旧淘汰」.
 */
export function draftPlan(tabs: readonly TabMeta[], getText: GetText, getSel?: GetSel): DraftPlan {
  const candidates: { id: string; name: string; text: string }[] = [];
  for (const tab of tabs) {
    if (tab.path !== null || !tab.dirty) continue;
    const text = getText(tab.id);
    if (text === null) continue;
    candidates.push({ id: tab.id, name: tab.name, text });
  }

  let droppedTooBig = 0;
  const sized: typeof candidates = [];
  for (const c of candidates) {
    if (draftByteSize(c.text) > DRAFT_MAX_DOC_BYTES) {
      droppedTooBig++;
      continue;
    }
    sized.push(c);
  }

  let droppedOverCap = 0;
  let kept = sized;
  if (kept.length > DRAFT_MAX_DOCS) {
    droppedOverCap = kept.length - DRAFT_MAX_DOCS;
    kept = kept.slice(kept.length - DRAFT_MAX_DOCS);
  }

  const docs: DraftDoc[] = kept.map((c) => {
    const doc: DraftDoc = { id: c.id, name: c.name, text: c.text };
    const sel = normalizeSel(getSel?.(c.id), c.text.length);
    if (sel) doc.sel = sel;
    return doc;
  });
  return { docs, droppedTooBig, droppedOverCap };
}

/** The §5.1 model entry point: just the docs. Thin wrapper over `draftPlan`. */
export function draftsOf(tabs: readonly TabMeta[], getText: GetText, getSel?: GetSel): DraftDoc[] {
  return draftPlan(tabs, getText, getSel).docs;
}

/**
 * Which saved drafts may be restored: drop the ones whose id already names an
 * open *untitled* tab. An id colliding with a *pathed* tab is deliberately not
 * a collision — tab ids restart at `t1` every run, so the saved id and the
 * file tab are different buffers that merely share a recycled name; only an
 * untitled tab with the same id can be the same buffer restored twice (a
 * re-run of the restore path), and double-restoring it would duplicate content.
 * Input order (oldest → newest) is preserved.
 */
export function mergeOnRestore(saved: readonly DraftDoc[], existing: readonly TabMeta[]): DraftDoc[] {
  const openUntitled = new Set(existing.filter((t) => t.path === null).map((t) => t.id));
  return saved.filter((d) => !openUntitled.has(d.id));
}

/**
 * Serialize the envelope, `session.json`-style (`JSON.stringify(…, null, 2)` —
 * the file is small, capped, and human-inspectable on purpose: it holds the
 * user's unsaved work and must be debuggable). Key order is fixed by
 * construction so a byte-identical snapshot round-trips identically.
 */
export function encodeDrafts(docs: readonly DraftDoc[], at: number): string {
  return JSON.stringify(
    {
      v: DRAFT_ENVELOPE_VERSION,
      at,
      docs: docs.map((d) => {
        const doc: { id: string; name: string; text: string; sel?: [number, number] } = {
          id: d.id,
          name: d.name,
          text: d.text,
        };
        if (d.sel) doc.sel = [d.sel[0], d.sel[1]];
        return doc;
      }),
    },
    null,
    2,
  );
}

/** Decode outcome: restorable docs + how many were over the per-doc size cap. */
export interface DraftRestore {
  docs: DraftDoc[];
  /** entries skipped by the reader's size cap (reported as `toast.draftsDropped`) */
  droppedTooBig: number;
}

/**
 * Tolerant reader, per 《03》§5.1 实现步骤 1: malformed JSON, a non-object, an
 * unknown `v`, or a non-array `docs` all answer 「empty, never throw」 — the
 * caller cannot recover from any of them, and throwing would take down the
 * startup path for data that is already lost. Individual malformed entries are
 * skipped (a hand-edited row must not void the other drafts).
 *
 * `droppedTooBig` exists because the cap is a *reader* concern too: a file
 * written before the cap existed, or hand-edited, may carry over-size entries;
 * 《03》§5.1 存储设计 promises the user a 「过长，未能恢复」 notice, which requires
 * counting them at the boundary that skips them.
 */
export function decodeDrafts(raw: string | null | undefined): DraftRestore {
  const empty: DraftRestore = { docs: [], droppedTooBig: 0 };
  if (typeof raw !== "string" || raw === "") return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
  const env = parsed as Record<string, unknown>;
  if (env.v !== DRAFT_ENVELOPE_VERSION) return empty;
  if (!Array.isArray(env.docs)) return empty;

  const docs: DraftDoc[] = [];
  let droppedTooBig = 0;
  for (const item of env.docs) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const d = item as Record<string, unknown>;
    if (typeof d.id !== "string" || d.id === "") continue;
    if (typeof d.text !== "string") continue;
    if (draftByteSize(d.text) > DRAFT_MAX_DOC_BYTES) {
      droppedTooBig++;
      continue;
    }
    const doc: DraftDoc = {
      id: d.id,
      name: typeof d.name === "string" && d.name !== "" ? d.name : "untitled",
      text: d.text,
    };
    const sel = normalizeSel(d.sel, d.text.length);
    if (sel) doc.sel = sel;
    docs.push(doc);
  }
  // A hand-edited file over the count cap is trimmed to the newest `DRAFT_MAX_DOCS`
  // (same tail-keeps rule as `draftPlan`) rather than rejected wholesale.
  return { docs: docs.length > DRAFT_MAX_DOCS ? docs.slice(docs.length - DRAFT_MAX_DOCS) : docs, droppedTooBig };
}

/**
 * Accept only `[integer, integer]` with both parts ≥ 0, clamped into
 * `[0, docLen]`; anything else becomes undefined (= no selection to restore).
 * Clamping rather than rejecting survives the realistic corruption: a snapshot
 * taken around a buffer truncation, where the caret sits past the end.
 */
function normalizeSel(sel: unknown, docLen: number): [number, number] | undefined {
  if (!Array.isArray(sel) || sel.length !== 2) return undefined;
  const [a, h] = sel as [unknown, unknown];
  if (!Number.isInteger(a) || !Number.isInteger(h)) return undefined;
  if ((a as number) < 0 || (h as number) < 0) return undefined;
  return [Math.min(a as number, docLen), Math.min(h as number, docLen)];
}
