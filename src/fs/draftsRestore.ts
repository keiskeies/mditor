/**
 * R-01 (《03》§5.1) — draft restore, boot orchestration.
 *
 * Sits between the adapter (`drafts.ts`: reads and decodes) and the tab store;
 * the model (`draftModel.ts`) has already decided *which* entries are
 * restorable (`mergeOnRestore`). This file owns only the *reseeding*: turning a
 * `DraftDoc` back into a live, dirty tab, and the UX judgement calls that come
 * with it. The seeding sequence is the one 《03》 R-06 established in
 * `docs.reopenClosedTab` — open → ensure → replaceDoc → markUnsaved →
 * setDirty → setSelection — so a restored draft and a reopened tab cannot drift
 * apart in how they reseat a buffer.
 */
import { bumpTabIdSeq, nextTabId, useMode, useTabs, useUi } from "../app/stores.js";
import { useSettings } from "../app/settings.js";
import { editorSessions } from "../editor/sessions.js";
import { liveOptionsFor } from "../editor/liveConfig.js";
import { mayDrainOpens } from "../bridge/navGate.js";
import { t } from "../i18n/index.js";
import { mergeOnRestore } from "./draftModel.js";
import { loadDrafts, setCarriedDrafts, writeDraftsNow } from "./drafts.js";

/**
 * Restore the previous run's unsaved drafts after the session has come back
 * (App calls this immediately after `restoreSession`).
 *
 * Deliberately NOT gated on the `restoreSession` setting (FR-tab-04): that
 * toggle governs restoring *tabs of saved files*, and its own text says 会话;
 * an untitled draft is content that exists nowhere else. The asymmetry decides
 * it — a draft restored against the user's wish costs one 关闭所有 click, a
 * draft skipped against their need costs the text forever, and 《03》§5.1
 * (拟裁决 48) ties the feature to crash recovery, not to the toggle.
 *
 * Identities are reused where safe (see the loop), which is what lets
 * `clearDraft(id)` on save-as and the per-doc 视图模式 survive the restart.
 */
