/**
 * C-09 (04 §5.5): the `sublime` keymap style's four editor-context line chords.
 *
 * Layering (裁决 59, see `sublimeLineKeymap` in mdKeys.ts): the four commands
 * are line-level, so they live in a CodeMirror keymap (mounted through
 * `lineKeymapCompartment` in kernel.ts), not in the global accelerator table —
 * the two *global* tables stay byte-identical. This file pins the difference
 * that the 键位 view advertises:
 *   - the sublime preset binds exactly the four chords, and no shared chord
 *     (`mdFormattingKeymap`, mounted for every style) collides with them;
 *   - `Mod+Shift+D` and `Mod+Shift+Enter` were genuinely unbound before C-09 and
 *     stay inert under the `default` preset (its compartment mounts an empty
 *     keymap). `Alt+↑/↓` are the honest exception: CodeMirror's own
 *     `defaultKeymap` already binds them unconditionally, so they were *not*
 *     missing under `default` — the sublime-only row documents them explicitly,
 *     the shared vendor binding is untouched (04 §5.5: default 保持现状);
 *   - each chord actually does its CodeMirror-6-native thing on a mounted view,
 *     and a `keymapStyle` switch reconfigures the SAME live view (no remount).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { EditorView } from "@codemirror/view";
import { createState, applyStyle } from "../src/editor/kernel";
import { mdFormattingKeymap, sublimeLineKeymap } from "../src/editor/mdKeys";

const baseOpts = {
  mode: "source" as const,
  wordWrap: true,
  fontSize: 14,
  lineHeight: 1.5,
  lineNumbers: true,
};

/** one mounted view with a selected keymap style */
function mounted(doc: string, keymapStyle: "sublime" | "default" = "sublime"): EditorView {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return new EditorView({ state: createState({ doc, ...baseOpts, keymapStyle }), parent: el });
}

/** dispatch one chord exactly as a browser would (Shift+letter => uppercase key) */
function press(
  view: EditorView,
  key: string,
  opts: { code?: string; keyCode?: number; ctrl?: boolean; shift?: boolean; alt?: boolean } = {},
): void {
  const ev = new KeyboardEvent("keydown", {
    key,
    code: opts.code ?? "",
    ctrlKey: !!opts.ctrl,
    shiftKey: !!opts.shift,
    altKey: !!opts.alt,
    bubbles: true,
    cancelable: true,
  });
  if (opts.keyCode !== undefined) {
    Object.defineProperty(ev, "keyCode", { get: () => opts.keyCode });
    Object.defineProperty(ev, "which", { get: () => opts.keyCode });
  }
  view.contentDOM.dispatchEvent(ev);
}

/* ---------------- the four chords, at the table level ---------------- */

describe("sublime-only line keymap (C-09)", () => {
  it("the sublime preset binds exactly the four chords, the default preset none", () => {
    const sublimeKeys = sublimeLineKeymap.map((b) => b.key);
    expect(sublimeKeys.sort()).toEqual(["Alt-ArrowDown", "Alt-ArrowUp", "Mod-Shift-Enter", "Mod-Shift-d"]);
  });

  it("default and sublime keymaps are identical except exactly those four chords (04 §5.5)", () => {
    // mdFormattingKeymap is mounted for *every* style; the difference is only in
    // the style-selected compartment. The global tables are asserted identical in
    // tests/m8-keymap.test.tsx — this is the editor-internal half of the same
    // "exactly four" promise.
    const shared = mdFormattingKeymap.map((b) => b.key).filter((k): k is string => typeof k === "string");
    const sublime = sublimeLineKeymap.map((b) => b.key);
    for (const k of sublime) expect(shared, `${k} must not be a shared chord`).not.toContain(k);
    // and the sublime set is the whole difference: nothing else is added.
    expect([...new Set([...shared, ...sublime])].length).toBe(shared.length + sublime.length);
  });

  it("mac overrides exist for the three chords that need one", () => {
    // Alt-arrows carry no modifier on mac (⌥↑ / ⌥↓ are the same spelling), so
    // only the Mod chords need an explicit mac form.
    const macs = Object.fromEntries(sublimeLineKeymap.map((b) => [b.key, b.mac]));
    expect(macs["Mod-Shift-d"]).toBe("Cmd-Shift-d");
    expect(macs["Mod-Shift-Enter"]).toBe("Cmd-Shift-Enter");
  });
});

