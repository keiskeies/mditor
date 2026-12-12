/**
 * Markdown formatting keymap inside the editor (design doc appendix A).
 * Note: Ctrl+B is *sidebar* globally (Sublime convention); inside the editor
 * bold is Ctrl+Alt+B, and the palette/menu still exposes edit.bold which
 * dispatches to the focused editor. Heading levels use Ctrl+1..6 (free in
 * editor context because global Ctrl+1 is not bound).
 */
import type { KeyBinding } from "@codemirror/view";
import {
  moveLineDown,
  moveLineUp,
  deleteLine,
  selectLine,
  selectParentSyntax,
  redo,
  insertBlankLine,
  copyLineDown,
} from "@codemirror/commands";
import { selectNextOccurrence } from "@codemirror/search";
import { completionStatus } from "@codemirror/autocomplete";
import {
  toggleMarker,
  setHeading,
  shiftHeading,
  toggleTask,
  insertLink,
  toggleQuote,
  toggleCodeBlock,
  toggleComment,
  insertTable,
  moveTableCell,
} from "./mdFormat.js";

function run(make: (s: Parameters<typeof toggleMarker>[0]) => ReturnType<typeof toggleMarker>) {
  return (view: import("@codemirror/view").EditorView): boolean => {
    const spec = make(view.state);
    if (!spec) return false;
    view.dispatch(spec);
    view.focus();
    return true;
  };
}

/**
 * Tab / Shift+Tab across table cells (FR-ed-07). Defers (returns false) when the
 * caret is not on a table row so normal indentation still happens, and while an
 * autocomplete popup is open so completion acceptance keeps working in a cell.
 */
function tableTab(dir: 1 | -1) {
  return (view: import("@codemirror/view").EditorView): boolean => {
    if (completionStatus(view.state) !== null) return false;
    const spec = moveTableCell(view.state, dir);
    if (!spec) return false;
    view.dispatch(spec);
    view.focus();
    return true;
  };
}

export const mdFormattingKeymap: KeyBinding[] = [
  // md-specific formatting chords. The *generic* editor chords (redo, line
  // moves, line delete, select-line / select-syntax, select-next-occurrence)
  // live in `commonEditorKeymap` below — they mean the same thing in a plain
  // text / code surface, so they must survive a non-Markdown document.
  { key: "Mod-Alt-b", run: run((s) => toggleMarker(s, "**")), mac: "Cmd-Alt-b" },
  { key: "Mod-Alt-i", run: run((s) => toggleMarker(s, "*")), mac: "Cmd-Alt-i" },
  { key: "Mod-Alt-c", run: run((s) => toggleMarker(s, "`")), mac: "Cmd-Alt-c" },
  { key: "Mod-k", run: run(insertLink), mac: "Cmd-k" },
  { key: "Mod-Enter", run: run(toggleTask), mac: "Cmd-Enter" },
  { key: "Mod-Alt-q", run: run(toggleQuote), mac: "Cmd-Alt-q" },
  { key: "Mod-Alt-f", run: run(toggleCodeBlock), mac: "Cmd-Alt-f" },
  { key: "Mod-1", run: run((s) => setHeading(s, 1)) },
  { key: "Mod-2", run: run((s) => setHeading(s, 2)) },
  { key: "Mod-3", run: run((s) => setHeading(s, 3)) },
  { key: "Mod-4", run: run((s) => setHeading(s, 4)) },
  { key: "Mod-5", run: run((s) => setHeading(s, 5)) },
  { key: "Mod-6", run: run((s) => setHeading(s, 6)) },
  // appendix A: Ctrl+0 = 转正文 (strip the ATX prefix). The top-row 0 belongs to
  // the editor; font-zoom reset is Ctrl+Numpad0 (see src/app/keymap.ts).
  { key: "Mod-0", run: run((s) => setHeading(s, 0)) },
  // appendix A: Ctrl+/ 注释. Editor-owned like the chords above (it needs the
  // live view); the comment form is the HTML comment per line, see mdFormat.
  { key: "Mod-/", run: run(toggleComment), mac: "Cmd-/" },
  // appendix A: 标题升/降 = Ctrl+Shift+. / Ctrl+Shift+,. CodeMirror resolves the
  // shifted punctuation spelling (`>`, `<`) back to the physical `.` / `,` key via
  // its keyCode fallback, so the binding is written with the *unshifted* key name
  // plus Shift — writing `Mod->` would only ever match a layout where `>` needs no
  // Shift. Editor-owned: it needs the live view, so it must not appear globally.
  { key: "Mod-Shift-.", run: run((s) => shiftHeading(s, 1)), mac: "Cmd-Shift-." },
  { key: "Mod-Shift-,", run: run((s) => shiftHeading(s, -1)), mac: "Cmd-Shift-," },
  // appendix A / FR-ed-07: Ctrl+Alt+T inserts a 3×3 table template.
  { key: "Mod-Alt-t", run: run(insertTable), mac: "Cmd-Alt-t" },
  // FR-ed-07: Tab / Shift+Tab jump between table cells. The binding returns false
  // off a table row, so indentation (indentWithTab, added after this keymap) is
  // unaffected everywhere else. It also yields while an autocomplete popup is
  // open, so completion acceptance keeps working inside a cell.
  { key: "Tab", run: tableTab(1) },
  { key: "Shift-Tab", run: tableTab(-1) },
];

