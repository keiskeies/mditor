/**
 * FR-set-02 (M8, B57): the *read-only* keymap model behind the Settings→键位 view
 * (design doc 附录 A + 「所有键位可在 Settings→Keymap 查看」).
 *
 * Why the model is derived instead of written out:
 *  - the *dispatching* tables (`SUBLIME_BINDINGS` for the global keymap,
 *    `mdFormattingKeymap` inside CodeMirror) are already the truth about which
 *    chord runs which behaviour; a hand-written second table would rot the first
 *    time a chord moves, and the list would then lie about a key that does
 *    nothing. The 全局 group is therefore generated from the live table, so every
 *    row here is a row that actually fires (and vice versa — the contract test
 *    fails if either side gains an entry the other does not know about);
 *  - the editor group *has* to be written out: CodeMirror bindings carry
 *    closures, not command ids, so the model is where the appendix-A wording
 *    lives. The contract test pins its `cmKey` set against `mdFormattingKeymap`
 *    (plus the frozen history chords), so a new editor chord without a
 *    documented row — or a documented row that is not bound — is a test failure.
 *
 * Also here: the `keymapStyle` seam (the table the global keymap actually uses)
 * and the per-platform display formatting that appendix A freezes.
 */
import { DEFAULT_BINDINGS, SUBLIME_BINDINGS, type KeyBinding } from "./keymap.js";

/** A CodeMirror key binding — the shape `mdKeys.ts` / `kernel.ts` use. */
export interface CmKeyBinding {
  key: string;
  mac?: string;
  linux?: string;
  win?: string;
}

/** One documented chord of one command. */
export interface KeymapChord {
  /** raw CodeMirror / accelerator spelling, used by the cross-table contract test */
  cmKey: string;
  /** appendix A display form on Win/Linux */
  win: string;
  /** appendix A display form on macOS */
  mac: string;
  /** true when appendix A freezes the other platforms as identical (Tab/Shift+Tab, F3) */
  sameElsewhere?: boolean;
}

export interface KeymapEntry {
  /** label source: the command-bus title when `id` is set, else `titleKey` */
  id?: string;
  titleKey?: string;
  chords: KeymapChord[];
  /** appendix A caveat printed under the row */
  noteKey?: string;
  /** context badge: 「编辑器」 for editor-owned, 「输入框」 for input-safe globals */
  scope?: "editor" | "input";
  /**
   * C-09 (04 §5.5): row present only under the `sublime` keymap style. The
   * global tables stay identical, so the *style* difference is carried by these
   * editor-context rows plus the matching `sublimeLineKeymap` chords the kernel
   * mounts. `keymapGroups("default")` filters them out; "sublime" shows them.
   */
  sublimeOnly?: boolean;
}

export interface KeymapGroup {
  id: string;
  titleKey: string;
  entries: KeymapEntry[];
}

/* ------------------------------------------------------------------ */
/* keymapStyle: which table the global keymap actually uses            */
/* ------------------------------------------------------------------ */

export type KeymapStyleName = "sublime" | "default";

/**
 * FR-set-02: the settings key selects the table the global keymap dispatches
 * from. The two *global accelerator* tables are intentionally identical — the
 * strong editor-context chords (deleteLine, moveLine, copyLineDown,
 * insertBlankLine) need the live EditorView, so they cannot be global
 * accelerators; they live in the CodeMirror keymap instead, and the real
 * `keymapStyle` difference is carried there (`sublimeLineKeymap` in mdKeys.ts,
 * mounted through `lineKeymapCompartment` in kernel.ts) plus the sublime-only
 * rows of the 键位 view. `DEFAULT_BINDINGS` stays where a future non-Sublime
 * *global* preset would live; the seam itself is real and consumed: `App.tsx`
 * resolves the table per keypress, and the behaviour test proves the selection
 * is what fires.
 */
export function bindingsForStyle(style: KeymapStyleName): KeyBinding[] {
  return style === "default" ? DEFAULT_BINDINGS : SUBLIME_BINDINGS;
}

/* ------------------------------------------------------------------ */
/* chord display: appendix A's per-platform forms                      */
/* ------------------------------------------------------------------ */

