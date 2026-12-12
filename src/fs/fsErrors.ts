/**
 * §5.8 「错误信息结构：发生了什么 + 为什么 + 下一步；避免只显示 `InvalidPath`」.
 *
 * A bridge error is a `{code, msg}` pair where the `code` is a stable PascalCase token the Rust
 * side invented (`src-tauri/src/error.rs`). The token is for *machines* — it is safe to log,
 * hard to act on for a human. Before this module two call sites handed the token to the user
 * verbatim: the file-tree mutations returned `e.code` and a file open/save returned the code
 * for any of the codes it did not spell out, so a rename could toast `InvalidPath`.
 *
 * The one place that knows how to say a code as a sentence now lives here, and every fs entry
 * point routes through it. The sentence is the "why + next step" half; the toast wrapper that
 * prints it (`toast.openFailed` / `saveFailed` / `renameFailed`) already supplies the
 * "what happened" half, so the two compose into the doc's three-part structure.
 */
import { isBridgeError } from "../bridge/index.js";
import { t } from "../i18n/index.js";

/**
 * The i18n key each stable bridge code says. The set is closed: Rust's `AppError` emits exactly
 * these (plus `Cancelled`, which the callers already special-case before it reaches the user).
 *
 * Kept as data rather than a switch so the keys stay visible and diffable in one table. A code
 * that is missing here is *not* a hole: `describeFsError` falls through to the generic sentence
 * below, so a future `AppError` variant still reaches the user as a sentence, never as a token.
 */
const CODE_MESSAGE_KEY: Record<string, string> = {
  NotFound: "error.notFound",
  Permission: "error.permission",
  TooLarge: "error.tooLarge",
  InvalidPath: "error.invalidPath",
  Io: "error.io",
  BinaryFile: "error.binary",
};

/**
 * Say a thrown error the way a user should read it: a sentence, never a raw code.
 *
 * `e` may be a `BridgeError` (the Rust/web fs layer) or an ordinary `Error` from the JS side.
 * The second case is kept as-is — it is a genuine developer-visible fault, and inventing a
 * friendly sentence for an arbitrary exception would be a guess the user could not act on.
 */
export function describeFsError(e: unknown): string {
  if (isBridgeError(e)) {
    const key = CODE_MESSAGE_KEY[e.code];
    // The generic arm is the safety net for a code the table does not know: it is a real,
    // actionable sentence rather than `return e.code`, which is the exact bug this module exists
    // to remove.
    return t(key ?? "error.fs");
  }
  return String((e as Error | null)?.message ?? e);
}
