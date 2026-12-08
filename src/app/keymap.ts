/**
 * Global keymap (design doc appendix A, keymapStyle=sublime).
 * Accelerator syntax: "Mod+Shift+P" (Mod = Ctrl on win/linux, Cmd on mac).
 */
import { runCommand } from "./commands.js";

export interface KeyBinding {
  accelerator: string;
  command: string;
  when?: "editor" | "global" | "no-input";
}

export const SUBLIME_BINDINGS: KeyBinding[] = [
  // file
  { accelerator: "Mod+N", command: "file.new" },
  { accelerator: "Mod+O", command: "file.open" },
  { accelerator: "Mod+Shift+O", command: "file.openFolder" },
  { accelerator: "Mod+S", command: "file.save" },
  { accelerator: "Mod+Shift+S", command: "file.saveAs" },
  { accelerator: "Mod+Alt+S", command: "file.saveAll" },
  { accelerator: "Mod+W", command: "tab.close" },
  // appendix A: 关闭窗口 Ctrl+Shift+W (the command itself runs the FR-file-08
  // dirty guard before asking the host to close the window).
  { accelerator: "Mod+Shift+W", command: "window.close" },
  // 《03》 R-06 恢复关闭的标签 (added to 附录 A with this finding): the tab the user
  // just lost is the one they want back, so the stack is walked LIFO. Not a
  // browser accelerator once AreBrowserAcceleratorKeysEnabled is off, and it can
  // never be text input, so it also joins INPUT_SAFE below (the caret sits in the
  // editor exactly when a mis-close is noticed).
  { accelerator: "Mod+Shift+T", command: "tab.reopen" },
  { accelerator: "Mod+Tab", command: "tab.next" },
  { accelerator: "Mod+Shift+Tab", command: "tab.prev" },
  // appendix A lists Ctrl+PgUp/PgDn as equivalents for tab cycling
  { accelerator: "Mod+PageDown", command: "tab.next" },
  { accelerator: "Mod+PageUp", command: "tab.prev" },
  // panels
  { accelerator: "Mod+Shift+P", command: "view.commandPalette" },
  { accelerator: "Mod+P", command: "view.quickOpen" },
  { accelerator: "Mod+G", command: "view.gotoLine" },
  { accelerator: "Mod+R", command: "view.gotoHeading", when: "editor" },
  { accelerator: "Mod+B", command: "view.toggleSidebar" },
  // appendix A: 自动换行 Alt+Z (Sublime's own chord). Not a browser accelerator,
  // but the caret sits in the editor exactly when word-wrap is wanted, so it
  // must also be in INPUT_SAFE below or it is dropped while typing.
  { accelerator: "Alt+Z", command: "view.wordWrap" },
  // F-17 (《00》 FR-ui-05 「专注模式（隐藏侧栏/状态栏 F11 沉浸）」): the chord comes
  // from the FR itself, so it is not an invention of the chord table. F11 is not a
  // browser accelerator and the host hook only claims VK_F3, so the page sees the
  // press; it belongs in INPUT_SAFE because 专注模式 is wanted precisely while typing.
  { accelerator: "F11", command: "view.focusMode" },
  // modes
  { accelerator: "Mod+Alt+1", command: "view.modeSource" },
  { accelerator: "Mod+Alt+2", command: "view.modeSplit" },
  { accelerator: "Mod+Alt+3", command: "view.modeLive" },
  // find
  { accelerator: "Mod+F", command: "find.inDoc" },
  { accelerator: "Mod+H", command: "find.replace" },
  { accelerator: "Mod+Shift+F", command: "find.inFiles" },
  // appendix A: F3 / Shift+F3 next/prev (active while the find bar is open;
  // the command's `enabled` gate keeps them inert otherwise)
  { accelerator: "F3", command: "find.next", when: "editor" },
  { accelerator: "Shift+F3", command: "find.prev", when: "editor" },
  // zoom
  { accelerator: "Mod+=", command: "view.zoomIn" },
  // Sublime's own font-zoom chord is Ctrl+Shift+=, and on US keyboards Ctrl++ is
  // physically that same chord, so both spellings are aliased to zoom-in.
  { accelerator: "Mod+Shift+=", command: "view.zoomIn" },
  { accelerator: "Mod+-", command: "view.zoomOut" },
  // Appendix A freezes Ctrl+0 for "转正文" (a heading command that only makes
  // sense with the caret in the editor), so zoom reset lives on Ctrl+Numpad0 —
  // the same browser-zoom family, and WebView2 hands the whole family over once
  // AreBrowserAcceleratorKeysEnabled is off.
  { accelerator: "Mod+Numpad0", command: "view.zoomReset" },
  // Laptops have no numpad, so the same command needs a chord that is neither
  // browser-owned (Ctrl+0 is taken by the *browser* zoom before the flag is off,
  // and by 转正文 after) nor editor-owned. Ctrl+Alt+0 sits in the same family as
  // the Ctrl+Alt+1/2/3 mode chords and is free everywhere.
  { accelerator: "Mod+Alt+0", command: "view.zoomReset" },
];