/**
 * The *generic* editor chords a non-Markdown surface must keep — anything a
 * plain text / code file still wants. Split out of `mdFormattingKeymap` so the
 * kernel can mount them unconditionally (they are surface-independent) while
 * the md-only chords travel inside the doc-surface compartment.
 *
 * `Mod-Shift-k` (deleteLine) is here, not in `sublimeLineKeymap`: it is an
 * appendix-A shared chord for both keymap styles (see the comment there).
 */
export const commonEditorKeymap: KeyBinding[] = [
  // appendix A freezes 重做 as 「Ctrl+Y(及 Ctrl+Shift+Z)」 and the 编辑 menu prints
  // Ctrl+Shift+Z — but CodeMirror's `historyKeymap` only carries `Mod-y` with a
  // *mac* alias `Mod-Shift-z` (plus a linux-only `Ctrl-Shift-z`), so on Windows
  // Ctrl+Shift+Z was bound nowhere: the menu promised a dead chord (B57-1).
  // Written here rather than patched into the vendor table; this keymap is mounted
  // first, so the binding wins on every platform — in a Markdown surface and a
  // plain text / code surface alike.
  { key: "Mod-Shift-z", run: redo, preventDefault: true, mac: "Cmd-Shift-z" },
  // appendix A editor chords that CodeMirror implements directly. They live here
  // (not in the global keymap) because they need the editor view, and the
  // global handler would only be able to re-dispatch back into it.
  // Key names follow CodeMirror's own spelling (`ArrowUp`, not `Up`); a wrong
  // spelling is a silently dead binding, since the keymap table is exact-match.
  { key: "Mod-Shift-ArrowUp", run: moveLineUp, mac: "Cmd-Shift-ArrowUp" },
  { key: "Mod-Shift-ArrowDown", run: moveLineDown, mac: "Cmd-Shift-ArrowDown" },
  { key: "Mod-Shift-k", run: deleteLine, mac: "Cmd-Shift-k" },
  { key: "Mod-d", run: selectNextOccurrence, mac: "Cmd-d" },
  // appendix A / FR-ed-03: Ctrl+L 选行, Ctrl+Shift+M 扩到语法块（标题/段落/列表项）.
  // CodeMirror already ships both commands, they were just never bound: its own
  // defaults use `Alt-l` / `Mod-i`, which are not what the design doc froze.
  { key: "Mod-l", run: selectLine, mac: "Cmd-l" },
  { key: "Mod-Shift-m", run: selectParentSyntax, mac: "Cmd-Shift-m" },
];

/**
 * C-09 (04 §5.5): the chords the `sublime` keymap style adds over the `default`
 * style. This is the *editor-internal* half of the difference — every one of
 * these commands needs the live EditorView, so they must live in a CodeMirror
 * keymap (mounted by `kernel.ts` through the `lineKeymapCompartment`) and
 * cannot be global accelerators. The global tables (`SUBLIME_BINDINGS` /
 * `DEFAULT_BINDINGS` in app/keymap.ts) stay byte-identical; the difference the
 * user actually feels is here, and the 键位 view documents it through the
 * `sublimeOnly` rows of `keymapModel.ts`.
 *
 * 裁决 59 (C-09): the four chords are the §5.5 reference table, landed with
 * the frozen documented surface intact —
 *  - `Alt-ArrowUp` / `Alt-ArrowDown` → `moveLineUp` / `moveLineDown`. CodeMirror
 *    already binds them in its own `defaultKeymap` (the kernel installs it), so
 *    the *command* exists in both styles; binding them here for the sublime
 *    style pins them in the 键位 view (a documented row) without touching the
 *    default style's behaviour.
 *  - `Mod-Shift-d` → `copyLineDown` (mac `Cmd-Shift-d`): genuinely unbound
 *    before this work, on either style.
 *  - `Mod-Shift-Enter` → `insertBlankLine` (mac `Cmd-Shift-Enter`): §5.5 wrote
 *    `Mod+Enter`, but that chord is frozen to `edit.toggleTask` — menu accel,
 *    appendix A, the 键位 row and the `runCommand("edit.toggleTask")` path all
 *    agree, and toggleTask also fires on a plain `- item` list line
 *    (mdFormat.ts). Re-pointing it would silently break the documented surface.
 *    Sublime itself inserts a blank line with Ctrl+Enter / Ctrl+Shift+Enter, so
 *    `Mod-Shift-Enter` is the closest free chord (Ctrl+Enter is taken).
 *  - `Mod-Shift-k` → deleteLine is NOT here: it is already bound unconditionally
 *    in `mdFormattingKeymap` above (appendix A), so it is a shared chord, not a
 *    sublime-only difference.
 */
export const sublimeLineKeymap: KeyBinding[] = [
  { key: "Alt-ArrowUp", run: moveLineUp },
  { key: "Alt-ArrowDown", run: moveLineDown },
  { key: "Mod-Shift-d", run: copyLineDown, mac: "Cmd-Shift-d" },
  { key: "Mod-Shift-Enter", run: insertBlankLine, mac: "Cmd-Shift-Enter" },
];
