/**
 * R-01 (《03》§5.1) — draft snapshots, adapter.
 *
 * All IO lives here; the *decisions* (what is a draft, what fits under the
 * caps, what a tolerant reader accepts) are in `draftModel.ts`. The split is
 * the one 《03》§5 prescribes and `autoSave.ts`/`autosaveModel.ts` already use.
 *
 * Write failures are swallowed exactly like `session.ts:27-31` (`writeSession`
 * `.catch(() => undefined)`): a failed snapshot must never surface as an error
 * toast in the middle of editing — the *next* write retries, and the close-path
 * `flushDrafts` swallows the same way because the window is closing anyway.
 */
import { bridge } from "../bridge/index.js";
import { useTabs, useUi } from "../app/stores.js";
import { editorSessions } from "../editor/sessions.js";
import { debounce } from "../util/async.js";
import { t } from "../i18n/index.js";
import {
  DRAFT_MAX_DOCS,
  decodeDrafts,
  draftPlan,
  encodeDrafts,
  type DraftDoc,
  type DraftRestore,
} from "./draftModel.js";

/**
 * appData file name — fixed by 《03》§5.1 存储设计 落盘位置 row
 * (「`bridge().writeAppData("drafts.json")` … 无需改 Rust」), same seam
 * `session.json` uses (`session.ts:29`).
 */
const DRAFTS_FILE = "drafts.json";

/**
 * Debounce for the edit-triggered write. Prescribed by 《03》§5.1 存储设计 触发
 * row: 「编辑后 800ms 去抖 … 与 `settings.ts` 的 400ms 落盘同构」 — the 400ms it
 * cites is the settings persist debounce (`app/settings.ts`, `debounce(persist,
 * 400)`); drafts use the same *shape* (edit-debounced appData write) at 800 ms,
 * the value the spec fixes.
 */
export const DRAFT_WRITE_DEBOUNCE_MS = 800;

/** the text seam for the model: a tab with no editor session has no snapshot text. */
const getTextOrNull = (id: string): string | null =>
  editorSessions.has(id) ? editorSessions.getText(id) : null;

/**
 * The selection seam: the state is always current (mounted or not — see
 * `sessions.selection`), so background tabs snapshot a caret too.
 */
const getSelOrNull = (id: string): [number, number] | null => editorSessions.selection(id);

/**
 * All snapshot mutations run through one serialized queue. Without it, a
 * `clearDraft` rewrite and a debounced snapshot could land on `writeAppData`
 * out of order and the stale snapshot would resurrect the entry the user just
 * discarded (or vice versa). `queue` only ever holds settled-result promises,
 * so a failed write never wedges the chain.
 */
let queue: Promise<void> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * 「超限…toast 一次」(《03》§5.1 上限 row): the debounced writer would otherwise
 * re-toast on every keystroke burst while the condition holds, so each reason
 * announces once and re-arms only after the condition has actually cleared —
 * a *new* overflow is still news.
 */
let cappedToastArmed = true;
let oversizedToastArmed = true;

/**
 * Entries a boot restore could not open (the window was at FR-file-03's cap)
 * and that therefore have no live tab to re-derive them from. `snapshotNow`
 * recomputes the file from *live* tabs — that is the 「按脏态重算」 rule, and it
 * is right for every entry the user can see; for a blocked entry the live set
 * simply cannot know it exists, and the first keystroke after boot would delete
 * the user's only copy. The restore step registers exactly the entries it had
 * to skip; they ride every later rewrite until a boot with room restores them
 * (their id then names a live tab and the plan re-derives them) or a
 * `clearDraft` removes one by name.
 */
let carried: DraftDoc[] = [];

/** register the entries with no live tab (called by `restoreDrafts` after the cap stop) */
export function setCarriedDrafts(docs: readonly DraftDoc[]): void {
  carried = [...docs];
}

function toastDrops(droppedTooBig: number, droppedOverCap: number): void {
  if (droppedTooBig > 0) {
    if (oversizedToastArmed) {
      oversizedToastArmed = false;
      useUi.getState().toast({ kind: "info", msg: t("toast.draftsDropped", { n: droppedTooBig }) });
    }
  } else {
    oversizedToastArmed = true;
  }
  if (droppedOverCap > 0) {
    if (cappedToastArmed) {
      cappedToastArmed = false;
      useUi.getState().toast({ kind: "info", msg: t("toast.draftsCapped", { max: DRAFT_MAX_DOCS }) });
    }
  } else {
    cappedToastArmed = true;
  }
}

