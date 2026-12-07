/**
 * 《01》§5.8 「文案与本地化」 — copy-quality guards on the i18n dictionaries.
 *
 * `m4-i18n-parity` already proves the two dictionaries agree on *keys*; this proves the
 * *values* stay in the language they are supposed to be, and that no display string smuggles
 * in an emoji. Both read the live dictionaries through `dictValues()` — the same objects `t()`
 * serves — so a guard only fails on a character a user can actually see, never on a text-parse
 * quirk that has nothing to do with what shipped.
 *
 * Each rule below is checked against the dictionary's *own* conventions, not a taste list:
 * the emoji property is `Emoji_Presentation` (what actually renders as an emoji — `✕`, `…`, `↔`,
 * `⌘`, `⇧` are all false on it, so the keymap notes and the save glyph stay legal), and the
 * CJK-in-English rule exempts only the language picker, where a language's own name is correct.
 */
import { describe, it, expect } from "vitest";
import { dictValues } from "../src/i18n/index.js";

const { zh, en } = dictValues();

/**
 * A character that renders as an emoji by default. This — not `Extended_Pictographic` — is the
 * set the guard should catch: the latter also matches `↔` and `⚠`, which the keymap notes use
 * on purpose, so a guard built on it would flag copy that is meant to be there.
 */
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;

const hasHan = (s: string): boolean => /[\u4e00-\u9fff\u3400-\u4dbf]/.test(s);

function offenders(map: Record<string, string>, pred: (v: string) => boolean): string[] {
  return Object.entries(map)
    .filter(([, v]) => pred(v))
    .map(([k]) => k)
    .sort();
}

describe("§5.8 copy: no emoji in anything the user reads (《01》「禁止在命令名中使用 emoji；图标与文本分离」)", () => {
  it("no value in either dictionary carries an emoji-presentation character", () => {
    const bad = [...offenders(zh, (v) => EMOJI_PRESENTATION.test(v)), ...offenders(en, (v) => EMOJI_PRESENTATION.test(v))];
    expect(bad, `emoji found in: ${bad.join(", ")}`).toEqual([]);
  });
});

describe("§5.8 copy: the English dictionary is not leaking Chinese", () => {
  // A key missing from `en` silently falls back to the zh table, so the *value* a user sees is
  // Chinese in an English UI. `m4-i18n-parity` catches a missing *key*; a value that is present
  // but untranslated is a different class, and this is the one that slipped in as `keymap.note.
  // headings` ("… = 转正文 (body text)"). Catching the character, not the key, is what keeps it
  // honest: a future "fix" that leaves a Chinese fragment in an en value fails here.
  it("no en value contains Chinese, apart from the language picker's names", () => {
    const bad = offenders(en, hasHan).filter((k) => !k.startsWith("settings.lang."));
    expect(bad, `untranslated Chinese in: ${bad.join(", ")}`).toEqual([]);
  });

  it("the language picker is allowed to show a language by its own name", () => {
    // These are the one place Han is correct in the en UI: a language picker shows each language
    // in the language it names, so 「简体中文」 is the right label even when the app is English.
    // Guard the exemption against itself so it cannot quietly grow into "any en value": only the
    // picker entries are exempt, and of those exactly the ones that name a language carry Han.
    const langKeys = Object.keys(en)
      .filter((k) => k.startsWith("settings.lang."))
      .sort();
    expect(langKeys).toEqual(["settings.lang.en", "settings.lang.zh"]);
    expect(en["settings.lang.zh"]).toBe("简体中文");
    expect(en["settings.lang.en"]).toBe("English");
    // Of the exempted keys, only the one that names Chinese may carry Han — the English entry is
    // a plain word and would be flagged by the leak test above if it ever were not.
    const hanExempt = langKeys.filter((k) => hasHan(en[k] ?? ""));
    expect(hanExempt).toEqual(["settings.lang.zh"]);
  });
});

describe("§5.8 copy: Chinese uses full-width punctuation, not a half-width mix (「中文不使用半角标点混排」)", () => {
  // The dictionary's convention is unambiguous: ~25 Chinese annotations already use （） —
  // `正文（清除标题）`, `插入表格（3×3）`, `文件过大（上限 32MB）`. Half-width `()` inside a
  // Chinese value is the mix the doc bans; after fixing the three find-bar titles there are zero
  // left, and this is what stops the next one. (Half-width punctuation *inside* an ASCII example,
  // e.g. `包含的文件（如 *.md, docs/**）`, is correct and stays.)
  it("no zh value uses half-width parentheses", () => {
    const bad = offenders(zh, (v) => /[()]/.test(v));
    expect(bad, `half-width parens in Chinese values: ${bad.join(", ")}`).toEqual([]);
  });
});