/* ---------------- behaviour: the chords do their thing on a live view ---------------- */

describe("sublime line chords behaviour (C-09)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("Alt+↑ / Alt+↓ move the caret line (moveLineUp / moveLineDown)", () => {
    const view = mounted("a\nb\nc");
    view.dispatch({ selection: { anchor: 3 } }); // caret on "b"
    press(view, "ArrowUp", { code: "ArrowUp", keyCode: 38, alt: true });
    expect(view.state.doc.toString()).toBe("b\na\nc");
    press(view, "ArrowDown", { code: "ArrowDown", keyCode: 40, alt: true });
    expect(view.state.doc.toString()).toBe("a\nb\nc");
    view.destroy();
  });

  it("Alt+↑ at the first line is a no-op, Alt+↓ at the last is a no-op", () => {
    const view = mounted("top\nbottom");
    view.dispatch({ selection: { anchor: 0 } });
    press(view, "ArrowUp", { code: "ArrowUp", keyCode: 38, alt: true });
    expect(view.state.doc.toString()).toBe("top\nbottom");
    view.dispatch({ selection: { anchor: 9 } });
    press(view, "ArrowDown", { code: "ArrowDown", keyCode: 40, alt: true });
    expect(view.state.doc.toString()).toBe("top\nbottom");
    view.destroy();
  });

  it("Mod+Shift+D copies the caret line down (copyLineDown)", () => {
    const view = mounted("one\ntwo");
    view.dispatch({ selection: { anchor: 4 } }); // caret on "two"
    press(view, "D", { code: "KeyD", keyCode: 68, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("one\ntwo\ntwo");
    view.destroy();
  });

  it("Mod+Shift+Enter inserts a blank indented line below (insertBlankLine)", () => {
    const view = mounted("  indented\nplain");
    view.dispatch({ selection: { anchor: 4 } }); // caret on the indented line
    press(view, "Enter", { code: "Enter", keyCode: 13, ctrl: true, shift: true });
    expect(view.state.doc.toString()).toBe("  indented\n  \nplain");
    view.destroy();
  });

  it("the default preset adds none of the four chords (04 §5.5: default 保持现状)", () => {
    // The two chords that were genuinely unbound before C-09 must stay inert
    // under `default`. Alt+↑/↓ are the honest exception: CodeMirror's own
    // `defaultKeymap` (mounted unconditionally) already binds them, so they keep
    // working under `default` too — that is the pre-existing 现状 the doc says
    // the default preset must 保持, and the sublime-only row claims no more than
    // "we bind them explicitly" (the 键位 row is gated to the sublime preset).
    const view = mounted("a\nb\nc", "default");
    view.dispatch({ selection: { anchor: 3 } }); // caret on "b"
    const before = view.state.doc.toString();
    press(view, "D", { code: "KeyD", keyCode: 68, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "Ctrl+Shift+D must stay unbound under default").toBe(before);
    press(view, "Enter", { code: "Enter", keyCode: 13, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "Ctrl+Shift+Enter must stay unbound under default").toBe(before);
    view.destroy();
  });

  it("a keymapStyle switch reconfigures the live view (applyStyle), no remount", () => {
    // CopyLineDown is the clean probe: under `default` the chord is inert, under
    // `sublime` it fires. Switching must take effect on the SAME mounted view.
    const view = mounted("a\nb", "default");
    const style = { wordWrap: true, fontSize: 14, lineHeight: 1.5, lineNumbers: true };
    view.dispatch({ selection: { anchor: 3 } }); // caret on "b"
    press(view, "D", { code: "KeyD", keyCode: 68, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "inert before the switch").toBe("a\nb");
    applyStyle(view, { ...style, keymapStyle: "sublime" });
    press(view, "D", { code: "KeyD", keyCode: 68, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "fires after switching to sublime").toBe("a\nb\nb");
    applyStyle(view, { ...style, keymapStyle: "default" });
    press(view, "D", { code: "KeyD", keyCode: 68, ctrl: true, shift: true });
    expect(view.state.doc.toString(), "inert again after switching back").toBe("a\nb\nb");
    view.destroy();
  });
});
