/**
 * FR-set-01 (B56) contract test — the settings schema must stay honest.
 *
 * The behaviour suite (tests/m8-settings.test.tsx) proves the panel works today.
 * This file proves the *schema* cannot rot:
 *  - every persisted Settings key is either offered as a control, or is on the
 *    explicit future-work list with a milestone (a new key silently missing from
 *    the panel is exactly how 「设置项不全」 regressions appear);
 *  - the future-work list is exactly the set of keys with no consumer today, and
 *    is pinned to the milestones the design doc assigns them;
 *  - every label/option/hint key the panel prints exists in BOTH dictionaries
 *    (the parity test compares dictionaries to each other; this catches a panel
 *    referencing a key neither dictionary has — which renders the raw key);
 *  - every numeric control's min/max is a value the loader accepts, so no slider
 *    can paint a value that the next start would drop.
 */
import { describe, it, expect } from "vitest";
import { FIELDS } from "../src/panels/settings";
import { DEFAULT_SETTINGS, MAX_TABS_LIMIT, RANGES, sanitizeSettings } from "../src/app/settings";
import { dictKeys } from "../src/i18n";

/**
 * Keys whose consumers land in a later milestone (design doc §FR-set-02 note).
 *
 * `autoSave` left this list in M9 slice 1: the interval and blur triggers now
 * exist (`fs/autoSave.ts`), so the row is a real enum control. `imagePasteDir`
 * left it in M9 slice 2 (FR-ed-10): the paste adapter writes beside the
 * document, so the text box now really decides where the file lands.
 *
 * The list is empty on purpose — it is not dead weight: the two tests below
 * assert the schema's `later` rows are *exactly* this set, so the first key that
 * gains a milestone-less row fails here, and the next unbuilt feature has an
 * obvious place to be declared.
 */
const FUTURE: Record<string, string> = {};

describe("settings panel schema (FR-set-01)", () => {
  const keys = FIELDS.map((f) => f.key as string);

  it("offers every Settings key exactly once (no duplicates, no silent omissions)", () => {
    expect(new Set(keys).size, "a key appears twice in the schema").toBe(keys.length);
    const missing = Object.keys(DEFAULT_SETTINGS)
      .filter((k) => k !== "v" && k !== "findMemory" && k !== "searchMemory")
      .filter((k) => !keys.includes(k));
    expect(missing, "settings keys with no row in the panel").toEqual([]);
  });

  it("showMinimap is a live control now (FR-ed-08 / B59), not a future row", () => {
    const f = FIELDS.find((x) => x.key === "showMinimap");
    expect(f, "FR-ed-08's setting must have a row").toBeTruthy();
    expect(f!.kind, "the minimap exists, so the row must be a real switch").toBe("bool");
    // it belongs with the other editor-surface switches (wordWrap, lineNumbers),
    // not the 高级 future list it sat on while the feature was unbuilt
    expect(f!.group).toBe("editor");
    expect(DEFAULT_SETTINGS.showMinimap, "FR-ed-08: 默认开").toBe(true);
  });

  it("the future-work list matches the design doc's milestones", () => {
    const later = FIELDS.filter((f): f is Extract<typeof f, { kind: "later" }> => f.kind === "later");
    expect(later.map((f) => f.key).sort()).toEqual(Object.keys(FUTURE).sort());
    for (const f of later) {
      expect(f.milestone, `${f.key} milestone`).toBe(FUTURE[f.key as string]);
    }
  });

  it("no live control exists for a key without a consumer (FR-nav-06)", () => {
    for (const f of FIELDS) {
      if (FUTURE[f.key as string]) expect(f.kind, `${f.key} must be a 'later' row`).toBe("later");
      else expect(f.kind, `${f.key} must not be a 'later' row`).not.toBe("later");
    }
  });

  it("every label, option and hint key the panel prints exists in both dictionaries", () => {
    const dicts = dictKeys();
    const wanted = new Set<string>();
    for (const f of FIELDS) {
      wanted.add(f.label);
      if (f.kind === "enum") for (const o of f.options) wanted.add(o.labelKey);
      if (f.kind === "later") wanted.add("settings.comingSoon");
      if ("hintKey" in f && f.hintKey) wanted.add(f.hintKey);
      if ("placeholderKey" in f && f.placeholderKey) wanted.add(f.placeholderKey);
    }
    // the fixed chrome of the panel
    for (const k of [
      "settings.title",
      "settings.searchPlaceholder",
      "settings.empty",
      "settings.resetAll",
      "settings.resetDone",
      "settings.extHint",
      "settings.extInvalid",
      "common.close",
      // F-10's three extra states: the §5.6 no-result row (标题/说明/主行动), the
      // section nav's accessible name, and the two answers to 恢复默认.
      "settings.emptyHint",
      "settings.clearSearch",
      "settings.resetConfirm",
      "settings.navAria",
      "common.cancel",
      "common.done",
    ])
      wanted.add(k);
    for (const g of ["appearance", "editor", "preview", "files", "advanced"]) wanted.add("settings.group." + g);

    const missing = [...wanted].filter((k) => !dicts.zh.includes(k) || !dicts.en.includes(k));
    expect(missing, "keys the panel renders but no dictionary defines").toEqual([]);
  });

  it("numeric controls stay inside the loader's accepted ranges (修改即生效 must also mean 生效即保留)", () => {
    for (const f of FIELDS) {
      if (f.kind !== "num" && f.kind !== "slider") continue;
      const range = RANGES[f.key as keyof typeof RANGES];
      expect(f.range.min, `${f.key} min disagrees with the loader`).toBe(range.min);
      expect(f.range.max, `${f.key} max disagrees with the loader`).toBe(range.max);
      const key = f.key as string;
      expect(sanitizeSettings({ [key]: range.min })[key as keyof typeof DEFAULT_SETTINGS]).toBe(range.min);
      expect(sanitizeSettings({ [key]: range.max })[key as keyof typeof DEFAULT_SETTINGS]).toBe(range.max);
      // and the default itself must be representable by the control
      const def = DEFAULT_SETTINGS[f.key as keyof typeof DEFAULT_SETTINGS];
      expect(typeof def).toBe("number");
      expect(def as number).toBeGreaterThanOrEqual(range.min);
      expect(def as number).toBeLessThanOrEqual(range.max);
    }
  });

  it("the tab cap control cannot exceed the documented ceiling (FR-file-03)", () => {
    const maxTabs = FIELDS.find((f) => f.key === "maxTabs");
    expect(maxTabs && "range" in maxTabs ? maxTabs.range.max : 0).toBe(MAX_TABS_LIMIT);
  });

  it("enum controls only offer values the loader accepts", () => {
    for (const f of FIELDS) {
      if (f.kind !== "enum") continue;
      const key = f.key as string;
      for (const o of f.options) {
        expect(sanitizeSettings({ [key]: o.value })[key as keyof typeof DEFAULT_SETTINGS], `${key}=${o.value}`).toBe(o.value);
      }
    }
  });

  it("the default value of every enum control is one of its options", () => {
    for (const f of FIELDS) {
      if (f.kind !== "enum") continue;
      const def = DEFAULT_SETTINGS[f.key as keyof typeof DEFAULT_SETTINGS];
      expect(f.options.map((o) => o.value), `${f.key} default must be selectable`).toContain(String(def));
    }
  });
});