export async function restoreDrafts(): Promise<void> {
  // Same nav-gate rule as `restoreSession` (B61-2): on a page that is on its way
  // to a reload, the restored tabs would be thrown away anyway, and the
  // reloaded document runs this function itself.
  if (!mayDrainOpens()) return;
  const { docs, droppedTooBig } = await loadDrafts();
  // 《03》验收 R-01: entries the *reader* had to skip are announced even when
  // nothing else restores — the user must learn the text is gone, not wonder.
  if (droppedTooBig > 0) {
    useUi.getState().toast({ kind: "info", msg: t("toast.draftsDropped", { n: droppedTooBig }) });
  }
  const restorable = mergeOnRestore(docs, useTabs.getState().tabs);
  if (restorable.length === 0) return;

  // Reusing saved ids (which is what keeps mode/clearDraft per-doc state alive)
  // is only safe if `nextTabId` can never hand that id out again this run:
  // ids restart at `t1`, so push the counter past every id we are about to
  // re-adopt (see `bumpTabIdSeq`).
  let maxIdNum = 0;
  for (const d of restorable) {
    const m = /^t(\d+)$/.exec(d.id);
    if (m) maxIdNum = Math.max(maxIdNum, Number(m[1]));
  }
  if (maxIdNum > 0) bumpTabIdSeq(maxIdNum);

  // `openUntitled` derives the display name from `untitledCounter`; the restored
  // names come from the previous run where that counter already passed them, so
  // jump back to where it left off — a Ctrl+N right after restore must name the
  // new tab past the restored ones, not collide with them.
  let maxNameNum = 0;
  for (const d of restorable) {
    const m = /^untitled(\d*)$/.exec(d.name);
    if (m) maxNameNum = Math.max(maxNameNum, m[1] ? Number(m[1]) : 1);
  }
  if (maxNameNum > 0) {
    useTabs.setState((s) => ({ untitledCounter: Math.max(s.untitledCounter, maxNameNum + 1) }));
  }

  // FR-file-03 still owns the tab cap, but draft restore must not *evict* to
  // make room (`makeRoomForTab` would discard session-restored tabs the user
  // can still see and save): when the window is full, restore simply stops, and
  // the un-restored entries are handed to `setCarriedDrafts` so every later
  // snapshot keeps writing them until a boot with room restores them.
  const cap = useSettings.getState().settings.maxTabs;
  const priorActive = useTabs.getState().activeId;
  let restored = 0;
  let blockedByCap = false;
  const s = useSettings.getState().settings;
  for (const doc of restorable) {
    if (useTabs.getState().tabs.length >= cap) {
      blockedByCap = true;
      break;
    }
    // An id still in use at *open* time is a different buffer (a file tab the
    // session just restored, or a Ctrl+N tab created while this read was in
    // flight — `mergeOnRestore` ran against an earlier snapshot): keeping the
    // saved id would mean two tabs sharing one dirty flag, so only a fresh id
    // is safe there. Anything else keeps its saved id verbatim.
    const id = useTabs.getState().byId(doc.id) ? nextTabId() : doc.id;
    useTabs.getState().open({ id, path: null, name: doc.name, dirty: true, eol: "lf", bom: false });
    editorSessions.ensure(id, doc.text, {
      // per-doc mode by the *saved* id: the previous run stored the untitled's
      // mode under this key, so a draft left in 所见即所得 comes back in 所见即所得
      mode: useMode.getState().modeFor(id),
      live: liveOptionsFor(id),
      wordWrap: s.wordWrap,
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      fontFamily: s.fontFamily,
      lineNumbers: s.showLineNumbers,
    });
    // `ensure`/`replaceDoc` rebase `savedDoc` onto the installed text — right for
    // a load, wrong for never-saved work, which is why the same rebasing pair as
    // `reopenClosedTab` runs here and then `markUnsaved` puts the baseline back
    // to the empty document (the invariant: a restored draft is dirty).
    editorSessions.replaceDoc(id, doc.text);
    editorSessions.markUnsaved(id);
    // `open` was asked for `dirty: true` (《03》§5.1 接线); from here the flag
    // must agree with `editorSessions.isDirty` the way `reopenClosedTab` keeps
    // it. The two differ exactly on the empty-text draft (a hand-edited or
    // stale entry): its honest state is the pristine one, and every draft with
    // content — the only kind that can carry loss — restores dirty either way.
    useTabs.getState().setDirty(id, doc.text !== "");
    if (doc.sel) editorSessions.setSelection(id, doc.sel[0], doc.sel[1]);
    restored++;
  }

  // Register whatever the loop could not open (see the cap comment). From now
  // on the adapter carries those rows through every rewrite; entries the loop
  // *did* open need no registry — they live in a tab and re-derive themselves.
  setCarriedDrafts(blockedByCap ? restorable.slice(restored) : []);

  // Keep the tab the session chose active: the session's 400 ms debounce
  // recorded the user's *last focus*, which is the freshest signal of what they
  // were working on; silently handing the editor to the last restored draft on
  // every crash boot would be the surprise. The toast + tab dots present the
  // drafts; with nothing restored before (drafts-only crash → empty window) the
  // last draft stays active, which is the recovery the user wants to land on.
  if (priorActive && useTabs.getState().byId(priorActive)) useTabs.getState().setActive(priorActive);

  if (restored > 0) {
    useUi.getState().toast({ kind: "info", msg: t("toast.draftsRestored", { n: restored }) });
  }

  // Consume the file's stale rows: a rewrite recomputes the whole list from
  // live tabs, so entries that were renamed above, duplicated, or already
  // handled are gone in one pass instead of lingering to resurrect duplicates at
  // the next crash. With the cap stop, live tabs alone cannot describe the file
  // yet — but `setCarriedDrafts` above covers the gap, so the pending rewrite
  // (and every later one) preserves the blocked entries too; running it now is
  // what drops the rows the loop *did* restore under fresh ids.
  void writeDraftsNow();
}
