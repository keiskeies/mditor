/**
 * F-19 默认语言 (《01》 §5.8 「默认语言：首启读取系统语言，`zh`/`en` 二选一；设置中可改，立即生效」).
 *
 * Before this there was no reading of the system language at all: `DEFAULT_SETTINGS.language`
 * was the literal `"zh"`, so a first launch on an English machine opened a Chinese shell —
 * including the 设置 page that holds the only switch out, which that user could not read.
 *
 * The answer is a *function*, `factoryLang()` = `systemLanguage() ?? PRODUCT_LANG`, read live at
 * every "no persisted value" site: `main.tsx` seeds it before the first frame, and the settings
 * store settles on it when a read comes back empty (`load()` no/corrupt file, `reset()`, and
 * `sanitizeSettings` on a file that predates the language key). The one static value — the
 * shape of `DEFAULT_SETTINGS` itself — is `PRODUCT_LANG`, the gap-free product language.
 *
 * The disease this pins is the *agreement* between the first frame and the settled settings:
 * both call the same `factoryLang()`, so this test asserts that shared source rather than
 * either one in isolation — which is what stops a future edit to one side from quietly
 * desynchronising the first frame from the settled one.
 *
 * Reading it live (not capturing a frozen module-scope `const`) is also what makes the test
 * host deterministic: `tests/setup.ts` pins `navigator.language`, and a value captured at
 * import time could have been read before that pin ran. The assertions below therefore hold
 * under the pinned host with no per-test mocking.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SUPPORTED_LANGS, LOCALE_TAG, getLang, setLang } from "../src/i18n/index.js";
import { systemLanguage, factoryLang, PRODUCT_LANG } from "../src/app/uiLang.js";
import { sanitizeSettings } from "../src/app/settings.js";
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

  it("factoryLang() is a real language: the system answer when there is one, the product fallback otherwise", () => {
    const factory = factoryLang();
    expect((SUPPORTED_LANGS as readonly string[]).includes(factory)).toBe(true);
    const ans = systemLanguage();
    expect(factory).toBe(ans ?? PRODUCT_LANG);
  });
});

describe("F-19: the first frame and the settled settings agree", () => {
  it("an absent language key settles on the live factory language, not a second copy", () => {
    // `load()` with no usable file and a persisted file that predates the key both resolve
    // `factoryLang()` at call time, and `main.tsx` seeds the first frame with the same call —
    // so the first frame and the settled one agree by construction. (The *static* shape of
    // `DEFAULT_SETTINGS` is `PRODUCT_LANG`; the live answer is applied where a value is needed.)
    expect(sanitizeSettings({}).language).toBe(factoryLang());
  });

  it("a garbage read keeps the static product-language default, the gap-free one", () => {
    // Not a "the user chose nothing" site but a "we got junk" guard, so it falls back to the
    // language that can never be missing a key — the product language, `zh` by construction.
    expect(sanitizeSettings(null).language).toBe(PRODUCT_LANG);
    expect(sanitizeSettings("nope").language).toBe(PRODUCT_LANG);
  });

  it("main.tsx paints factoryLang() before the first render", () => {
    expect(mainTsx).toContain("initLang(factoryLang())");
    // The seed must run before `installBridge`/render, not inside the first render: the file
    // applies the persisted language a frame later, so the first frame must already be settled.
    expect(mainTsx.indexOf("initLang(factoryLang())")).toBeLessThan(mainTsx.indexOf("installBridge()"));
  });

  it("a persisted language only survives the loader if it is one of the two; otherwise the OS decides", () => {
    for (const l of SUPPORTED_LANGS) expect(sanitizeSettings({ language: l }).language).toBe(l);
    // a present but unusable key is not a user choice, so it follows the OS like an absent one
    expect(sanitizeSettings({ language: "fr" }).language).toBe(factoryLang());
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
