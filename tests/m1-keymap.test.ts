import { describe, it, expect, vi, beforeEach } from "vitest";
import { acceleratorMatches, attachGlobalKeymap, SUBLIME_BINDINGS, type KeyBinding } from "../src/app/keymap";
import { commands, runCommand } from "../src/app/commands";

function keyEvent(init: { key: string; ctrl?: boolean; shift?: boolean; alt?: boolean; code?: string }): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: init.key,
    code: init.code,
    ctrlKey: init.ctrl,
    metaKey: false,
    shiftKey: init.shift,
    altKey: init.alt,
    bubbles: true,
    cancelable: true,
  });
}

describe("accelerator matching", () => {
  it("Mod+Shift+P matches ctrl+shift+p only", () => {
    const b = "Mod+Shift+P";
    expect(acceleratorMatches(b, keyEvent({ key: "p", ctrl: true, shift: true }))).toBe(true);
    const metaEv = new KeyboardEvent("keydown", { key: "P", metaKey: true, shiftKey: true });
    expect(acceleratorMatches(b, metaEv)).toBe(true);
    expect(acceleratorMatches(b, keyEvent({ key: "p", ctrl: true }))).toBe(false);
    expect(acceleratorMatches(b, keyEvent({ key: "p", ctrl: true, shift: true, alt: true }))).toBe(false);
  });
  it("Mod+- matches minus", () => {
    expect(acceleratorMatches("Mod+-", keyEvent({ key: "-", ctrl: true }))).toBe(true);
    expect(acceleratorMatches("Mod+-", keyEvent({ key: "=", ctrl: true }))).toBe(false);
  });
  it("Mod+Tab and Mod+Digit0", () => {
    expect(acceleratorMatches("Mod+Tab", keyEvent({ key: "Tab", ctrl: true }))).toBe(true);
    expect(acceleratorMatches("Mod+Digit0", keyEvent({ key: "0", code: "Digit0", ctrl: true }))).toBe(true);
  });
  it("zoom-in accepts the shifted and numpad spellings of the same key", () => {
    // Ctrl+= , Ctrl+Shift+= and Ctrl++ are the same physical reach on a US
    // keyboard; all three must land on view.zoomIn (Sublime's own chord is
    // Ctrl+Shift+=).
    expect(acceleratorMatches("Mod+=", keyEvent({ key: "=", ctrl: true }))).toBe(true);
    expect(acceleratorMatches("Mod+Shift+=", keyEvent({ key: "+", ctrl: true, shift: true }))).toBe(true);
    expect(acceleratorMatches("Mod+=", keyEvent({ key: "+", code: "NumpadAdd", ctrl: true, shift: true }))).toBe(false);
    expect(acceleratorMatches("Mod+Shift+=", keyEvent({ key: "+", code: "NumpadAdd", ctrl: true, shift: true }))).toBe(true);
    expect(acceleratorMatches("Mod+-", keyEvent({ key: "_", ctrl: true, shift: true }))).toBe(false);
    expect(acceleratorMatches("Mod+-", keyEvent({ key: "-", ctrl: true }))).toBe(true);
  });
  it("appendix A aliases every zoom spelling to one command", () => {
    const zoom = SUBLIME_BINDINGS.filter((b) => b.command.startsWith("view.zoom"));
    expect(zoom.map((b) => b.accelerator).sort()).toEqual(
      // Ctrl+0 is appendix A's "转正文" (editor keymap), so zoom reset is the
      // numpad spelling plus a laptop-friendly Ctrl+Alt+0 alias — exactly as the
      // frozen appendix A note prescribes.
      ["Mod+Alt+0", "Mod+Numpad0", "Mod+Shift+=", "Mod+-", "Mod+="].sort(),
    );
  });
  it("Ctrl+0 (top row) and Ctrl+Numpad0 are distinct chords", () => {
    expect(acceleratorMatches("Mod+Numpad0", keyEvent({ key: "0", code: "Numpad0", ctrl: true }))).toBe(true);
    expect(acceleratorMatches("Mod+Numpad0", keyEvent({ key: "0", code: "Digit0", ctrl: true }))).toBe(false);
    // the laptop alias is a different chord entirely and needs Alt
    expect(acceleratorMatches("Mod+Alt+0", keyEvent({ key: "0", code: "Digit0", ctrl: true, alt: true }))).toBe(true);
    expect(acceleratorMatches("Mod+Alt+0", keyEvent({ key: "0", code: "Digit0", ctrl: true }))).toBe(false);
  });
});

