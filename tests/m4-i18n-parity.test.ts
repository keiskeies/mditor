/**
 * i18n dictionary parity.
 *
 * `t()` falls back to the Chinese dictionary when a key is missing from `en`,
 * so a gap is invisible in the default (zh) UI and only shows up as half a
 * translated interface after someone switches language. M4 found eleven such
 * keys (the M3 sidebar/context-menu work added zh strings only), so the
 * invariant is now enforced rather than noticed.
 */
import { describe, it, expect } from "vitest";
import { dictKeys, t, setLang, getLang } from "../src/i18n";

describe("i18n dictionaries stay in step", () => {
  const keys = dictKeys();

  it("every Chinese key has an English value", () => {
    const missing = keys.zh.filter((k) => !keys.en.includes(k));
    expect(missing, `keys missing from the en dictionary: ${missing.join(", ")}`).toEqual([]);
  });

  it("every English key exists in Chinese too", () => {
    const extra = keys.en.filter((k) => !keys.zh.includes(k));
    expect(extra, `keys only present in en: ${extra.join(", ")}`).toEqual([]);
  });

  it("neither dictionary has an empty value", () => {
    const empty = keys.zh.filter((k) => t(k).trim() === "" || t(k) === k);
    expect(empty, `keys with an empty or self-valued lookup: ${empty.join(", ")}`).toEqual([]);
  });

  it("switching language changes the strings and switches back cleanly", () => {
    const prev = getLang();
    try {
      setLang("en");
      expect(t("preview.paneFailed")).toContain("Preview");
      expect(t("common.retry")).toBe("Retry");
      setLang("zh");
      expect(t("common.retry")).toBe("重试");
      // placeholders survive both dictionaries
      expect(t("toast.saved", { name: "a.md" })).toContain("a.md");
    } finally {
      setLang(prev);
    }
  });
});