/** Default (vs sublime) has no remaps for now; structure kept for FR-set-02 keymapStyle. */
export const DEFAULT_BINDINGS: KeyBinding[] = SUBLIME_BINDINGS;

export function normalizeEvent(e: KeyboardEvent): { key: string; mods: string[] } {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push("Mod");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  let key = e.key;
  if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();
  // Digit* naming like "Digit1"? keep simple: single char
  return { key, mods };
}

export function acceleratorMatches(accel: string, e: KeyboardEvent): boolean {
  const parts = accel.split("+");
  const key = parts.pop()!;
  const wantMod = parts.includes("Mod");
  const wantAlt = parts.includes("Alt");
  const wantShift = parts.includes("Shift");
  if (wantMod !== (e.ctrlKey || e.metaKey)) return false;
  if (wantAlt !== e.altKey) return false;
  if (wantShift !== e.shiftKey) return false;
  if (key === "Tab") return e.key === "Tab";
  if (key === "Space") return e.key === " ";
  // Digit*/Numpad* spellings select the physical key (top-row 0 vs numpad 0) —
  // that is how Ctrl+0 (转正文, appendix A) and Ctrl+Numpad0 (zoom reset) stay
  // distinct instead of fighting over the same chord.
  if (key.startsWith("Digit") || key.startsWith("Numpad")) return e.code === key;
  // Zoom-in is written with the unshifted glyph; the same physical reach with
  // Shift is its own binding above, so this cannot steal another accelerator.
  if (key === "=") return e.key === "=" || e.key === "+" || e.code === "NumpadAdd";
  return e.key.toUpperCase() === key.toUpperCase();
}

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/**
 * Bindings whose keys must pass through to text inputs (e.g. Mod+A select-all in
 * fields). Exported because the Settings→键位 view badges exactly this set as
 * 「输入框」 — the badge and the guard must not be two different lists.
 */
// Mod+G / Mod+R belong here: the caret is in the CodeMirror contenteditable
// exactly when goto-line / goto-heading are wanted, and without the entry the
// guard below drops the key while editing (the menu path still worked, which is
// why this only showed up when trying the shortcut in the exe).
// The font-zoom trio belongs here for the same reason (B44): the caret is in
// the editor precisely when the user wants the text bigger/smaller, so the
// whitelist must carry them or Ctrl+= is a silent no-op everywhere except the
// menus. None of these can ever be text input (all are Ctrl-chords).
export const INPUT_SAFE: ReadonlySet<string> = new Set(["Mod+Shift+P", "Mod+P", "Mod+Shift+F", "Mod+F", "Mod+H", "F3", "Shift+F3", "Mod+W", "Mod+Shift+W", "Mod+Shift+T", "Mod+N", "Mod+O", "Mod+S", "Mod+Shift+S", "Mod+B", "Mod+G", "Mod+R", "Mod+Alt+0", "Mod+Alt+1", "Mod+Alt+2", "Mod+Alt+3", "Mod+Tab", "Mod+Shift+Tab", "Mod+PageUp", "Mod+PageDown", "Alt+Z", "F11", "Mod+=", "Mod+Shift+=", "Mod+-", "Mod+Numpad0"]);

