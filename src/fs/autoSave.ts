/**
 * M9 slice 1 — FR-set-02 `autoSave` adapter.
 *
 * Owns the two triggers the model does not: the "5s" interval and the
 * "focusout" window blur. Every *decision* is delegated to `autosaveModel.ts`,
 * so this file contains no rules about dirtiness, conflicts or untitled buffers.
 *
 * One timer for the whole app, not one per tab: autosave is about "the document
 * the user is in", and N tabs saving on independent timers would (a) multiply
 * disk writes and (b) make the write order nondeterministic. The active tab is
 * therefore the subject; background tabs keep their buffers until they become
 * active (the session file already persists them, FR-file-10).
 *
 * A tab is only ever saved through `saveTab`, which is the single write seam —
 * autosave must not grow a second writer (that is how mtime baselines and the
 * conflict banner's "our own write" dedupe would drift).
 */
import { useSettings } from "../app/settings.js";
import { useTabs } from "../app/stores.js";
import { useConflict } from "./conflict.js";
import { editorSessions } from "../editor/sessions.js";
import { saveTab } from "./docs.js";
import {
  AUTOSAVE_INTERVAL_MS,
  autosavePeriodMs,
  decideAutoSave,
  shouldSaveOnBlur,
  type AutoSaveDecision,
} from "./autosaveModel.js";

/** tabs currently being written by autosave (guards against re-entrant ticks) */
const inFlight = new Set<string>();

/** how many saves autosave performed — exposed for tests and the status readout */
let savedCount = 0;

export function autosaveSavedCount(): number {
  return savedCount;
}

export function __resetAutoSave(): void {
  inFlight.clear();
  savedCount = 0;
}

/**
 * Ask for one autosave pass. Returns the decision that was taken so callers
 * (and tests) can assert the *reason* nothing happened, not just the absence of
 * a write. `trigger` only matters for logging; the rules are shared.
 */
export async function runAutoSave(trigger: "timer" | "blur" | "manual"): Promise<AutoSaveDecision> {
  void trigger;
  const mode = useSettings.getState().settings.autoSave;
  const activeId = useTabs.getState().activeId;
  if (!activeId) return { save: false, skip: "no-session" };

  const tab = useTabs.getState().byId(activeId);
  if (!tab) return { save: false, skip: "no-session" };

  const decision = decideAutoSave({
    mode,
    dirty: tab.dirty || editorSessions.isDirty(activeId),
    hasPath: !!tab.path,
    saving: inFlight.has(activeId),
    conflicted: !!useConflict.getState().forTab(activeId),
    hasSession: editorSessions.has(activeId),
  });
  if (!decision.save) return decision;

  inFlight.add(activeId);
  try {
    const r = await saveTab(activeId);
    // A failed autosave must stay quiet in the UI (a toast every 5s would be
    // worse than the failure) but must NOT be reported as saved: the tab stays
    // dirty because `saveTab` only clears the mark on success.
    if (r.ok) savedCount++;
    return decision;
  } finally {
    inFlight.delete(activeId);
  }
}

/**
 * Install both triggers. Returns a disposer; the caller is `<App/>`'s effect.
 *
 * The interval is re-created whenever the *mode* changes rather than being a
 * fixed 5s ticker that checks the mode: "off" must not leave a timer running at
 * all (a sleeping app should not wake up every 5 seconds to decide not to save).
 */
export function installAutoSave(): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;

  const syncTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    const period = autosavePeriodMs(useSettings.getState().settings.autoSave);
    if (period === null) return;
    timer = setInterval(() => void runAutoSave("timer"), period);
  };

  const onBlur = (): void => {
    const mode = useSettings.getState().settings.autoSave;
    // `hasFocus()` right after a blur is false only when the whole window lost
    // focus; a blur that stays inside the app (dialog, settings panel) must not
    // save, so the question is asked of the document, not the event target.
    if (!shouldSaveOnBlur(mode, typeof document !== "undefined" && document.hasFocus())) return;
    void runAutoSave("blur");
  };

  syncTimer();
  const unsub = useSettings.subscribe(
    (s) => s.settings.autoSave,
    () => syncTimer(),
  );
  if (typeof window !== "undefined") window.addEventListener("blur", onBlur);

  return () => {
    if (timer !== undefined) clearInterval(timer);
    unsub();
    if (typeof window !== "undefined") window.removeEventListener("blur", onBlur);
  };
}

/** re-exported so the settings panel and the contract test cite one number */
export { AUTOSAVE_INTERVAL_MS };
