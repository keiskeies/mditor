/**
 * F-23 移动端底部快速格式条 契约 (《01》 §6.3 Phase 2 「移动端底部快速格式条（可选）」).
 *
 * Two halves, because the two ways this can rot are different:
 *
 * 1. **Numbers and scoping** (`css: false` hands an imported stylesheet back as the empty
 *    string, so the declarations are read from disk — same reason as
 *    `p1-mobile-sheet-contract.test.ts`). The bar is *mobile-only*, and F-03 was exactly
 *    the finding that mobile-hiding rules must be scoped to `[data-ui-mode="mobile"]`
 *    rather than left to a media query; the 44px hot zone is the WCAG 2.2 SC 2.5.8 floor
 *    《02》 §6 states; and one number may exist in one place (裁决 19), so the stylesheet
 *    must read the constant that `mobileLayout.ts` publishes.
 * 2. **Behaviour** — a tap must reach the *same* `edit.*` command the desktop menu runs, on
 *    the live editor. That is the difference between a second door onto 编辑 and a parallel
 *    formatting implementation that drifts.
 *
 * The `mobileMode` module caches the resolved ui mode in a module-level variable, so every
 * mobile case re-imports the graph (`vi.resetModules()`), the same reason
 * `p1-mobile-sheet-dom.test.tsx` does it.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { MOB_BTN_VISUAL_PX, MOB_FORMAT_BAR_H_PX, MOB_TOUCH_PX } from "../src/panels/mobileLayout";
import { t } from "../src/i18n";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const LAYOUT_TS = read("../src/panels/mobileLayout.ts");
const BAR_TS = read("../src/panels/mobileFormatBar.tsx");
const ICONS_TS = read("../src/panels/icons.tsx");

const BAR = ".mob-format";
const BTN = '.app[data-ui-mode="mobile"] .mob-format__btn';

/** The bar's own vocabulary, read from the component so the two cannot drift apart. */
const FORMAT_IDS = [...BAR_TS.matchAll(/id: "(edit\.\w+)"/g)].map((m) => m[1]!);

