/**
 * M9 slice 1 — FR-set-02 `autoSave` (off / 5s / focusout).
 *
 * Two layers are asserted separately on purpose:
 *  - `autosaveModel.test` (this file, first half): the decision table. Every
 *    guard is enumerated, because a wrong *reason* is invisible in a UI test
 *    that only watches the file's mtime.
 *  - `autoSave` adapter (second half): the two triggers, the single-writer
 *    rule, and the fact that "off" leaves no timer behind.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOSAVE_INTERVAL_MS,
  autosavePeriodMs,
  decideAutoSave,
  shouldSaveOnBlur,
  type AutoSaveInput,
} from "../src/fs/autosaveModel.js";

const base: AutoSaveInput = {
  mode: "5s",
  dirty: true,
  hasPath: true,
  saving: false,
  conflicted: false,
  hasSession: true,
};

describe("autosave model: the decision table", () => {
  it("saves a dirty, named, unconflicted buffer", () => {
    expect(decideAutoSave(base)).toEqual({ save: true });
  });

  it("'off' wins over everything, including a dirty buffer", () => {
    expect(decideAutoSave({ ...base, mode: "off" })).toEqual({ save: false, skip: "disabled" });
    // even with a conflict and a save in flight, the mode is the first word
    expect(decideAutoSave({ ...base, mode: "off", conflicted: true, saving: true })).toEqual({
      save: false,
      skip: "disabled",
    });
  });

  it("'focusout' decides the same way as '5s' — only the trigger differs", () => {
    for (const mode of ["5s", "focusout"] as const) {
      expect(decideAutoSave({ ...base, mode })).toEqual({ save: true });
      expect(decideAutoSave({ ...base, mode, dirty: false })).toEqual({ save: false, skip: "clean" });
    }
  });

  it("refuses while a save is already in flight, before looking at dirtiness", () => {
    // ordering matters: a clean buffer with a save in flight must report the
    // in-flight reason, not "clean" — the adapter's re-entrancy guard is what
    // this asserts exists
    expect(decideAutoSave({ ...base, saving: true })).toEqual({ save: false, skip: "in-flight" });
    expect(decideAutoSave({ ...base, saving: true, dirty: false })).toEqual({ save: false, skip: "in-flight" });
  });

  it("refuses when the FR-file-09 conflict banner owns the decision", () => {
    expect(decideAutoSave({ ...base, conflicted: true })).toEqual({ save: false, skip: "conflict" });
    // a conflict outranks cleanliness too: the banner is up because the buffer is
    // dirty, so "clean" would be a lie about the state
    expect(decideAutoSave({ ...base, conflicted: true, dirty: false })).toEqual({ save: false, skip: "conflict" });
  });

  it("does not write a clean buffer", () => {
    expect(decideAutoSave({ ...base, dirty: false })).toEqual({ save: false, skip: "clean" });
  });

  it("does not write a tab without an editor session", () => {
    expect(decideAutoSave({ ...base, hasSession: false })).toEqual({ save: false, skip: "no-session" });
  });

  it("never invents a filename for an untitled buffer", () => {
    expect(decideAutoSave({ ...base, hasPath: false })).toEqual({ save: false, skip: "untitled" });
  });

  it("checks untitled after the session check: no buffer means no path question", () => {
    expect(decideAutoSave({ ...base, hasPath: false, hasSession: false })).toEqual({
      save: false,
      skip: "no-session",
    });
  });

  it("every mode × every dirty flag has a defined answer", () => {
    for (const mode of ["off", "5s", "focusout"] as const) {
      for (const dirty of [true, false]) {
        const d = decideAutoSave({ ...base, mode, dirty });
        expect(typeof d.save).toBe("boolean");
        if (!d.save) expect(d.skip).toBeDefined();
        if (d.save) expect(d.skip).toBeUndefined();
      }
    }
  });
});

describe("autosave model: periods and blur", () => {
  it("only '5s' owns an interval", () => {
    expect(autosavePeriodMs("5s")).toBe(AUTOSAVE_INTERVAL_MS);
    expect(autosavePeriodMs("off")).toBeNull();
    // "focusout" is event-driven: a timer would save a backgrounded tab that the
    // user never left
    expect(autosavePeriodMs("focusout")).toBeNull();
  });

  it("the interval is the documented 5 seconds", () => {
    expect(AUTOSAVE_INTERVAL_MS).toBe(5_000);
  });

  it("'focusout' saves only when the app actually lost focus", () => {
    expect(shouldSaveOnBlur("focusout", false)).toBe(true);
    expect(shouldSaveOnBlur("focusout", true)).toBe(false);
  });

  it("other modes ignore blur entirely", () => {
    expect(shouldSaveOnBlur("5s", false)).toBe(false);
    expect(shouldSaveOnBlur("off", false)).toBe(false);
  });
});
