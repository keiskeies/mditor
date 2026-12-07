/**
 * §5.8 「错误信息结构：发生了什么 + 为什么 + 下一步；避免只显示 InvalidPath」.
 *
 * The disease this pins is the one that used to let a stable machine token reach the user
 * verbatim: `fileOps` returned `e.code` and a file open/save returned the code for any bridge
 * failure it did not spell out, so a rename could toast `InvalidPath`. `describeFsError` is the
 * one place that turns a code into a sentence; this test locks that a *code* — known or not —
 * is never what comes back out.
 */
import { describe, it, expect } from "vitest";
import { BridgeError } from "../src/bridge/index.js";
import { describeFsError } from "../src/fs/fsErrors.js";
import { dictValues, t, setLang } from "../src/i18n/index.js";

/**
 * A PascalCase bridge token — the exact shape of every `AppError.code` the Rust side emits
 * (`NotFound`, `InvalidPath`, …). The guarantee under test is that one of these never comes
 * back out of `describeFsError` unchanged.
 */
const PASCAL_TOKEN = /^[A-Z][A-Za-z]*$/;

// The closed set: `src-tauri/src/error.rs` `code()` emits exactly these. Each has a
// dedicated "why + next step" sentence; only a code the table does not know falls to `error.fs`.
const CODE_KEY: Record<string, string> = {
  NotFound: "error.notFound",
  Permission: "error.permission",
  TooLarge: "error.tooLarge",
  InvalidPath: "error.invalidPath",
  Io: "error.io",
};

describe("§5.8: a bridge error is a sentence, never a raw token", () => {
  it.each(Object.entries(CODE_KEY))("%s becomes the human sentence for that code", (code, key) => {
    setLang("zh");
    const out = describeFsError(new BridgeError(code, "internal detail the user should not see"));
    expect(out).toBe(t(key));
    // And the internal detail did not leak into the user's sentence.
    expect(out).not.toContain("internal detail");
    // Never the token itself.
    expect(out).not.toContain(code);
  });

  it("an unknown code falls back to the generic sentence, not the token", () => {
    setLang("zh");
    // `AppError` can grow a variant; whatever that code is, the user gets a real sentence.
    const out = describeFsError(new BridgeError("SomeFutureCode", "x"));
    expect(out).toBe(t("error.fs"));
    expect(out).not.toMatch(PASCAL_TOKEN);
    expect(out).not.toContain("SomeFutureCode");
  });

  it("works in both languages — the sentence is the one the UI is showing", () => {
    let en = "";
    let zh = "";
    let enKey = "";
    let zhKey = "";
    setLang("en");
    en = describeFsError(new BridgeError("InvalidPath", "x"));
    enKey = t("error.invalidPath");
    setLang("zh");
    zh = describeFsError(new BridgeError("InvalidPath", "x"));
    zhKey = t("error.invalidPath");
    // Each language rendered its own sentence for the same key.
    expect(en).toBe(enKey);
    expect(zh).toBe(zhKey);
    expect(zh).not.toBe(en);
  });
});

describe("§5.8: a non-bridge fault keeps its own message (do not invent a friendly guess)", () => {
  it("an ordinary Error passes through as its message", () => {
    setLang("zh");
    expect(describeFsError(new Error("disk full"))).toBe("disk full");
  });

  it("the new i18n keys exist in both dictionaries (parity)", () => {
    const { zh, en } = dictValues();
    expect(zh["error.fs"]).toBeTruthy();
    expect(en["error.fs"]).toBeTruthy();
    expect(zh["toast.removeFailed"]).toContain("{msg}");
    expect(en["toast.removeFailed"]).toContain("{msg}");
  });
});