/** Comment-free source: several files *name* the thing they avoid in order to explain why. */
const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** `selector { … }` → declaration map, last writer winning (cascade order). */
function decls(selector: string): Map<string, string> {
  const src = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  const want = selector.replace(/\s+/g, " ").trim();
  let i = 0;
  let preludeStart = 0;
  while (i < src.length) {
    if (src[i] !== "{") {
      i++;
      continue;
    }
    const prelude = src.slice(preludeStart, i).replace(/\s+/g, " ").trim();
    let j = i + 1;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      j++;
    }
    if (!prelude.startsWith("@") && prelude.split(",").map((s) => s.trim()).includes(want)) {
      for (const raw of src.slice(i + 1, j - 1).split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const prop = raw.slice(0, k).trim();
        const value = raw.slice(k + 1).replace(/\s+/g, " ").trim();
        if (prop && value) out.set(prop, value);
      }
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/** A length the rule yields, resolving a `var(--x, Npx)` fallback. */
function len(selector: string, prop: string): number {
  const v = decls(selector).get(prop);
  if (v === undefined) throw new Error(`${selector} declares no ${prop}`);
  const m = /^(?:var\(--[a-z][a-z0-9-]*,\s*)?(\d+(?:\.\d+)?)px\)?$/.exec(v);
  if (!m) throw new Error(`${selector} ${prop} is not a px length: ${v}`);
  return Number(m[1]);
}

/* ------------------------------------------------------------------ */
/* 1. the numbers, in one place, painted only on mobile               */
/* ------------------------------------------------------------------ */

describe("F-23 the bar's geometry comes from mobileLayout.ts", () => {
  it("《01》 §6.3 still asks for the feature", () => {
    const line = DOC01.split(/\r\n|\n/).find((l) => l.includes("移动端底部快速格式条"));
    expect(line, "the design doc no longer lists 移动端底部快速格式条").toBeTruthy();
    expect(line).toContain("可选");
  });

  it("the bar is shorter than the toolbar: it buys room from the editor", () => {
    expect(MOB_FORMAT_BAR_H_PX).toBeLessThan(56);
    expect(MOB_FORMAT_BAR_H_PX).toBeGreaterThanOrEqual(MOB_TOUCH_PX);
  });

  it("the height and the hot zone are the published numbers, not copies", () => {
    expect(LAYOUT_TS).toContain(`MOB_FORMAT_BAR_H_PX = ${MOB_FORMAT_BAR_H_PX}`);
    expect(LAYOUT_TS).toContain('"--mob-fmt-bar-h": `${MOB_FORMAT_BAR_H_PX}px`');
    expect(len(BTN, "width")).toBe(MOB_BTN_VISUAL_PX);
    expect(len(BTN, "height")).toBe(MOB_BTN_VISUAL_PX);
    expect(len(BTN + "::after", "width")).toBe(MOB_TOUCH_PX);
    expect(len(BTN + "::after", "height")).toBe(MOB_TOUCH_PX);
    // The bar's own height comes from the custom property the component publishes, with the
    // constant as its fallback — one number, two mount paths.
    expect(len('.app[data-ui-mode="mobile"] ' + BAR, "height")).toBe(MOB_FORMAT_BAR_H_PX);
    expect(decls('.app[data-ui-mode="mobile"] ' + BAR).get("height")).toBe(`var(--mob-fmt-bar-h, ${MOB_FORMAT_BAR_H_PX}px)`);
  });

  it("the 44px zone stays inside the 48px bar", () => {
    const pad = (MOB_FORMAT_BAR_H_PX - MOB_TOUCH_PX) / 2;
    expect(len(BTN + "::after", "top")).toBe(pad);
    expect(len(BTN + "::after", "bottom")).toBe(pad);
  });

  it("is hidden unless the shell is the mobile one (F-03 scoping rule)", () => {
    // The bare class hides it, so a desktop mount that forgets the attribute cannot show it.
    expect(decls(BAR).get("display")).toBe("none");
    const shown = decls('.app[data-ui-mode="mobile"] ' + BAR);
    expect(shown.get("display")).toBe("flex");
    expect(shown.get("position")).toBe("sticky");
    expect(shown.get("bottom")).toBe("0");
    // The bar sits above the keyboard *and* above the home-indicator inset.
    expect(shown.get("padding")).toContain("safe-area-inset-bottom");
  });

  it("an inert row reads as inert (FR-nav-06)", () => {
    const off = decls('.app[data-ui-mode="mobile"] .mob-format__btn[data-enabled="0"]');
    expect(off.get("cursor")).toBe("default");
    expect(off.get("color")).toContain("var(--fg-faint");
  });
});

/* ------------------------------------------------------------------ */
/* 2. the glyphs, and the stroke rule they depend on                  */
/* ------------------------------------------------------------------ */

describe("F-23 the format glyphs", () => {
  it("every button icon the bar names is drawn in icons.tsx", () => {
    const kinds = [...BAR_TS.matchAll(/icon: "([a-z-]+)"/g)].map((m) => m[1]!);
    expect(kinds.length).toBe(FORMAT_IDS.length);
    for (const k of kinds) expect(ICONS_TS, `icons.tsx has no ${k} glyph`).toContain(`"${k}"`);
  });

  it("the letterforms are strokes, not font glyphs", () => {
    // A `<text>` or a unicode bold character would reflow with the UI font and pick up a
    // faux-bold weight; §5.7 asks for the linear system instead. Comments are stripped
    // because `icons.tsx` names the thing it avoids in order to explain why.
    const src = code(ICONS_TS);
    expect(src).not.toMatch(/<(text|tspan)\b/);
    for (const k of ["bold", "italic", "heading"]) {
      const block = src.slice(src.indexOf(`kind === "${k}"`));
      expect(block.slice(0, 400)).toContain("<path");
    }
  });

  it("every glyph is stroked, not filled — the shell-wide rule", () => {
    // `icons.tsx` emits no class, so an `Icon` that is only sized (both mobile bars) used to
    // keep the UA default `fill: black; stroke: none`: a zero-area path drew nothing and a
    // closed one drew a blob. The attribute-keyed rule is what makes a sized glyph visible.
    const rule = decls("[data-glyph]");
    expect(rule.get("fill")).toBe("none");
    expect(rule.get("stroke")).toBe("currentColor");
    expect(rule.get("stroke-width")).toBe(decls(".ico").get("stroke-width"));
    // …and the one glyph that must be solid overrides it per-element.
    const dots = ICONS_TS.slice(ICONS_TS.indexOf('kind === "dots"'), ICONS_TS.indexOf('kind === "close"'));
    expect(dots).toContain('fill="currentColor"');
  });
});

/* ------------------------------------------------------------------ */
/* 3. behaviour, against a live editor                                */
/* ------------------------------------------------------------------ */

type StoresMod = typeof import("../src/app/stores");
type BridgeMod = typeof import("../src/bridge");
type WebMod = typeof import("../src/bridge/web");
type SessionsMod = typeof import("../src/editor/sessions");
type CommandsMod = typeof import("../src/app/commands");
type AppMod = typeof import("../src/App");

let stores: StoresMod;
let sessions: SessionsMod;
let commandsMod: CommandsMod;

/**
 * Mount the whole shell with a bridge that reports `uiMode: "mobile"`. The graph is
 * re-imported because `mobileMode` caches the answer the first time it resolves, and the
 * mobile bridge has to be in place before that happens.
 */
async function mountMobile(doc = "hello world"): Promise<void> {
  vi.resetModules();
  // `usePersistSession` debounces 400ms, so a case that opened a document may finish
  // writing `session.json` to this jsdom's localStorage before the next case mounts.
  // `restoreSession` then reopens it and the bar correctly appears — the negative cases
  // would be asserting against a document the previous case left behind.
  localStorage.clear();
  const bridgeMod = (await import("../src/bridge")) as BridgeMod;
  const webMod = (await import("../src/bridge/web")) as WebMod;
  const real = webMod.createWebBridge({ seed: { "d.md": doc } });
  bridgeMod.setBridge({
    ...real,
    appInfo: async () => ({ version: "0.1.0", platform: "android", uiMode: "mobile" }),
  } as import("../src/bridge").MBridge);
  stores = (await import("../src/app/stores")) as StoresMod;
  sessions = (await import("../src/editor/sessions")) as SessionsMod;
  commandsMod = (await import("../src/app/commands")) as CommandsMod;
  const app = (await import("../src/App")) as AppMod;
  app.__resetSessionGate();
  render(<app.App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
}

/** Open the seeded document and wait until CodeMirror owns it. */
async function openDoc(): Promise<string> {
  const id = stores.useTabs.getState().open({ id: "d1", path: "/Root/d.md", name: "d.md" });
  await waitFor(() => expect(sessions.editorSessions.get(id)?.view).toBeTruthy());
  return id;
}

afterEach(() => cleanup());

describe("F-23 the bar appears with a document and nowhere else", () => {
  it("renders one named button per format command", async () => {
    await mountMobile();
    await openDoc();
    const bar = await screen.findByTestId("mob-format-bar");
    expect(bar.getAttribute("role")).toBe("toolbar");
    expect(bar.getAttribute("aria-label")).toBe(t("mob.formatBar"));

    const btns = within(bar).getAllByRole("button");
    expect(btns.map((b) => b.getAttribute("data-testid")?.replace("mob-format-", ""))).toEqual(FORMAT_IDS);
    for (const b of btns) {
      // Icon-only control → §5.4 「图标按钮 aria-label+tooltip」, both, in the UI language.
      const label = commandsMod.commands.title(b.getAttribute("data-testid")!.replace("mob-format-", ""));
      expect(b.getAttribute("aria-label")).toBe(label);
      expect(b.getAttribute("title")).toBe(label);
      expect(b.textContent).toBe("");
      expect(b.querySelector("svg[data-glyph]")).toBeTruthy();
    }
  });

  it("draws nothing when no document is open", async () => {
    await mountMobile();
    await waitFor(() => expect(screen.getByTestId("mob-toolbar")).toBeTruthy());
    expect(screen.queryByTestId("mob-format-bar")).toBeNull();
  });

  it("draws nothing on a desktop host", async () => {
    vi.resetModules();
    localStorage.clear();
    const bridgeMod = (await import("../src/bridge")) as BridgeMod;
    const webMod = (await import("../src/bridge/web")) as WebMod;
    bridgeMod.setBridge(webMod.createWebBridge({ seed: { "d.md": "hello world" } }));
    stores = (await import("../src/app/stores")) as StoresMod;
    sessions = (await import("../src/editor/sessions")) as SessionsMod;
    const app = (await import("../src/App")) as AppMod;
    app.__resetSessionGate();
    render(<app.App />);
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("statusbar")).toBeTruthy());
    expect(screen.queryByTestId("mob-format-bar")).toBeNull();
  });
});

describe("F-23 a tap runs the desktop command on the live editor", () => {
  it("加粗 wraps the selection exactly as the 编辑 menu does", async () => {
    await mountMobile();
    const id = await openDoc();
    sessions.editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 0, head: 5 } }));

    const btn = screen.getByTestId("mob-format-edit.bold");
    expect(btn.getAttribute("data-enabled")).toBe("1");
    fireEvent.click(btn);
    await waitFor(() => expect(sessions.editorSessions.getText(id)).toBe("**hello** world"));
    expect(stores.useTabs.getState().byId(id)!.dirty).toBe(true);
  });

  it("标题 1 acts on the caret's line, and again clears it (FR-ed-06)", async () => {
    // The bar inherits 编辑's semantics, not a simplified copy of them: FR-ed-06 makes the
    // same level a second time turn the line back into a paragraph.
    await mountMobile("Title\nbody");
    const id = await openDoc();
    const btn = screen.getByTestId("mob-format-edit.heading1");

    sessions.editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 9 } }));
    fireEvent.click(btn);
    await waitFor(() => expect(sessions.editorSessions.getText(id)).toBe("Title\n# body"));

    fireEvent.click(btn);
    await waitFor(() => expect(sessions.editorSessions.getText(id)).toBe("Title\nbody"));
  });

  it("a tap does not steal focus from the editor", async () => {
    // The default `mousedown` would blur CodeMirror: on a phone that drops the soft keyboard
    // and strands the selection, so a second tap could not repeat the format.
    await mountMobile();
    const id = await openDoc();
    const btn = screen.getByTestId("mob-format-edit.bold");
    const down = fireEvent.mouseDown(btn);
    expect(down, "mousedown default was not prevented").toBe(false);
    sessions.editorSessions.withView(id, (v) => v.dispatch({ selection: { anchor: 0, head: 5 } }));
    fireEvent.click(btn);
    await waitFor(() => expect(sessions.editorSessions.getText(id)).toBe("**hello** world"));
  });

  it("hosts no command the desktop 编辑 menu does not already have", async () => {
    // 裁决 41 + the frozen 菜单/面板 row census: the bar is a second door onto 编辑, not a new
    // room. Every id it names must already be a menu row, and the bar must register nothing.
    const menuSrc = read("../src/panels/menuBar.tsx");
    expect(FORMAT_IDS.length).toBeGreaterThan(0);
    for (const id of FORMAT_IDS) {
      expect(menuSrc, `${id} is not a 编辑 menu row`).toContain(`command: "${id}"`);
    }
    const mod = (await import("../src/app/commands")) as CommandsMod;
    for (const id of FORMAT_IDS) expect(mod.commands.get(id), `${id} is unregistered`).toBeTruthy();
    expect(BAR_TS).not.toMatch(/commands\.register/);
  });
});