export function attachGlobalKeymap(getBindings: () => KeyBinding[]): () => void {
  liveBindings = getBindings;
  const handler = (e: KeyboardEvent) => {
    trackShift(e);
    const inInput = isEditableTarget(e.target);
    for (const b of getBindings()) {
      if (inInput && !INPUT_SAFE.has(b.accelerator)) continue;
      // already dispatched by the host hook for this press (WebView2 swallows
      // F3/Shift+F3); don't run the command twice
      if (hostClaimed(b.command)) continue;
      if (acceleratorMatches(b.accelerator, e)) {
        e.preventDefault();
        e.stopPropagation();
        void runCommand(b.command);
        return;
      }
    }
  };
  const up = (e: KeyboardEvent) => trackShift(e);
  window.addEventListener("keydown", handler, true);
  window.addEventListener("keyup", up, true);
  return () => {
    window.removeEventListener("keydown", handler, true);
    window.removeEventListener("keyup", up, true);
    liveBindings = null;
    shiftHeld = false;
  };
}

/**
 * Host-delivered accelerator actions (Windows / WebView2 only — see
 * `src-tauri/src/platform_win.rs`).
 *
 * WebView2 claims F3 / Shift+F3 for its own Find-on-Page. Measured in the exe
 * (probe readback): even with `AreBrowserAcceleratorKeysEnabled(false)` the F3
 * **KEY_DOWN never reaches the page at all** — the host only ever receives the
 * KEY_UP as an accelerator event — so the command cannot come from a page
 * keydown and must be delivered by the host through `AcceleratorKeyPressed`.
 *
 * Because the host sees the press only at KEY_UP, its own modifier reading is
 * not fully trustworthy; the host therefore passes the *key* ("F3") plus its
 * best-effort Shift reading, and the page resolves the accelerator using the
 * Shift state it observed itself (Shift's own key/keyup are not browser
 * accelerators and do arrive). Whichever source says "held" wins: the direction
 * is right on every runtime.
 *
 * Commands run through the same registry the keymap uses, so the `enabled`
 * gate (e.g. "find.next" needs the find bar open) is inherited for free.
 * Whether some runtime also delivers a native keydown after `SetHandled(true)`
 * is unknown, so the keymap skips a binding whose command the host already ran
 * for a short window: exactly one dispatch per press.
 */
let liveBindings: (() => KeyBinding[]) | null = null;
let shiftHeld = false;
function trackShift(e: KeyboardEvent): void {
  if (e.key === "Shift") shiftHeld = e.type === "keydown";
}

interface HostAccelClaim {
  command: string;
  at: number;
}
let hostClaim: HostAccelClaim | null = null;
const HOST_CLAIM_MS = 400;

/** True while the host already ran `command` (keymap must not run it again). */
function hostClaimed(command: string): boolean {
  if (!hostClaim || hostClaim.command !== command) return false;
  return Date.now() - hostClaim.at < HOST_CLAIM_MS;
}

/** Resolve a host-reported key (+ Shift) to the bound command. */
export function resolveHostAccelerator(key: string, hostShift: boolean): string | null {
  const accel = hostShift || shiftHeld ? `Shift+${key}` : key;
  const bindings = liveBindings?.() ?? SUBLIME_BINDINGS;
  const hit = bindings.find((b) => b.accelerator === accel);
  return hit ? hit.command : null;
}

export function installHostAcceleratorReceiver(): () => void {
  const w = window as Window & {
    __mditorHostAccel?: (key: string, shift?: boolean | number) => void;
  };
  const previous = w.__mditorHostAccel;
  w.__mditorHostAccel = (key: string, shift?: boolean | number) => {
    const cmd = resolveHostAccelerator(key, shift === true || shift === 1);
    if (!cmd) return;
    hostClaim = { command: cmd, at: Date.now() };
    void runCommand(cmd);
  };
  return () => {
    w.__mditorHostAccel = previous;
    hostClaim = null;
  };
}
