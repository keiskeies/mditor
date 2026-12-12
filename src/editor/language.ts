/**
 * Per-file language resolution for the non-Markdown editing surface
 * (「纯文本编辑」 ruling, 2026-12-09).
 *
 * A document is either:
 *   - Markdown (md-extensions, or untitled) → the product's core language,
 *     statically resolved into the md editing surface (kernel.ts).
 *   - A text file with a known syntax → the matching native language from
 *     `@codemirror/language-data` (js → JavaScript, json → JSON, py → Python…),
 *     loaded lazily (see below) like the preview chunk (§7.5 bundle budget).
 *   - Anything else text → plain text (no syntax highlighting).
 *
 * The decision is a pure function of the *filename*, so the kernel, the
 * sessions registry, the open pipeline and the command gating all agree on one
 * shape without importing React or the bridge.
 *
 * Lazy-loading contract: opening a `.js` file must not block on a chunk. The
 * state is created with the doc's `docKind` and *no* language installed (plain
 * text for the first paint); the load is fired in the background and the
 * support is dispatched the moment it arrives — the same pattern the preview
 * chunk uses (`loadPreviewPane`).
 *
 * Architectural note: no EditorView / EditorState import here. This module is
 * pure description + an async loader; the *application* of a loaded support
 * into a CM state happens in sessions.ts (which owns states and views).
 */
import { LanguageDescription, LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { isMarkdownPath } from "../fs/pathUtil.js";

/** One shared shape for "what kind of document is this". */
export type DocKind = "markdown" | "plain";

/** The kernel's one switch — no other module guesses a language from a path. */
export function isMarkdownForLanguage(path: string | null | undefined, extensions: string[]): boolean {
  if (!path) return true; // untitled buffer is Markdown by product rule (FR-file-04)
  return isMarkdownPath(path, extensions);
}

/** The display name for a file — used by the statusbar's 语言 cell. */
export function languageNameForPath(path: string | null | undefined, extensions: string[]): string | null {
  if (!path || isMarkdownForLanguage(path, extensions)) return "Markdown"; // untitled → md doc (FR-file-04)
  const l = languageForPath(path);
  return l ? l.name : null;
}

/**
 * The LanguageDescription whose extensions fit the file, or null when the file
 * has a syntax the shipped tables do not know (→ plain text).
 *
 * `matchFilename` consults `filename` patterns as well as `extensions`, so
 * extension-less dotted names the data table knows (e.g. `Dockerfile`, `Rakefile`)
 * resolve the same way the table resolves fenced-code info strings.
 *
 * A `.md` (or un-suffixed/text) file resolves to *null on purpose*: the
 * language-data tables ship a Markdown description, but the product's own
 * `markdownSurface()` is a stricter Markdown (GFM table base + the md formatting
 * keymap + fenced-info completion) and this module must never displace it with a
 * plain CommonMark loader. Callers with a Markdown verdict never consult this
 * function at all.
 */
export function languageForPath(path: string): LanguageDescription | null {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const found = LanguageDescription.matchFilename(languages, base);
  // The data table's Markdown is a plain CommonMark loader, not the surface we
  // mount for md documents (kernel.markdownSurface, GFM tables + md formatting
  // keymap). Returning it would hand a Chrome probe a parser with no GFM Table
  // node — the 2026-12-09 regression the layout probe caught. A Markdown path is
  // the kernel's job, not the async loader's.
  if (found && found.name === "Markdown") return null;
  return found;
}

/* ------------------------------------------------------------------ */
/* async loader                                                        */
/* ------------------------------------------------------------------ */

/**
 * Load a description's LanguageSupport exactly once per session (the same
 * settled promise is shared by every call), then hand it to `install`.
 *
 * `install` is the session's "put this support into the state" seam: sessions.ts
 * reconfigures the doc-surface compartment with it (view branch dispatches,
 * detached branch state-updates). This module stays CM-free by design.
 */
const loaded = new WeakMap<LanguageDescription, Promise<LanguageSupport>>();

export function loadLanguageSupport(desc: LanguageDescription): Promise<LanguageSupport> {
  let p = loaded.get(desc);
  if (!p) {
    p = desc.load();
    loaded.set(desc, p);
  }
  return p;
}

/**
 * Kick the chunk load for `path`'s language (if any) and call `install` with
 * the loaded support the moment it arrives. A markdown path or an unknown
 * extension is a no-op (the md surface is static; unknown = plain text), and a
 * failed chunk load is swallowed — the doc keeps plain text rather than
 * taking the editor down (precedent: the split pane's failed chunk).
 *
 * The statusbar's 语言 cell shows `languageNameForPath` — the *intended*
 * language. If the chunk below fails, the editor silently stays plain while
 * the cell still reads e.g. "JavaScript"; that mismatch is registered in the
 * ledger 未收口 (§27.3 #1) rather than wired here, to keep this module free
 * of UI state.
 */
export function applyLanguageSupport(
  install: (support: LanguageSupport) => void,
  path: string | null | undefined,
): void {
  if (!path) return;
  const desc = languageForPath(path);
  if (!desc) return;
  void loadLanguageSupport(desc)
    .then(install)
    .catch(() => undefined);
}
