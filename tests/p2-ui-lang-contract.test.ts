/**
 * F-19 默认语言 (《01》 §5.8 「默认语言：首启读取系统语言，`zh`/`en` 二选一；设置中可改，立即生效」).
 *
 * Before this there was no reading of the system language at all: `DEFAULT_SETTINGS.language`
 * was the literal `"zh"`, so a first launch on an English machine opened a Chinese shell —
 * including the 设置 page that holds the only switch out, which that user could not read.
 *
 * The disease this pins is the *agreement* between two places that must say the same thing:
 * the language painted on the first frame (`main.tsx`, via `initLang`) and the language the
 * settings store settles on (`DEFAULT_SETTINGS.language`). They both read `FACTORY_LANG`, so
 * this test asserts the shared source rather than either one in isolation — which is what stops
 * a future edit to one side from quietly desynchronising the first frame from the settled one.
 *
 * jsdom declares `en-US`, so `systemLanguage()` returns `"en"` here and `FACTORY_LANG` is
 * deterministic — the assertions below hold under the test host with no mocking.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SUPPORTED_LANGS, LOCALE_TAG, getLang, setLang } from "../src/i18n/index.js";
import { systemLanguage, FACTORY_LANG, PRODUCT_LANG } from "../src/app/uiLang.js";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/app/settings.js";
import { buildHtmlDocument } from "../src/fs/exportHtmlModel.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const mainTsx = read("../src/main.tsx");
const exportHtmlTs = read("../src/fs/exportHtml.ts");

describe("F-19: the answer is one of exactly two languages", () => {
  it("the supported set is the two dictionaries, not a third guessed one", () => {
    expect(SUPPORTED_LANGS).toEqual(["zh", "en"]);
  });

  it("the product fallback is Chinese, the language every string was authored in", () => {
    // `t()` looks a missing `en` key up in the `zh` table, and `m4-i18n-parity` keeps the two
    // key sets equal — so the Chinese dictionary is complete by construction. That is the only
    // language safe to show someone who expressed no preference, which is why it is the
    // factory default and not, say, `en`.
    expect(PRODUCT_LANG).toBe("zh");
  });

  it("the system answer is in the supported set (or null when the host cannot say)", () => {
    const ans = systemLanguage();
    expect(ans === null || (SUPPORTED_LANGS as readonly string[]).includes(ans), `systemLanguage() -> ${ans}`).toBe(true);
  });

  it("FACTORY_LANG is a real language: the system answer when there is one, the product fallback otherwise", () => {
    expect((SUPPORTED_LANGS as readonly string[]).includes(FACTORY_LANG)).toBe(true);
    const ans = systemLanguage();
    expect(FACTORY_LANG).toBe(ans ?? PRODUCT_LANG);
  });
});

describe("F-19: the first frame and the settled settings agree", () => {
  it("DEFAULT_SETTINGS.language IS the factory language, not a second copy of the answer", () => {
    // If these two ever diverged, a first launch would paint one language and swap to another
    // a frame later. They are the same value because they are the same constant.
    expect(DEFAULT_SETTINGS.language).toBe(FACTORY_LANG);
  });

  it("main.tsx paints FACTORY_LANG before the first render", () => {
    expect(mainTsx).toContain("initLang(FACTORY_LANG)");
    // The seed must run before `installBridge`/render, not inside the first render: the file
    // applies the persisted language a frame later, so the first frame must already be settled.
    expect(mainTsx.indexOf("initLang(FACTORY_LANG)")).toBeLessThan(mainTsx.indexOf("installBridge()"));
  });

  it("a persisted language only survives the loader if it is one of the two", () => {
    for (const l of SUPPORTED_LANGS) expect(sanitizeSettings({ language: l }).language).toBe(l);
    expect(sanitizeSettings({ language: "fr" }).language).toBe(DEFAULT_SETTINGS.language);
  });

  it("switching language is a live, user-visible switch (设置 → 立即生效)", () => {
    const was = getLang();
    try {
      setLang("en");
      expect(getLang()).toBe("en");
      setLang("zh");
      expect(getLang()).toBe("zh");
    } finally {
      setLang(was);
    }
  });
});

describe("F-19: the language travels onto the document, not just the chrome", () => {
  it("the BCP-47 tag for each UI language lives in one place", () => {
    expect(LOCALE_TAG.zh).toBe("zh-CN");
    expect(LOCALE_TAG.en).toBe("en");
  });

  it("an exported page declares the language the user was working in", () => {
    // A standalone `.html` has no screen-reader context to fall back on, so its `<html lang>`
    // must match the content the user is writing — not a hardcoded product default.
    const enDoc = buildHtmlDocument({ bodyHtml: "<p>hi</p>", title: "t", lang: "en" });
    expect(enDoc).toContain(`<html lang="${LOCALE_TAG.en}">`);
    const zhDoc = buildHtmlDocument({ bodyHtml: "<p>嗨</p>", title: "t", lang: "zh" });
    expect(zhDoc).toContain(`<html lang="${LOCALE_TAG.zh}">`);
  });

  it("omitted lang falls back to the product language, so the default path is deterministic", () => {
    const doc = buildHtmlDocument({ bodyHtml: "<p>x</p>", title: "t" });
    expect(doc).toContain(`<html lang="${LOCALE_TAG[PRODUCT_LANG]}">`);
  });

  it("the caller hands the live UI language to the export, not a literal", () => {
    // This is the drift guard: if `exportHtml.ts` ever hardcoded `lang` again the two
    // surfaces could disagree, and only a read of the caller catches it.
    expect(exportHtmlTs).toContain("lang: getLang()");
  });
});
