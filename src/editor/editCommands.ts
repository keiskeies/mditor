/**
 * edit.* command registration (M2). Menus / palette / keymap all route through
 * the command bus; each command operates on the *active* tab's editor session
 * (design doc §4.1 command bus).
 */
import { commands } from "../app/commands.js";
import { useTabs, useUi } from "../app/stores.js";
import { isActiveMdDoc } from "../app/mdDocGate.js";
import { t } from "../i18n/index.js";
import { insertImageFlow } from "./imagePaste.js";
import { editorSessions } from "./sessions.js";
import {
  toggleMarker,
  setHeading,
  shiftHeading,
  toggleTask,
  insertLink,
  toggleComment,
  insertTable,
  alignTableColumn,
  insertTableRow,
  insertTableColumn,
  deleteTableRow,
  deleteTableColumn,
  trimTrailingWhitespace,
  type TrimOutcome,
} from "./mdFormat.js";
import { undo, redo, selectLine, selectParentSyntax } from "@codemirror/commands";
import type { StateCommand } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

function activeId(): string | null {
  return useTabs.getState().activeId;
}

/** dispatch a pure state→spec formatter onto the active editor */
function formatWith(make: (state: EditorView["state"]) => ReturnType<typeof toggleMarker>): void {
  const id = activeId();
  if (!id) return;
  editorSessions.withView(id, (view) => {
    const spec = make(view.state);
    if (!spec) return;
    view.dispatch(spec);
    view.focus();
  });
}

function withHistory(fn: (view: EditorView) => void): void {
  const id = activeId();
  if (!id) return;
  editorSessions.withView(id, (view) => {
    fn(view);
    view.focus();
  });
}

/**
 * run a CodeMirror StateCommand (selection-only, no doc change) against the
 * active editor — FR-ed-03 `Ctrl+L` 选行 / `Ctrl+Shift+M` 扩到语法块.
 * A StateCommand takes `{state, dispatch}` (the view satisfies it) and reports
 * whether it did anything, so the bus command cannot observe a spec.
 */
function runStateCommand(cmd: StateCommand): void {
  const id = activeId();
  if (!id) return;
  editorSessions.withView(id, (view) => {
    cmd(view);
    view.focus();
  });
}

