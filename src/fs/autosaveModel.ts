/**
 * M9 slice 1 — FR-set-02 `autoSave` (off / 5s / focusout).
 *
 * The whole decision is a pure function so it can be tested without a timer, a
 * store, or a DOM. The adapter (`src/fs/autoSave.ts`) owns only *when* to ask
 * and *what to do* with the answer; every rule about *whether* a save is due
 * lives here.
 *
 * Why this split matters (same reasoning as FR-ed-11's model): autosave has
 * three independent reasons to refuse — untitled buffer, clean buffer, a save
 * already in flight — and all three are invisible in a UI test that only checks
 * "the file changed". Bugs here are silent (a save that never fires) or
 * destructive (a save that fires twice and races the user's own Ctrl+S), so the
 * decision table is enumerated below and asserted case by case.
 */
import type { AutoSave } from "../app/settings.js";

/** The interval the "5s" mode actually uses. Exported: the adapter and the doc both cite it. */
export const AUTOSAVE_INTERVAL_MS = 5_000;

/**
 * Why a save was *not* attempted. Reported to the caller so it can decide
 * whether to stay quiet (clean buffer: nothing to say) or explain (untitled:
 * the user must know autosave cannot invent a filename).
 */
export type SaveSkip = "disabled" | "clean" | "untitled" | "in-flight" | "conflict" | "no-session";

export interface AutoSaveInput {
  mode: AutoSave;
  /** true when the buffer differs from what was last written (tab dot / savedDoc) */
  dirty: boolean;
  /** a real path exists; untitled buffers have none */
  hasPath: boolean;
  /** a save is already running for this tab */
  saving: boolean;
  /** FR-file-09 conflict banner is up: the disk moved under us, autosave must not win that race */
  conflicted: boolean;
  /** the editor session exists (a tab restored without a mounted editor has no buffer) */
  hasSession: boolean;
}

export interface AutoSaveDecision {
  /** should the adapter write now? */
  save: boolean;
  /** when not saving, why (undefined when saving) */
  skip?: SaveSkip;
}

/**
 * Decide whether a *timer tick* (mode "5s") or a *focus loss* (mode "focusout")
 * should trigger a write.
 *
 * The order of the guards is deliberate and is part of the contract:
 * 1. `off` — the mode itself wins over everything; a disabled autosave must not
 *    save even a dirty buffer.
 * 2. `in-flight` — checked before dirtiness because a second concurrent write
 *    to the same path is how autosave corrupts a file (atomic rename makes each
 *    write safe *individually*, not two of them interleaved).
 * 3. `conflict` — FR-file-09: the file changed on disk while dirty. Autosave
 *    overwriting that is data loss with extra steps; the banner is the only
 *    correct owner of the decision.
 * 4. `clean` — nothing to write. Not an error, not a toast: an autosave that
 *    announces itself on every tick would be noise.
 * 5. `no-session` — a tab with no buffer cannot be serialised.
 * 6. `untitled` — autosave cannot invent a filename; save-as is a user action.
 */
export function decideAutoSave(inp: AutoSaveInput): AutoSaveDecision {
  if (inp.mode === "off") return { save: false, skip: "disabled" };
  if (inp.saving) return { save: false, skip: "in-flight" };
  if (inp.conflicted) return { save: false, skip: "conflict" };
  if (!inp.dirty) return { save: false, skip: "clean" };
  if (!inp.hasSession) return { save: false, skip: "no-session" };
  if (!inp.hasPath) return { save: false, skip: "untitled" };
  return { save: true };
}

/**
 * The timer period for a mode, or `null` when no timer should run at all.
 * "focusout" is event-driven, so it owns no interval — returning a period for it
 * would mean a background tab saves on a timer the user never asked for.
 */
export function autosavePeriodMs(mode: AutoSave): number | null {
  return mode === "5s" ? AUTOSAVE_INTERVAL_MS : null;
}

/**
 * Whether a focus loss should save. Separate from `decideAutoSave` because
 * "focusout" only fires on the transition *away* from the window, and because a
 * blur that lands on the app's own dialog must not be treated as leaving the
 * document (the user is still working, just in a prompt).
 *
 * `stillInApp` is the caller's answer to "does the app still own focus?" — the
 * adapter passes `document.hasFocus()`; a hidden window (minimise) also counts as
 * leaving, which is why the parameter is not simply "focus moved to another
 * element".
 */
export function shouldSaveOnBlur(mode: AutoSave, stillInApp: boolean): boolean {
  if (mode !== "focusout") return false;
  return !stillInApp;
}
