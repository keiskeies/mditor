/**
 * C-12 (04 §3 C-12): completion for the fenced-code info string (the language
 * hint after ```). Pins three layers, each against a REAL editor state — no
 * DOM involved:
 *
 *  1. candidate set — the source served at an empty fence is fed by
 *     @codemirror/language-data's `languages` (143 rows): name + alias +
 *     extensions, deduplicated by exact label (470 unique spellings). The
 *     spellings highlighted in 04 (js/javascript/... — all valid inputs for
 *     markdown-it/highlight.js AND for CodeMirror's LanguageDescription) are
 *     present; `c++` appears exactly once (it is both an alias and an
 *     extension of C++); name/alias rows carry boost 1, bare extensions 0
 *     (break ties in the library's scorer, see codeLanguageCompletion.ts);
 *  2. position gating — `null` (hand the position to other sources) outside
 *     the info slot: paragraphs, the code body (` ```js\ncon| ` — where the
 *     sub-language's own completion should win), after the closing fence, and
 *     the fence-lookalike trap "inline ```js text" / a ``` line inside an
 *     open fence body. Only the true slot fires — including the Zettlr-style
 *     empty fence (``` right after the marker);
 *  3. wiring — the kernel registers the source as `autocomplete` language
 *     data (sibling of markdown(), NOT `override`; 裁决 in kernel.ts), so a
 *     state built by createState serves it at the info slot. The negative
 *     control proves the markdown() call alone does NOT provide it.
 */
import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import {
  codeLanguageCompletionExtension,
  codeLanguageCompletionSource,
} from "../src/editor/codeLanguageCompletion";
import { createState } from "../src/editor/kernel";

/** minimal markdown state, exactly the fence machinery the source reads */
function mdState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: false }),
      codeLanguageCompletionExtension,
    ],
  });
}

/** call the source the way the editor would: as one of the state's sources.
 *  The completion system treats a returned Promise by awaiting it; our source
 *  is synchronous, so unwrap the first resolution. Returns null for both
 *  "no result" and "this position is not ours". */
async function serve(doc: string, pos: number): Promise<CompletionResult | null> {
  const result = codeLanguageCompletionSource(new CompletionContext(mdState(doc), pos, false));
  return result instanceof Promise ? await result : result;
}

/** mimic the library's filtering (the source returns the full list; the
 *  autocompletion system matches `from..pos` itself — @codemirror/autocomplete
 *  "These don't have to be compared with the input by the source"). */
function labelsFor(result: CompletionResult | null, prefix: string): string[] {
  return result
    ? result.options.filter((o) => o.label.toLowerCase().startsWith(prefix.toLowerCase())).map((o) => o.label)
    : [];
}

const baseOpts = {
  mode: "source" as const,
  wordWrap: false,
  fontSize: 14,
  lineHeight: 1.5,
  lineNumbers: false,
};

describe("C-12 code-language completion", () => {
  it("empty fence (```|) serves the language candidates", async () => {
    const result = await serve("```\n", 3);
    expect(result).not.toBeNull();
    const labels = result?.options.map((o) => o.label) ?? [];
    // name + alias + extensions, deduplicated by exact label
    expect(labels.length).toBeGreaterThan(0);
    expect(new Set(labels).size).toBe(labels.length);
    // the spellings the design doc highlights — all accepted by both the
    // markdown-it/highlight.js pipeline and CodeMirror's LanguageDescription
    for (const want of ["js", "javascript", "JavaScript", "ts", "cpp", "c++", "python", "py", "typescript", "json"]) {
      expect(labels).toContain(want);
    }
    // c++ is both an alias AND an extension of C++ — dedup must collapse it
    expect(labels.filter((l) => l === "c++")).toHaveLength(1);
  });

  it("name/alias rows carry boost; bare extensions do not", async () => {
    const result = await serve("```\n", 3);
    const pick = (label: string) => result?.options.find((o) => o.label === label);
    const js = pick("js")!; // alias of JavaScript
    expect(js.boost).toBe(1);
    expect(js.detail).toBe("JavaScript");
    const mjs = pick("mjs")!; // extension of JavaScript
    expect(mjs.boost).toBe(0);
    expect(mjs.detail).toBe("JavaScript");
  });

  it("prefix filtering still surfaces the familiar spellings", async () => {
    const result = await serve("```j\n", 4);
    const byJ = labelsFor(result, "j");
    for (const want of ["js", "javascript", "JavaScript", "json"]) expect(byJ).toContain(want);
    const resultC = await serve("```c++\n", 6);
    expect(labelsFor(resultC, "c++")).toContain("c++");
  });

  it("fires in the info slot — with or without a typed language name", async () => {
    const empty = await serve("```\n", 3); // Zettlr-style: right after the marker
    expect(empty).not.toBeNull();
    const withJs = await serve("```js\n", 5);
    expect(withJs).not.toBeNull();
    // from == start of the typed token, so accepting replaces the token
    expect(withJs?.from).toBe(3);
    // longer fences work too (``````js|)
    expect(await serve("``````js\n", 8)).not.toBeNull();
  });

  it("returns null outside the info slot (other sources take over)", async () => {
    // inside the opening backticks
    expect(await serve("```\n", 2)).toBeNull();
    // paragraph text
    expect(await serve("hello world\n", 6)).toBeNull();
    // fence lookalike: backticks inside a paragraph are NOT a fence
    expect(await serve("inline ```js text\n", 11)).toBeNull();
    // code body — the sub-language's own completion wins here
    expect(await serve("```js\ncon\n", 9)).toBeNull();
    // after the closing fence
    expect(await serve("```js\ncon\n```\n", 13)).toBeNull();
    // a ``` line inside an open fence body is body text, not an info slot
    expect(await serve("```\nbody\n```js\n", 12)).toBeNull();
  });

  it("kernel wiring: createState serves the source as autocomplete language data", async () => {
    // positive: the extension is present at the info slot of a kernel state
    const state = createState({ doc: "```\n", ...baseOpts });
    const sources = state.languageDataAt("autocomplete", 3) as unknown as CompletionSource[];
    expect(sources).toContain(codeLanguageCompletionSource);
    // one of the served sources actually fires there (markdown's HTML-tag
    // source returns null inside FencedCode; ours returns the list)
    const fired: boolean[] = [];
    for (const s of sources) {
      const r = s(new CompletionContext(state, 3, false));
      fired.push(r !== null && (r instanceof Promise ? (await r) !== null : !!r.options.length));
    }
    expect(fired.some(Boolean)).toBe(true);
    // negative control: without the extension, markdown() alone offers nothing
    const bare = EditorState.create({
      doc: "```\n",
      extensions: [markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: false })],
    });
    expect(bare.languageDataAt("autocomplete", 3) as unknown as CompletionSource[]).not.toContain(
      codeLanguageCompletionSource,
    );
  });
});