describe("global keymap attach", () => {
  beforeEach(() => commands.list().forEach((c) => commands.unregister(c.id)));

  it("runs the bound command", () => {
    const fn = vi.fn();
    commands.register({ id: "test.run", titleKey: "test.run", run: fn });
    const off = attachGlobalKeymap(() => [{ accelerator: "Mod+Shift+Q", command: "test.run" }] as KeyBinding[]);
    document.body.dispatchEvent(keyEvent({ key: "q", ctrl: true, shift: true }));
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    document.body.dispatchEvent(keyEvent({ key: "q", ctrl: true, shift: true }));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("does not fire inside inputs unless whitelisted", () => {
    const fn = vi.fn();
    commands.register({ id: "test.local", titleKey: "test.local", run: fn });
    const off = attachGlobalKeymap(() => [{ accelerator: "Mod+Y", command: "test.local" }] as KeyBinding[]);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(keyEvent({ key: "y", ctrl: true }));
    expect(fn).not.toHaveBeenCalled();
    off();
    input.remove();
  });

  it("palette command still works while focus is in an input", () => {
    const fn = vi.fn();
    commands.register({ id: "view.commandPalette", titleKey: "x", run: fn });
    const off = attachGlobalKeymap(() => [{ accelerator: "Mod+Shift+P", command: "view.commandPalette" }] as KeyBinding[]);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(keyEvent({ key: "p", ctrl: true, shift: true }));
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    input.remove();
  });

  it("font zoom works with the caret in the editor (B44)", () => {
    // The exe smoke pressed Ctrl+= with the caret inside the CodeMirror surface
    // and nothing happened: the zoom bindings were absent from the INPUT_SAFE
    // whitelist, so the guard dropped them in exactly the place where zooming is
    // wanted. Zoom is an app-level view command, never text input.
    const zoomIn = vi.fn();
    const out = vi.fn();
    const reset = vi.fn();
    commands.register({ id: "view.zoomIn", titleKey: "x", run: zoomIn });
    commands.register({ id: "view.zoomOut", titleKey: "x", run: out });
    commands.register({ id: "view.zoomReset", titleKey: "x", run: reset });
    const off = attachGlobalKeymap(() => SUBLIME_BINDINGS);
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    document.body.appendChild(editor);
    editor.dispatchEvent(keyEvent({ key: "=", ctrl: true }));
    editor.dispatchEvent(keyEvent({ key: "-", ctrl: true }));
    editor.dispatchEvent(keyEvent({ key: "0", code: "Numpad0", ctrl: true }));
    expect(zoomIn).toHaveBeenCalledTimes(1);
    expect(out).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    // The top-row Ctrl+0 must NOT be taken by the global zoom binding: appendix A
    // freezes it as "转正文", which the CodeMirror keymap (mdKeys) owns.
    const topRow = keyEvent({ key: "0", code: "Digit0", ctrl: true });
    editor.dispatchEvent(topRow);
    expect(reset).toHaveBeenCalledTimes(1);
    off();
    editor.remove();
  });

  it("typing ordinary text in the editor is never treated as a shortcut (B44 guard)", () => {
    // Ctrl+= must not swallow the plain "=" key, and unmodified keys must reach
    // the editor untouched (no preventDefault).
    const off = attachGlobalKeymap(() => SUBLIME_BINDINGS);
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    document.body.appendChild(editor);
    const plain = keyEvent({ key: "=" });
    editor.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    const minus = keyEvent({ key: "-" });
    editor.dispatchEvent(minus);
    expect(minus.defaultPrevented).toBe(false);
    off();
    editor.remove();
  });
});

describe("command registry", () => {
  beforeEach(() => commands.list().forEach((c) => commands.unregister(c.id)));

  it("disabled commands never run", async () => {
    const fn = vi.fn();
    commands.register({ id: "x", titleKey: "x", run: fn, enabled: () => false });
    await runCommand("x");
    expect(fn).not.toHaveBeenCalled();
  });

  it("recent list caps at 12 and front-pushes", async () => {
    const { useRecent } = await import("../src/app/commands");
    useRecent.setState({ recent: [] });
    for (let i = 0; i < 15; i++) {
      commands.register({ id: "c" + i, titleKey: "x", run: () => undefined });
      await runCommand("c" + i);
    }
    const recent = useRecent.getState().recent;
    expect(recent.length).toBe(12);
    expect(recent[0]).toBe("c14");
  });
});