/**
 * Physical-key names, Win/Linux form. Appendix A prints a word/glyph rather than
 * the raw spelling (`PgUp`, `↑`, `Enter`, letters upper-case). `Numpad0`
 * deliberately keeps its qualifier: plain `0` is the heading command's chord, and
 * showing it twice would make the list lie.
 *
 * The Win/Linux column spells `Shift+` as a word because that is what the menu
 * bar prints and what appendix A's Win column says (`Ctrl+Shift+P`) — two
 * surfaces showing the same chord two ways is how users stop trusting both.
 */
function displayKeyName(key: string): string {
  switch (key) {
    case "PageUp":
      return "PgUp";
    case "PageDown":
      return "PgDn";
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    case "Enter":
      return "Enter";
    case "Space":
      return "Space";
    case "Delete":
      return "Del";
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}

/**
 * macOS key names: appendix A's mac column is glyphs (⌘↵) but keeps the *word*
 * Tab (its row says ⌃Tab), so Tab deliberately falls through to the plain name.
 *
 * PageUp/PageDown also stay words: appendix A only froze ⌃Tab for the tab chords
 * (the ⌘PgDn pair is our own equivalent, 裁决 7), and the unicode arrows for the
 * page keys are not in the bundled UI font — the exe smoke showed them as tofu
 * boxes, which is how a keymap list stops being readable (v1.0.13).
 */
function displayMacKeyName(key: string): string {
  switch (key) {
    case "Enter":
      return "↵";
    case "Space":
      return "␣";
    case "Delete":
      return "⌫";
    default:
      return displayKeyName(key);
  }
}

/** Win/Linux form of a global accelerator ("Mod+Shift+P" -> "Ctrl+Shift+P"). */
export function displayAccelerator(accel: string): string {
  const parts = accel.split("+");
  const key = parts.pop()!;
  const mods: string[] = [];
  if (parts.includes("Mod")) mods.push("Ctrl");
  if (parts.includes("Alt")) mods.push("Alt");
  if (parts.includes("Shift")) mods.push("Shift");
  // a bare key (F3, Tab) has no modifiers to join — no leading separator
  return (mods.length ? mods.join("+") + "+" : "") + displayKeyName(key);
}

/**
 * macOS form of a global accelerator. Appendix A's mac column concatenates the
 * modifier glyphs (⌘⇧P, ⌥⌘1) with ⌥ written before ⌘, as its own rows do.
 * `MAC_ACCEL_MAC` carries the handful whose mac form is not a mechanical
 * translation of the Windows chord: the tab chords are ⌃Tab / ⌃⇧Tab (appendix A
 * froze the control key, not ⌘, and it prints the word Tab), and the numpad zoom
 * reset is written ⌘0 because mac keyboards have no separate numpad qualifier to
 * promise.
 *
 * The ⌃Tab row is honest, not just decoration: `acceleratorMatches` treats `Mod`
 * as `ctrlKey || metaKey`, so on mac both Ctrl+Tab (appendix A's frozen form, and
 * the only one macOS does not swallow for the app switcher) and ⌘Tab dispatch
 * `tab.next` from the single `Mod+Tab` binding.
 */
const MAC_ACCEL_MAC: Record<string, string> = {
  "Mod+Tab": "⌃Tab",
  "Mod+Shift+Tab": "⌃⇧Tab",
  "Mod+Numpad0": "⌘0",
};

export function displayAcceleratorMac(accel: string): string {
  const fixed = MAC_ACCEL_MAC[accel];
  if (fixed) return fixed;
  const parts = accel.split("+");
  const key = parts.pop()!;
  let out = "";
  if (parts.includes("Alt")) out += "⌥";
  if (parts.includes("Mod")) out += "⌘";
  if (parts.includes("Shift")) out += "⇧";
  return out + displayMacKeyName(key);
}

/**
 * Win/Linux display of a CodeMirror key spelling. The two spellings that are
 * *not* what the user presses stay hidden here (B50/B53):
 *  - `<` / `>` never appear as bindings — the binding is written `Shift` plus the
 *    *unshifted* glyph because CodeMirror resolves the shifted punctuation
 *    through its keyCode fallback;
 *  - `NumpadEnter` is appendix A's plain Enter (its mac column 「⌘↵」).
 */
export function displayCmKey(cmKey: string): string {
  const parts = cmKey.split("-");
  const key = parts.pop()!;
  const mods = new Set(parts);
  const out: string[] = [];
  if (mods.has("Mod")) out.push("Ctrl");
  if (mods.has("Alt")) out.push("Alt");
  if (mods.has("Shift")) out.push("Shift");
  return out.join("+") + "+" + displayKeyName(mods.has("Numpad") && key === "Enter" ? "Enter" : key);
}

/** macOS display of a CodeMirror spelling (its `mac:` override wins). */
export function displayCmKeyMac(b: CmKeyBinding): string {
  const eff = b.mac ?? b.key;
  const parts = eff.split("-");
  const key = parts.pop()!;
  const mods = new Set(parts);
  let out = "";
  if (mods.has("Alt")) out += "⌥";
  if (mods.has("Mod") || mods.has("Cmd")) out += "⌘";
  if (mods.has("Shift")) out += "⇧";
  return out + displayMacKeyName(mods.has("Numpad") && key === "Enter" ? "Enter" : key);
}

/**
 * The two display columns for one entry, primary chosen by platform (macOS shows
 * ⌘ first). When appendix A freezes both columns as identical the secondary is
 * empty and the view prints 「同」 once.
 */
export function renderChords(e: KeymapEntry, platform: string): { primary: string; secondary: string; same: boolean } {
  const mac = platform === "macos";
  const primary = e.chords.map((c) => (mac ? c.mac : c.win)).join("  /  ");
  const same = e.chords.length > 0 && e.chords.every((c) => c.sameElsewhere);
  const secondary = same ? "" : e.chords.map((c) => (mac ? c.win : c.mac)).join("  /  ");
  return { primary, secondary, same };
}

/* ------------------------------------------------------------------ */
/* group 1: 全局 — generated from the dispatching table                */
/* ------------------------------------------------------------------ */

/**
 * Row order = appendix A's order. A command with several chords (tab.next =
 * Ctrl+Tab and Ctrl+PgDn; zoom-in = Ctrl+= and Ctrl+Shift+=) gets ONE row listing
 * both, because that is how appendix A documents the equivalents — and because
 * two rows for one command would read like two different features.
 */
const GLOBAL_ROW_ORDER: string[] = [
  "file.new",
  "file.open",
  "file.openFolder",
  "file.save",
  "file.saveAs",
  "file.saveAll",
  "tab.close",
  "window.close",
  // 《03》 R-06: sits by the two rows that *lose* a tab, which is where a reader
  // looks for the way to get one back (appendix A order follows suit).
  "tab.reopen",
  "tab.next",
  "tab.prev",
  "view.commandPalette",
  "view.quickOpen",
  "view.gotoLine",
  "view.gotoHeading",
  "view.toggleSidebar",
  "view.wordWrap",
  "view.focusMode",
  "view.modeSource",
  "view.modeSplit",
  "view.modeLive",
  "find.inDoc",
  "find.replace",
  "find.inFiles",
  "find.next",
  "find.prev",
  "view.zoomIn",
  "view.zoomOut",
  "view.zoomReset",
];

/**
 * commands whose global chord must still fire while a text box has focus.
 * Mirrors `INPUT_SAFE` in `keymap.ts` (which is the guard that actually decides);
 * the contract test compares the two sets so a badge cannot claim 「输入框」 for a
 * chord the guard drops, or hide one it lets through.
 */
const GLOBAL_INPUT_SAFE: ReadonlySet<string> = new Set([
  "Mod+Shift+P",
  "Mod+P",
  "Mod+Shift+F",
  "Mod+F",
  "Mod+H",
  "F3",
  "Shift+F3",
  "Mod+W",
  "Mod+Shift+W",
  "Mod+Shift+T",
  "Mod+N",
  "Mod+O",
  "Mod+S",
  "Mod+Shift+S",
  "Mod+B",
  "Mod+G",
  "Mod+R",
  "Mod+Alt+0",
  "Mod+Alt+1",
  "Mod+Alt+2",
  "Mod+Alt+3",
  "Mod+Tab",
  "Mod+Shift+Tab",
  "Mod+PageUp",
  "Mod+PageDown",
  "Alt+Z",
  "F11",
  "Mod+=",
  "Mod+Shift+=",
  "Mod+-",
  "Mod+Numpad0",
]);

/** appendix A caveats for the global rows that carry one */
const GLOBAL_NOTE_KEYS: Record<string, string> = {
  "tab.close": "keymap.note.tabClose",
  "window.close": "keymap.note.windowClose",
  "tab.reopen": "keymap.note.reopenClosed",
  "view.gotoHeading": "keymap.note.gotoHeading",
  "view.wordWrap": "keymap.note.wordWrap",
  "view.zoomIn": "keymap.note.zoomIn",
  "view.zoomReset": "keymap.note.zoomReset",
  "find.inDoc": "keymap.note.findPrefill",
  // appendix A printed this pair's mac column as ⌘G / ⌘⇧G, which contradicts its
  // own Goto Heading row (⌘R) and its Goto Line row (⌘G). The table binds F3 on
  // every platform, so the view shows F3 and says why (v1.0.13 correction).
  "find.next": "keymap.note.findNextPrev",
  "find.prev": "keymap.note.findNextPrev",
};

/**
 * chords the view prints with one column because both platforms show the same
 * thing. The bare Tab pair is the pair appendix A itself freezes that way (its row
 * literally says 同). `F11` joins for the mechanical reason: a modifier-less function
 * key has one spelling everywhere, so a second column would only repeat the first.
 * F3 deliberately does *not* qualify — appendix A gave that pair a different mac
 * column (⌘G, corrected in v1.0.13), so it has two real spellings to show.
 */
function appendixSame(win: string): boolean {
  return win === "Tab" || win === "Shift+Tab" || win === "F11";
}

export function globalKeymapEntries(style: KeymapStyleName = "sublime"): KeymapEntry[] {
  const byCommand = new Map<string, KeyBinding[]>();
  // generated from the table the global keymap *actually dispatches from*, so
  // the view reflects the selected keymapStyle rather than a fixed table
  for (const b of bindingsForStyle(style)) {
    const list = byCommand.get(b.command) ?? [];
    list.push(b);
    byCommand.set(b.command, list);
  }
  const out: KeymapEntry[] = [];
  for (const command of GLOBAL_ROW_ORDER) {
    const rows = byCommand.get(command);
    if (!rows) continue;
    let inputSafe = false;
    let editorOnly = false;
    const chords: KeymapChord[] = rows.map((r) => {
      const win = displayAccelerator(r.accelerator);
      if (GLOBAL_INPUT_SAFE.has(r.accelerator)) inputSafe = true;
      if (r.when === "editor") editorOnly = true;
      return { cmKey: r.accelerator, win, mac: displayAcceleratorMac(r.accelerator), sameElsewhere: appendixSame(win) };
    });
    const entry: KeymapEntry = { id: command, chords, scope: editorOnly ? "editor" : inputSafe ? "input" : undefined };
    if (GLOBAL_NOTE_KEYS[command]) entry.noteKey = GLOBAL_NOTE_KEYS[command];
    out.push(entry);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* groups 2–3: 编辑器上下文 — appendix A's wording                     */
/* ------------------------------------------------------------------ */

/**
 * 撤销/重做 come from CodeMirror's own `historyKeymap` (which the kernel
 * installs), not from `mdFormattingKeymap`; appendix A freezes the row as
 * 「Ctrl+Z / Ctrl+Y(及 Ctrl+Shift+Z) | ⌘Z / ⌘⇧Z」. The model splits it into the two
 * commands it actually is (so the row titles come from the command bus and the
 * menu's own 撤销/重做 accels can be checked against it), and the contract test
 * checks the three chord spellings against `historyKeymap` — the view cannot
 * claim a chord the editor does not bind.
 */
const HISTORY_CM_KEYS = ["Mod-z", "Mod-y", "Mod-Shift-z"];

/**
 * Every row here is a CodeMirror binding: the `cmKey` is the table's own spelling
 * (contract-tested against `mdFormattingKeymap` / `historyKeymap`), the two
 * display columns are appendix A's wording. Rows whose behaviour is also a
 * command-bus command carry `id` so the label comes from the bus (one name per
 * behaviour across menu / palette / this list); the rest carry a `titleKey`
 * because they exist only as editor chords (no bus command to name them).
 */
const EDITOR_ENTRIES: KeymapEntry[] = [
  { id: "edit.undo", chords: [{ cmKey: HISTORY_CM_KEYS[0]!, win: "Ctrl+Z", mac: "⌘Z" }] },
  {
    id: "edit.redo",
    chords: [
      { cmKey: HISTORY_CM_KEYS[1]!, win: "Ctrl+Y", mac: "⌘Y" },
      { cmKey: HISTORY_CM_KEYS[2]!, win: "Ctrl+Shift+Z", mac: "⌘⇧Z" },
    ],
    noteKey: "keymap.note.redoHistory",
  },
  { id: "edit.bold", chords: [{ cmKey: "Mod-Alt-b", win: "Ctrl+Alt+B", mac: "⌥⌘B" }] },
  { id: "edit.italic", chords: [{ cmKey: "Mod-Alt-i", win: "Ctrl+Alt+I", mac: "⌥⌘I" }] },
  { id: "edit.inlineCode", chords: [{ cmKey: "Mod-Alt-c", win: "Ctrl+Alt+C", mac: "⌥⌘C" }] },
  { id: "edit.link", chords: [{ cmKey: "Mod-k", win: "Ctrl+K", mac: "⌘K" }] },
  {
    id: "edit.toggleTask",
    chords: [{ cmKey: "Mod-Enter", win: "Ctrl+Enter", mac: "⌘↵" }],
    noteKey: "keymap.note.task",
  },
  { titleKey: "keymap.cmd.quote", chords: [{ cmKey: "Mod-Alt-q", win: "Ctrl+Alt+Q", mac: "⌥⌘Q" }], noteKey: "keymap.note.quote" },
  { titleKey: "keymap.cmd.codeBlock", chords: [{ cmKey: "Mod-Alt-f", win: "Ctrl+Alt+F", mac: "⌥⌘F" }] },
  {
    titleKey: "keymap.cmd.headingN",
    chords: [1, 2, 3, 4, 5, 6].map((n) => ({ cmKey: `Mod-${n}`, win: `Ctrl+${n}`, mac: `⌘${n}` })),
    noteKey: "keymap.note.headings",
  },
  { id: "edit.paragraph", chords: [{ cmKey: "Mod-0", win: "Ctrl+0", mac: "⌘0" }], noteKey: "keymap.note.paragraph" },
  { id: "edit.headingUp", chords: [{ cmKey: "Mod-Shift-.", win: "Ctrl+Shift+.", mac: "⌘⇧." }], noteKey: "keymap.note.headingShift" },
  { id: "edit.headingDown", chords: [{ cmKey: "Mod-Shift-,", win: "Ctrl+Shift+,", mac: "⌘⇧," }], noteKey: "keymap.note.headingShift" },
  { id: "edit.toggleComment", chords: [{ cmKey: "Mod-/", win: "Ctrl+/", mac: "⌘/" }], noteKey: "keymap.note.comment" },
  {
    titleKey: "keymap.cmd.moveLine",
    chords: [
      { cmKey: "Mod-Shift-ArrowUp", win: "Ctrl+Shift+↑", mac: "⌘⇧↑" },
      { cmKey: "Mod-Shift-ArrowDown", win: "Ctrl+Shift+↓", mac: "⌘⇧↓" },
    ],
  },
  {
    // C-09 (04 §5.5): the sublime preset's Alt+↑/↓ (CM6's own moveLine
    // commands). A separate row rather than extra chords on the shared
    // moveLine row, so `sublimeOnly` can gate it cleanly — the two styles
    // diff by whole rows, not by chords inside a row.
    titleKey: "keymap.cmd.moveLineAlt",
    chords: [
      { cmKey: "Alt-ArrowUp", win: "Alt+↑", mac: "⌥↑" },
      { cmKey: "Alt-ArrowDown", win: "Alt+↓", mac: "⌥↓" },
    ],
    noteKey: "keymap.note.moveLineAlt",
    sublimeOnly: true,
  },
  { titleKey: "keymap.cmd.deleteLine", chords: [{ cmKey: "Mod-Shift-k", win: "Ctrl+Shift+K", mac: "⌘⇧K" }] },
  {
    // C-09 (04 §5.5): copy line down, sublime-only. CodeMirror already ships
    // copyLineDown; the chord was simply never bound outside the sublime preset.
    titleKey: "keymap.cmd.copyLineDown",
    chords: [{ cmKey: "Mod-Shift-d", win: "Ctrl+Shift+D", mac: "⌘⇧D" }],
    sublimeOnly: true,
  },
  {
    // C-09 (04 §5.5): insert a blank line below, sublime-only. §5.5 wrote
    // `Mod+Enter`, but that chord is frozen to edit.toggleTask (menu accel,
    // appendix A, the 键位 row) — 裁决 59 moves it to Mod+Shift+Enter, the
    // closest free chord and the same family Sublime itself uses (Ctrl+Enter /
    // Ctrl+Shift+Enter). See `sublimeLineKeymap` in mdKeys.ts.
    titleKey: "keymap.cmd.insertBlankLine",
    chords: [{ cmKey: "Mod-Shift-Enter", win: "Ctrl+Shift+Enter", mac: "⌘⇧↵" }],
    noteKey: "keymap.note.insertBlankLine",
    sublimeOnly: true,
  },
  { titleKey: "keymap.cmd.selectNext", chords: [{ cmKey: "Mod-d", win: "Ctrl+D", mac: "⌘D" }], noteKey: "keymap.note.selectNext" },
  { id: "edit.selectLine", chords: [{ cmKey: "Mod-l", win: "Ctrl+L", mac: "⌘L" }], noteKey: "keymap.note.selectLine" },
  { id: "edit.selectSyntax", chords: [{ cmKey: "Mod-Shift-m", win: "Ctrl+Shift+M", mac: "⌘⇧M" }] },
  { id: "edit.insertTable", chords: [{ cmKey: "Mod-Alt-t", win: "Ctrl+Alt+T", mac: "⌥⌘T" }], noteKey: "keymap.note.insertTable" },
];

for (const entry of EDITOR_ENTRIES) entry.scope = "editor";

/** 表格 rows are split out because appendix A groups them under FR-ed-07 */
const TABLE_ENTRIES: KeymapEntry[] = [
  {
    titleKey: "keymap.cmd.tableTab",
    chords: [
      { cmKey: "Tab", win: "Tab", mac: "Tab", sameElsewhere: true },
      { cmKey: "Shift-Tab", win: "Shift+Tab", mac: "Shift+Tab", sameElsewhere: true },
    ],
    noteKey: "keymap.note.tableTab",
    scope: "editor",
  },
];

/**
 * C-09: the editor-context rows for a style. "default" drops the `sublimeOnly`
 * rows so the 键位 view shows the *real* difference between the two presets;
 * "sublime" (the default argument — the product's shipped keymap style) shows
 * every row. The contract test reads the sublime set, which is the view a fresh
 * install shows.
 */
export function editorKeymapEntries(style: KeymapStyleName = "sublime"): KeymapEntry[] {
  return style === "sublime" ? EDITOR_ENTRIES : EDITOR_ENTRIES.filter((e) => !e.sublimeOnly);
}

export function tableKeymapEntries(): KeymapEntry[] {
  return TABLE_ENTRIES;
}

/** the frozen history chords, exported for the contract test */
export function historyCmKeys(): string[] {
  return HISTORY_CM_KEYS;
}

/** the chords the model says are input-safe, for the guard-vs-badge contract test */
export function documentedInputSafeAccels(): string[] {
  return [...GLOBAL_INPUT_SAFE];
}

/** every editor/table chord spelling for a style, for the cross-table contract test */
export function documentedEditorCmKeys(style: KeymapStyleName = "sublime"): string[] {
  return [...editorKeymapEntries(style), ...TABLE_ENTRIES].flatMap((en) => en.chords.map((c) => c.cmKey));
}

/**
 * The rows for the Settings→键位 view, in group order 全局 / 编辑器上下文 /
 * 表格. `platform` only decides which column is primary (see `renderChords`).
 */
export function keymapGroups(style: KeymapStyleName = "sublime"): KeymapGroup[] {
  return [
    { id: "global", titleKey: "keymap.group.global", entries: globalKeymapEntries(style) },
    { id: "editor", titleKey: "keymap.group.editor", entries: editorKeymapEntries(style) },
    { id: "table", titleKey: "keymap.group.table", entries: TABLE_ENTRIES },
  ];
}
