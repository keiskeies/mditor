/**
 * C-11 (04 §5.7 / 裁决 57): 桌面选区浮动格式条 — the floating tooltip bar.
 *
 * The bar's behaviour is pinned against a real mounted EditorView in jsdom,
 * the same harness `tests/p2-sublime-line-keymap.test.ts` uses. Fake timers
 * drive the 250ms debounce; the tooltip's DOM appears inside the editor root
 * (CodeMirror's tooltip mechanism mounts `.cm-tooltip` into the view), so the
 * assertions read real committed DOM, not a mirror.
 *
 * What CANNOT be verified in jsdom: the tooltip's *pixel placement* —
 * `TooltipViewManager.writeMeasure` positions via `view.coordsAtPos` /
 * `getBoundingClientRect`, both 0/empty under jsdom's lack of layout, so the
 * tooltip may sit off-screen there. That is layout, not logic; the probe stage
 * of the full battery (a real pixel harness) is the coordinator's job.
 * Everything else — show/hide, debounce, gate, buttons, census, 硬约束 —
 * is asserted here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createState } from "../src/editor/kernel";
import { FORMAT_BAR_DEBOUNCE_MS, FORMAT_BAR_CMDS, canShowFormatBar } from "../src/editor/formatBar";
import { getCachedUiMode } from "../src/app/mobileMode";
import { commands } from "../src/app/commands";
import { registerEditCommands } from "../src/editor/editCommands";
import { editorSessions } from "../src/editor/sessions";
import { useTabs } from "../src/app/stores";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const baseOpts = {
  mode: "source" as const,
  wordWrap: true,
  fontSize: 14,
  lineHeight: 1.5,
  lineNumbers: true,
};

const DOC = "first paragraph line one\nfirst paragraph line two\n\nsecond block line";

/**
 * mount a real EditorView with the kernel (format bar installed via
 * createState), focused. The view must be focused for the bar's gate
 * (`view.hasFocus` is part of 选区非空且在同一块内), and the focus-change
 * commit CM schedules 10ms after focus is flushed so a later `setSel` starts
 * a clean debounce window.
 */
function mounted(doc: string = DOC): EditorView {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const view = new EditorView({ state: createState({ doc, ...baseOpts }), parent: el });
  view.focus();
  vi.advanceTimersByTime(20); // let CM's focus-change update settle
  return view;
}

/**
 * a bus-enabled editor: opens a tab, claims a session for it and attaches a
 * real focused view, exactly like `tests/m7-ed11-dom.test.tsx` does — else the
 * `edit.*` commands on the bus report `enabled() === false` (hasEditor needs
 * an active tab whose session is registered) and a button click no-ops, which
 * is itself a contract the inert-button test covers.
 */
function sessionMounted(doc: string = DOC): { view: EditorView; id: string } {
  const id = `fb-${++fbSeq}`;
  useTabs.getState().open({ id, name: "fb.md", path: "/fb.md" });
  editorSessions.ensure(id, doc, { ...baseOpts });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const view = editorSessions.attach(id, container, {
    onDocChanged: () => undefined,
    onCursor: () => undefined,
  });
  if (!view) throw new Error("session attach failed");
  view.focus();
  vi.advanceTimersByTime(20); // let CM's focus-change update settle
  return { view, id };
}

/** the bar's committed DOM inside the editor root, or null */
function barIn(view: EditorView): HTMLElement | null {
  return view.dom.querySelector<HTMLElement>(".cm-tooltip.md-format-bar");
}

/** dispatch a selection change (the plugin re-decides on selectionSet) */
function setSel(view: EditorView, from: number, to: number): void {
  view.dispatch({ selection: { anchor: from, head: to } });
}

/** let the debounce elapse (the commit callback runs synchronously inside) */
async function settle(view: EditorView, ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  await Promise.resolve(); // flush any queued microtasks
}

let fbSeq = 0;

beforeEach(() => {
  document.body.innerHTML = "";
  useTabs.getState().closeAll();
  editorSessions.disposeAll();
  vi.useFakeTimers();
  registerEditCommands();
});

afterEach(() => {
  vi.useRealTimers();
});

/* ------------------------------------------------------------------ */
/* 1. the same-block selection gate (选区内同一块) is pure & unit-testable */
/* ------------------------------------------------------------------ */