/** Recompute from live tabs and write. The 「按脏态重算」 cleanup rule is this recomputation. */
function snapshotNow(): Promise<void> {
  const { docs, droppedTooBig, droppedOverCap } = draftPlan(useTabs.getState().tabs, getTextOrNull, getSelOrNull);
  // Carry the boot-blocked entries (see `carried`): still the user's only copy,
  // so they keep their old rows at the head of the list — the single
  // 「keep the tail, drop the head」 cap then treats them like any other old
  // entry, which only costs them a slot when 20 *newer* live drafts compete
  // for it (and a visible tab is one Ctrl+S away from being safe anyway).
  // A carried id that now names a live untitled tab has been restored and
  // re-derives itself from that buffer — its stale copy goes; one naming only
  // a *pathed* tab is still a different buffer's only copy (ids recycle), so
  // it stays.
  let finalDocs = docs;
  let overCap = droppedOverCap;
  if (carried.length > 0) {
    const openUntitled = new Set(
      useTabs.getState().tabs.filter((t) => t.path === null).map((t) => t.id),
    );
    carried = carried.filter((c) => !openUntitled.has(c.id));
    const merged = [...carried, ...docs];
    if (merged.length > DRAFT_MAX_DOCS) {
      overCap = Math.max(overCap, merged.length - DRAFT_MAX_DOCS);
      finalDocs = merged.slice(merged.length - DRAFT_MAX_DOCS);
    } else {
      finalDocs = merged;
    }
  }
  toastDrops(droppedTooBig, overCap);
  return write(finalDocs);
}

function write(docs: readonly DraftDoc[]): Promise<void> {
  return bridge()
    .writeAppData(DRAFTS_FILE, encodeDrafts(docs, Date.now()))
    .catch(() => undefined);
}

/** serialized, error-swallowed write of the current draft set */
export function writeDraftsNow(): Promise<void> {
  return enqueue(snapshotNow);
}

const scheduleWrite = debounce(() => void writeDraftsNow(), DRAFT_WRITE_DEBOUNCE_MS);

/** Editor-change trigger (《03》§5.1 接线: EditorArea 文档变更回调同点). */
export function scheduleDraftWrite(): void {
  scheduleWrite();
}

/**
 * Close-path write (《03》§5.1: 「关闭窗口路径同步 flush」). Cancels the pending
 * debounce (its data is older than what we are about to snapshot), then awaits
 * a fresh write through the queue — `closeWindowFlow` awaits this *before*
 * `bridge().closeWindow()`, mirroring `persistSessionNow`'s place there.
 */
export async function flushDrafts(): Promise<void> {
  scheduleWrite.cancel();
  await writeDraftsNow();
}

/** Read + tolerant decode. Never throws; a missing/corrupt file is 「no drafts」. */
export async function loadDrafts(): Promise<DraftRestore> {
  let raw: string | null;
  try {
    raw = await bridge().readAppData(DRAFTS_FILE);
  } catch {
    raw = null;
  }
  return decodeDrafts(raw);
}

/**
 * Remove one entry (《03》§5.1 清理: save-as 成功 / 「不保存」). Implemented as
 * read-filter-rewrite (no bridge delete-appData primitive exists, and the whole
 * file is rewritten by the debounced writer anyway). An entry already absent
 * from the file — the common case for a *clean* untitled tab that was never a
 * draft — skips the rewrite so closing clean tabs never touches appData.
 */
export function clearDraft(id: string): Promise<void> {
  return enqueue(async () => {
    let raw: string | null;
    try {
      raw = await bridge().readAppData(DRAFTS_FILE);
    } catch {
      return;
    }
    const { docs } = decodeDrafts(raw);
    if (carried.some((c) => c.id === id)) carried = carried.filter((c) => c.id !== id);
    if (!docs.some((d) => d.id === id)) return;
    const kept = docs.filter((d) => d.id !== id);
    await bridge()
      .writeAppData(DRAFTS_FILE, encodeDrafts(kept, Date.now()))
      .catch(() => undefined);
  });
}

/**
 * Test seam (role of `__resetAutoSave`/`__resetSessionGate`): module-level
 * debounce timer and the once-per-condition toast flags are singletons a suite
 * must be able to neutralize between cases.
 */
export function __resetDrafts(): void {
  scheduleWrite.cancel();
  cappedToastArmed = true;
  oversizedToastArmed = true;
  carried = [];
}
