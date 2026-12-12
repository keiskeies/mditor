/**
 * C-12 (04 §3 C-12 / §6 批 2): completion for the fenced-code *info string*
 * (the language hint after the opening ```), closing the gap that the doc
 * describes as「代码围栏无语言选择器」.
 *
 * What already ships, and what this file adds:
 *   - kernel.ts already passes `@codemirror/language-data`'s `languages`
 *     (143 entries) as `codeLanguages` to markdown(), so a *closed* fence body
 *     gets its own sub-language (highlighting + the language's own completion
 *     inside the code). What was missing is a source for the *label itself*:
 *     right after ``` there was no completion (markdown's own source only
 *     completes HTML tags, and explicitly returns null inside FencedCode —
 *     @codemirror/lang-markdown dist/index.js L436-438).
 *   - This file therefore contributes one autocomplete *source*, fed by the
 *     same `languages` table the fence body already uses. Every candidate is
 *     a spelling the parser/Highlighter accepts: a language's `name`, its
 *     `alias` list and its `extensions` (LanguageDescription, see
 *     @codemirror/language dist/index.d.ts L341+). E.g. the JavaScript row
 *     yields `JavaScript`, `javascript`, `js`, ... and `js`/`mjs`/`cjs`.
 *
 * Wiring (裁决, see kernel.ts): autocompletion() reads its sources from
 * `state.languageDataAt("autocomplete", pos)` unless `override` is set
 * (@codemirror/autocomplete index.js CompletionState.update:
 * `override || state.languageDataAt("autocomplete", pos)`). Overriding would
 * throw the markdown HTML-tag source away, so THIS source is registered the
 * same way the markdown language registers its own: as a record on the
 * `EditorState.languageData` facet. markdown() itself has no `languageData`
 * config option (verified against @codemirror/lang-markdown dist/index.d.ts),
 * so the extension is a *sibling* of the markdown() call in createState.
 *
 * Position gating is deliberately tree-based (see `fenceInfoSlot`): the regex
 * fallback would fire on any paragraph line containing ```, e.g.
 * "inline ```js text", which is not a fence at all.
 */
import { EditorState, type Extension } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import type { SyntaxNode } from "@lezer/common";
import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";

/** Token regex for the info string: anything but whitespace/backticks, up to
 *  the cursor. `*` (not `+`) so an empty fence (``` right after the marker)
 *  still matches — that is the Zettlr-style "empty fence pops the picker". */
const INFO_TOKEN = /[^\s`]*$/;

/** True when `pos` sits in a fence's *info-string slot*: inside the opening
 *  CodeMark's "after" space and before the end of the fence's first line.
 *
 *  Why not a line regex alone: "```js" can also occur inside a paragraph
 *  ("inline ```js text") where it is not a fence. Lezer already classifies
 *  the real opening line as a FencedCode node (@lezer/markdown), and the slot
 *  bound is exact: [end of opening CodeMark, end of the fence's first line).
 *  Positions inside the CodeText body (```js\ncon|), the closing marker, or
 *  body lines that merely look like fences all fall outside the slot and are
 *  left to the body's own sub-language completion. */
function fenceInfoSlot(state: EditorState, pos: number): boolean {
  const startNode = syntaxTree(state).resolveInner(pos, -1);
  for (let cur: SyntaxNode | null = startNode; cur && !cur.type.isTop; cur = cur.parent) {
    if (cur.name !== "FencedCode") continue;
    const mark = cur.firstChild; // opening CodeMark
    const markEnd = mark ? mark.to : cur.from;
    /** end of the fence's first line (CM line.to excludes the line break) */
    const firstLineEnd = state.doc.lineAt(cur.from).to;
    return markEnd <= pos && pos <= firstLineEnd;
  }
  return false;
}

interface LanguageCandidate extends Completion {
  label: string;
  detail: string;
  boost: number;
}

/** name + alias + extensions, deduplicated by exact label, first row wins.
 *  470 unique spellings across the 143 @codemirror/language-data rows
 *  (measured in tests/p3-code-language-completion.test.ts). */
const LANGUAGE_COMPLETIONS: readonly LanguageCandidate[] = (() => {
  const result: LanguageCandidate[] = [];
  const seen = new Set<string>();
  for (const lang of languages) {
    const detail = lang.name;
    // `boost` breaks ties between same-scored matches (@codemirror/autocomplete
    // index.js: `score(option) = (boost||0)*100 + ...`). Names and aliases are
    // what a user actually types first (`js`, `cpp`); bare extensions like
    // `h` / `ino` / `SPEC` are legal spellings but rank below them.
    const add = (label: string, primary: boolean) => {
      if (seen.has(label)) return;
      seen.add(label);
      result.push({ label, detail, boost: primary ? 1 : 0 });
    };
    add(lang.name, true);
    for (const alias of lang.alias) add(alias, true);
    for (const ext of lang.extensions) add(ext, false);
  }
  return result;
})();

/** C-12 §3: the completion source for a fenced-code info string. Returns the
 *  470 language spellings when the cursor is in the info slot, and `null`
 *  everywhere else — `null` signals "hand this position to the other sources"
 *  (the markdown HTML-tag source and, inside closed fence bodies, the
 *  sub-language's own completion). */
export const codeLanguageCompletionSource: CompletionSource = (context: CompletionContext) => {
  if (!fenceInfoSlot(context.state, context.pos)) return null;
  const match = context.matchBefore(INFO_TOKEN);
  const from = match ? match.from : context.pos;
  return { from, options: LANGUAGE_COMPLETIONS, validFor: INFO_TOKEN };
};

/** Kernel wiring (兄弟扩展 of `markdown(...)`, see header): registers the
 *  source as `autocomplete` language data without touching `override`. */
export const codeLanguageCompletionExtension: Extension = EditorState.languageData.of(
  () => [{ autocomplete: codeLanguageCompletionSource }],
);
