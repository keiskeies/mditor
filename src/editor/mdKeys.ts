/**
 * Markdown formatting keymap inside the editor (design doc appendix A).
 * Note: Ctrl+B is *sidebar* globally (Sublime convention); inside the editor
 * bold is Ctrl+Alt+B, and the palette/menu still exposes edit.bold which
 * dispatches to the focused editor. Heading levels use Ctrl+1..6 (free in
 * editor context because global Ctrl+1 is not bound).
 */
import type { KeyBinding } from "@codemirror/view";
import { moveLineDown, moveLineUp, deleteLine, selectLine, selectParentSyntax, redo } from "@codemirror/commands";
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
  // appendix A freezes 重做 as 「Ctrl+Y(及 Ctrl+Shift+Z)」 and the 编辑 menu prints
  // Ctrl+Shift+Z — but CodeMirror's `historyKeymap` only carries `Mod-y` with a
  // *mac* alias `Mod-Shift-z` (plus a linux-only `Ctrl-Shift-z`), so on Windows
  // Ctrl+Shift+Z was bound nowhere: the menu promised a dead chord (B57-1).
  // Written here rather than patched into the vendor table; this keymap is mounted
  // first, so the binding wins on every platform.
  { key: "Mod-Shift-z", run: redo, preventDefault: true, mac: "Cmd-Shift-z" },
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