describe("C-11 the selection gate (选区内同一块) is pure and unit-testable", () => {
  // canShowFormatBar is a pure state function: a plain EditorState is enough
  // (no view, no focus) — exactly why it is exported as its own function.
  const st = (doc: string, from: number, to: number) =>
    EditorState.create({ doc, selection: { anchor: from, head: to } });

  it("a non-empty single-range selection inside one block → can show", () => {
    expect(canShowFormatBar(st("hello world", 0, 5))).toBe(true);
    // a mid-line CJK selection too
    expect(canShowFormatBar(st("这是 一段 中文", 2, 6))).toBe(true);
  });

  it("an empty (caret) selection → cannot show", () => {
    expect(canShowFormatBar(st("hello world", 3, 3))).toBe(false);
  });

  it("a selection spanning a blank line → cannot show (breaks the block)", () => {
    expect(canShowFormatBar(st("a\n\nb", 0, 4))).toBe(false);
    // a blank line whose whitespace is only spaces counts too (/\n\s*\n/)
    expect(canShowFormatBar(st("a\n   \nb", 0, 6))).toBe(false);
  });

  it("a selection ending exactly at a block's edge is still one block", () => {
    // selects "a", stopping before the blank line — no boundary crossed
    expect(canShowFormatBar(st("a\n\nb", 0, 1))).toBe(true);
  });

  it("a multi-cursor edit is not one block → cannot show", () => {
    const multi = EditorState.create({
      doc: "a\nb\nc",
      selection: EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(4, 5)]),
      // EditorState.create collapses to a single range unless this is set
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    expect(multi.selection.ranges.length, "the fixture must actually be multi-cursor").toBe(2);
    expect(canShowFormatBar(multi)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 2. show after a settled selection, hide immediately on collapse      */
/* ------------------------------------------------------------------ */

describe("C-11 the bar shows after a settled selection, hides on collapse", () => {
  it("appears with the expected buttons after 250ms", async () => {
    const view = mounted("hello world");
    setSel(view, 0, 5);
    expect(barIn(view)).toBeNull();
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    const bar = barIn(view);
    expect(bar, "the tooltip DOM should be mounted after the debounce").toBeTruthy();
    expect(bar!.getAttribute("role")).toBe("toolbar");
    const ids = [...bar!.querySelectorAll("button")].map((b) => b.dataset.testid);
    expect(ids).toEqual(FORMAT_BAR_CMDS.map((c) => `format-bar-${c.id}`));
    view.destroy();
  });

  it("硬约束: the button set is exactly the marker-only toggles, no headings", async () => {
    const view = mounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    const ids = [...barIn(view)!.querySelectorAll("button")].map((b) => b.dataset.testid!);
    // 裁决 (formatBar.ts header): only commands that never rewrite the
    // selected text — toggleMarker / insertLink / toggleTask — may float over
    // a selection; heading commands (setHeading) are block rewrites and so are
    // excluded here, unlike the mobile docked bar (mobileFormatBar).
    expect(ids).toEqual(
      ["edit.bold", "edit.italic", "edit.inlineCode", "edit.link", "edit.toggleTask"].map(
        (id) => `format-bar-${id}`,
      ),
    );
    for (const n of [1, 2, 3, 4, 5, 6]) {
      expect(ids).not.toContain(`format-bar-edit.heading${n}`);
    }
    view.destroy();
  });

  it("an empty selection collapses the bar immediately (no debounce lag)", async () => {
    const view = mounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    expect(barIn(view)).toBeTruthy();
    setSel(view, 3, 3); // collapse to a caret — hide is a same-update listener
    expect(barIn(view)).toBeNull(); // synchronous, no timer needed
    view.destroy();
  });

  it("a selection leaving the block hides immediately too", async () => {
    const view = mounted(DOC);
    // DOC layout: line 1 [0,25), line 2 [25,50), blank line [50,51),
    // "second block line" [51,68). Select all of line 1 — still one block.
    setSel(view, 0, 24);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    expect(barIn(view)).toBeTruthy();
    // extend into the blank line that separates the two paragraphs — the
    // selection now touches a blank line and must hide immediately
    setSel(view, 0, 57);
    expect(barIn(view)).toBeNull();
    // and no pending debounce can resurrect it
    await settle(view, FORMAT_BAR_DEBOUNCE_MS + 1);
    expect(barIn(view)).toBeNull();
    view.destroy();
  });

  it("a selection starting inside a blank line never shows the bar", async () => {
    const view = mounted(DOC);
    // begin the selection on the blank line itself (its own terminator sits at
    // 50; the selection's first touched line is the blank one)
    setSel(view, 50, DOC.length);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS + 1);
    expect(barIn(view)).toBeNull();
    view.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* 3. debounce — resets while the selection keeps moving               */
/* ------------------------------------------------------------------ */

describe("C-11 debounce restarts while a drag keeps moving the selection", () => {
  it("shows the bar once, ≥250ms after the LAST move (never mid-drag)", async () => {
    const view = mounted("hello world");
    setSel(view, 0, 2);
    vi.advanceTimersByTime(100); // first 100ms of a 250ms window
    setSel(view, 0, 4); // the selection moves again → timer resets
    expect(barIn(view), "a mid-drag bar would chase the caret").toBeNull();
    vi.advanceTimersByTime(180); // only 180ms since the LAST move
    expect(barIn(view), "250ms not yet elapsed since the last change").toBeNull();
    await settle(view, 70); // 180 + 70 = 250ms since the last change
    expect(barIn(view), "250ms after the selection held still ⇒ shown").toBeTruthy();
    view.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* 4. buttons behave exactly like the bus commands they run            */
/* ------------------------------------------------------------------ */

describe("C-11 buttons on a live editor behave exactly like the bus commands", () => {
  it("clicking bold on a partial-word selection yields **sel** with the selected text byte-identical inside (硬约束)", async () => {
    const { view } = sessionMounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    (barIn(view)!.querySelector('[data-testid="format-bar-edit.bold"]') as HTMLButtonElement).click();
    expect(view.state.doc.toString()).toBe("**hello** world");
    // 硬约束: only the marker characters landed around the untouched selection
    expect(view.state.doc.sliceString(2, 7)).toBe("hello");
    view.destroy();
  });

  it("italic and inlineCode route through the same command bus", async () => {
    const { view } = sessionMounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    (barIn(view)!.querySelector('[data-testid="format-bar-edit.italic"]') as HTMLButtonElement).click();
    expect(view.state.doc.toString()).toBe("*hello* world");
    setSel(view, 0, 7);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    (barIn(view)!.querySelector('[data-testid="format-bar-edit.inlineCode"]') as HTMLButtonElement).click();
    expect(view.state.doc.toString()).toBe("`*hello*` world");
    view.destroy();
  });

  it("mousedown on a button does not steal focus from the editor", async () => {
    const { view } = sessionMounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    // sessionMounted() already focused the editor; an explicit focus makes the
    // assertion read exactly the "mousedown does not blur" contract.
    view.focus();
    const btn = barIn(view)!.querySelector('[data-testid="format-bar-edit.bold"]') as HTMLButtonElement;
    const down = btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(down, "mousedown default was not prevented").toBe(false);
    // the editor still owns focus — a blur would strand the DOM selection
    expect(document.activeElement).toBe(view.contentDOM);
    btn.click();
    expect(view.state.doc.toString()).toBe("**hello** world");
    view.destroy();
  });

  it("an enabled-less command reads inert and does not fire (FR-nav-06)", async () => {
    // A bare view without an active tab/session: hasEditor() is false on the
    // bus, so the button must not pretend to work.
    const view = mounted("hello");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    const btn = barIn(view)!.querySelector('[data-testid="format-bar-edit.bold"]') as HTMLButtonElement;
    expect(btn.getAttribute("data-enabled")).toBe("0");
    btn.click();
    expect(view.state.doc.toString()).toBe("hello");
    view.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* 5. contract: no new commands, no new accelerators                   */
/* ------------------------------------------------------------------ */

describe("C-11 contract (裁决 41 / §7.1: the bar is a door, not a parallel implementation)", () => {
  it("the census does not grow at mount; every id the bar names is registered", async () => {
    const before = commands.list().length;
    const view = mounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    expect(commands.list().length, "mounting the bar must not register a command").toBe(before);
    for (const c of FORMAT_BAR_CMDS) {
      expect(commands.get(c.id), `${c.id} must exist on the bus`).toBeTruthy();
      expect(commands.title(c.id), `${c.id} must carry a title for the tooltip/aria-label`).toBeTruthy();
    }
    view.destroy();
  });

  it("the bar source registers no command and imports no keymap (裁决 41: no new accelerators)", () => {
    // Scan the code, stripping comments first: the file's own header quotes
    // 裁决 41 and documents that it mounts no keymap / defines no StateCommand,
    // so those words appear in prose — the contract is about code.
    const code = read("../src/editor/formatBar.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(code, "the bar must run bus commands, never register new ones").not.toContain("commands.register");
    expect(code, "the bar must not touch the accelerator tables").not.toContain("keymapMap");
    expect(code, "the bar must not define a CM StateCommand (runs runCommand instead)").not.toContain(
      "StateCommand",
    );
    // the only import it is allowed beyond state/view is the mobile-mode gate
    expect(code).not.toContain("keymap");
  });

  it("every id the bar names is already a 编辑 menu row (second door, no new room)", async () => {
    const menuSrc = read("../src/panels/menuBar.tsx");
    for (const c of FORMAT_BAR_CMDS) {
      expect(menuSrc, `${c.id} must be a 编辑 menu row`).toContain(`command: "${c.id}"`);
    }
  });

  it("the keymap layer (附录 A, frozen) carries no format-bar identifier", () => {
    // The ids the bar uses DO have pre-existing documented chords (Appendix A
    // bound Ctrl+Alt+B etc. long before C-11). What the bar must not do is add
    // a row; the model stays byte-ignorant of the feature.
    const modelSrc = read("../src/app/keymapModel.ts");
    const appKeymapSrc = read("../src/app/keymap.ts");
    expect(modelSrc).not.toContain("format-bar");
    expect(appKeymapSrc).not.toContain("format-bar");
  });
});

/* ------------------------------------------------------------------ */
/* 6. desktop-only gate — a mobile UI mode never shows the bar          */
/* ------------------------------------------------------------------ */

describe("C-11 desktop-only gate (mobileMode cache, flipped async)", () => {
  it("the editor losing focus hides the bar immediately", async () => {
    const view = mounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    expect(barIn(view)).toBeTruthy();
    // A real blur: CM's focus observer fires ~10ms later and re-runs the gate.
    const other = document.createElement("input");
    document.body.appendChild(other);
    other.focus();
    await settle(view, 20); // flush the focus-change update
    expect(barIn(view)).toBeNull();
    view.destroy();
  });

  it("a valid selection under a mobile UI mode never shows the bar, and a late flip hides it; the editor losing focus hides too", async () => {
    // Mobile-mode resolution writes the module-level `_cached` singleton and
    // nothing resets it, so this test MUST run last — a later test would
    // inherit "mobile" and its bar could never show.
    const view = mounted("hello world");
    setSel(view, 0, 5);
    await settle(view, FORMAT_BAR_DEBOUNCE_MS);
    expect(barIn(view), "desktop default: the bar shows").toBeTruthy();

    // Simulate the async cache flip: mobileMode caches `_cached` module-level
    // on the first resolveUiMode(); a mobile bridge reports uiMode "mobile".
    // The import here shares ONE module instance with formatBar.ts (same test
    // graph), so flipping the cache flips the gate the plugin reads.
    const bridgeMod = (await import("../src/bridge")) as typeof import("../src/bridge");
    const webMod = (await import("../src/bridge/web")) as typeof import("../src/bridge/web");
    bridgeMod.setBridge({
      ...webMod.createWebBridge({ seed: {} }),
      appInfo: async () => ({ version: "0.1.0", platform: "android", uiMode: "mobile" }),
    } as import("../src/bridge").MBridge);
    await (await import("../src/app/mobileMode")).resolveUiMode();
    expect(getCachedUiMode()).toBe("mobile");

    // the gate re-checks on every selection change — the bar must vanish now
    setSel(view, 1, 5);
    expect(barIn(view), "the bar must vanish once the uiMode cache flips to mobile").toBeNull();
    await settle(view, FORMAT_BAR_DEBOUNCE_MS + 1); // and no debounce can resurrect it
    expect(barIn(view)).toBeNull();
    view.destroy();
  });
});