export function registerEditCommands(): void {
  const hasEditor = () => {
    const id = activeId();
    return id !== null && editorSessions.has(id);
  };
  // 「纯文本编辑」: the Markdown *syntax* formatters (heading/bold/italic/
  // task/table/quote/comment/image…) rewrite syntax the plain surface does not
  // render. They stay visible but greyed on a non-Markdown doc (FR-nav-06).
  const hasMdEditor = () => hasEditor() && isActiveMdDoc();

  commands.register({ id: "edit.undo", titleKey: "cmd.undo", run: () => withHistory(undo), enabled: hasEditor });
  commands.register({ id: "edit.redo", titleKey: "cmd.redo", run: () => withHistory(redo), enabled: hasEditor });

  commands.register({
    id: "edit.bold",
    titleKey: "cmd.bold",
    run: () => formatWith((s) => toggleMarker(s, "**")),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.italic",
    titleKey: "cmd.italic",
    run: () => formatWith((s) => toggleMarker(s, "*")),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.inlineCode",
    titleKey: "cmd.inlineCode",
    run: () => formatWith((s) => toggleMarker(s, "`")),
    enabled: hasMdEditor,
  });
  commands.register({ id: "edit.link", titleKey: "cmd.link", run: () => formatWith(insertLink), enabled: hasMdEditor });
  commands.register({
    id: "edit.toggleTask",
    titleKey: "cmd.toggleTask",
    run: () => formatWith(toggleTask),
    enabled: hasMdEditor,
  });

  for (let lvl = 1; lvl <= 6; lvl++) {
    commands.register({
      id: `edit.heading${lvl}`,
      titleKey: `cmd.heading${lvl}`,
      run: () => formatWith((s) => setHeading(s, lvl)),
      enabled: hasMdEditor,
    });
  }
  // appendix A: "标题 1..6/正文 — Ctrl+1..6；Ctrl+0 转正文"
  commands.register({
    id: "edit.paragraph",
    titleKey: "cmd.paragraph",
    run: () => formatWith((s) => setHeading(s, 0)),
    enabled: hasMdEditor,
  });
  // appendix A: "注释 — Ctrl+/" (HTML comment per line, see mdFormat.toggleComment)
  commands.register({
    id: "edit.toggleComment",
    titleKey: "cmd.comment",
    run: () => formatWith(toggleComment),
    enabled: hasMdEditor,
  });
  // appendix A: "标题升/降 — Ctrl+Shift+. / Ctrl+Shift+,"
  commands.register({
    id: "edit.headingUp",
    titleKey: "cmd.headingUp",
    run: () => formatWith((s) => shiftHeading(s, 1)),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.headingDown",
    titleKey: "cmd.headingDown",
    run: () => formatWith((s) => shiftHeading(s, -1)),
    enabled: hasMdEditor,
  });
  // FR-ed-03: "Ctrl+L 选行 / Ctrl+Shift+M 扩到语法块" — selection-only commands,
  // bound in the editor keymap (mdKeys) and mirrored on the bus for palette/menu.
  // Select syntax is meaning-agnostic (it works on any parse tree), so it stays
  // enabled for a plain document too.
  commands.register({
    id: "edit.selectLine",
    titleKey: "cmd.selectLine",
    run: () => runStateCommand(selectLine),
    enabled: hasEditor,
  });
  commands.register({
    id: "edit.selectSyntax",
    titleKey: "cmd.selectSyntax",
    run: () => runStateCommand(selectParentSyntax),
    enabled: hasEditor,
  });
  // FR-ed-07: Ctrl+Alt+T inserts a 3x3 table template (also bound in mdKeys).
  commands.register({
    id: "edit.insertTable",
    titleKey: "cmd.insertTable",
    run: () => formatWith(insertTable),
    enabled: hasMdEditor,
  });
  // C-10 (design doc §5.6): table alignment and row/column editing. Grouped
  // under a uniform `edit.table.*` prefix — the palette's PREFIX_GROUP route
  // `edit.*` to the 编辑 category automatically, and the menu rows below mirror
  // the same ids. 裁决 41 freezes appendix A, so none of these carry an
  // accelerator (same precedent as edit.insertImage / edit.trimTrailingWhitespace).
  // All six use `formatWith`, which dispatches the pure spec onto the active
  // editor and no-ops (returns null) when the caret is not on a table.
  commands.register({
    id: "edit.table.alignLeft",
    titleKey: "cmd.tableAlignLeft",
    run: () => formatWith((s) => alignTableColumn(s, "left")),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.alignCenter",
    titleKey: "cmd.tableAlignCenter",
    run: () => formatWith((s) => alignTableColumn(s, "center")),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.alignRight",
    titleKey: "cmd.tableAlignRight",
    run: () => formatWith((s) => alignTableColumn(s, "right")),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.insertRowAbove",
    titleKey: "cmd.tableInsertRowAbove",
    run: () => formatWith((s) => insertTableRow(s, -1)),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.insertRowBelow",
    titleKey: "cmd.tableInsertRowBelow",
    run: () => formatWith((s) => insertTableRow(s, 1)),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.insertColBefore",
    titleKey: "cmd.tableInsertColBefore",
    run: () => formatWith((s) => insertTableColumn(s, -1)),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.insertColAfter",
    titleKey: "cmd.tableInsertColAfter",
    run: () => formatWith((s) => insertTableColumn(s, 1)),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.deleteRow",
    titleKey: "cmd.tableDeleteRow",
    run: () => formatWith(deleteTableRow),
    enabled: hasMdEditor,
  });
  commands.register({
    id: "edit.table.deleteCol",
    titleKey: "cmd.tableDeleteCol",
    run: () => formatWith(deleteTableColumn),
    enabled: hasMdEditor,
  });
  // FR-ed-11 (P2): 行尾空格清理. One undo group (a single dispatch), scope-aware
  // (selection when it spans lines, otherwise the buffer), and the toast reports
  // what was *kept* as well as what was deleted — see `trimTrailingWhitespace`.
  // Meaning-agnostic: trimming is a hygiene edit every text file wants.
  commands.register({
    id: "edit.trimTrailingWhitespace",
    titleKey: "cmd.trimTrailing",
    run: () => trimTrailing(),
    enabled: hasEditor,
  });
  // 《03》 R-07: 插入图片. No accelerator — 裁决 41 freezes 附录 A, so new
  // commands ship menu/palette-only (precedent: edit.trimTrailingWhitespace,
  // view.exportHtml, view.typewriterMode all register without accel).
  // titleKey reuses the pre-existing `edit.insertImage` copy.
  commands.register({
    id: "edit.insertImage",
    titleKey: "edit.insertImage",
    run: () => void insertImageFlow(activeId()),
    enabled: hasMdEditor,
  });
}

/**
 * Run the trim on the active editor and report it.
 *
 * Three outcomes matter to the user and each gets its own message:
 *  - something deleted → success, with the count and the scope;
 *  - nothing deletable but protected runs exist → info, saying so, because
 *    "already clean" while spaces are visible on screen would be a lie (they are
 *    markdown hard breaks / code-block text the preview still shows);
 *  - nothing at all → info, "already clean".
 */
function trimTrailing(): void {
  const id = activeId();
  if (!id) return;
  editorSessions.withView(id, (view) => {
    const outcome: TrimOutcome = trimTrailingWhitespace(view.state);
    if (!outcome.spec) {
      const kept = outcome.keptHardBreaks + outcome.keptFenceRuns;
      useUi
        .getState()
        .toast({ kind: "info", msg: kept > 0 ? t("toast.trimProtected", { n: String(kept) }) : t("toast.trimClean") });
      view.focus();
      return;
    }
    view.dispatch(outcome.spec);
    view.focus();
    useUi.getState().toast({
      kind: "success",
      msg: t(outcome.scope === "selection" ? "toast.trimmedSelection" : "toast.trimmed", {
        n: String(outcome.removedChars),
      }),
    });
  });
}
