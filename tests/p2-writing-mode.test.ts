/**
 * F-17 写作模式（《01》 §3.3 / §6.3 「专注模式 / 打字机模式（可选，默认关闭）」，
 * 《00》 FR-ui-05 「专注模式（隐藏侧栏 / 状态栏 F11 沉浸）、禅模式列表化」）。
 *
 * 这一档只断言**模型与数字**：DOM 侧（真实 EditorView 的行淡化、外壳抑制、F11 可达）在
 * `p2-writing-mode-dom.test.tsx`。之所以值得单独一档，是 F-17 的三个风险都不在渲染里：
 *
 *  1. **默认必须关闭**（§6.3）。写作模式一旦成为默认，「一份源码三种模式」的第一屏就不是
 *     用户离开别的编辑器时看到的文档了；因此 `DEFAULT_SETTINGS` 里两个开关必须是 false，
 *     且 `WRITING_OFF` 时 compartment 必须是空扩展（关闭 = 零成本，而不是「装了再关掉」）。
 *  2. **淡化数字必须是量出来的，不是调出来的**。0.65 是被**浅色**主题钉住的（正文墨 4.70，
 *     0.60 就只有 4.03 < AA 4.5），下面用 `contrastModel` 现算一遍；如果有人在 CSS 里另写
 *     一个 opacity，数字变了但这里的计算仍然通过，所以要同时断言 CSS 侧确实引用同一个常量。
 *  3. **打字机的居中算式必须能在没有布局的地方被验证**。jsdom 里所有测量都是 0，视图路径
 *     永远不会滚动，所以几何只能以「把数字递进去」的方式断言 —— 这正是 `typewriterScrollDelta`
 *     返回像素而不是布尔值的原因。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  FOCUS_DIM_OPACITY,
  TYPEWRITER_CENTER_TOLERANCE_PX,
  TYPEWRITER_EDGE_PAD_VH,
  WRITING_OFF,
  blockBounds,
  typewriterScrollDelta,
  undimmedBlocks,
  writingActive,
  writingShell,
  type WritingShell,
} from "../src/app/writingMode";
import { FOCUS_DIM_CLASS, writingModeExtension, writingThemeRules } from "../src/editor/writingMode";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/app/settings";
import { SUBLIME_BINDINGS } from "../src/app/keymap";
import { documentedInputSafeAccels, globalKeymapEntries } from "../src/app/keymapModel";
import { contrastRatio, parseHex, tokensFromCss } from "../src/theme/contrastModel";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/* ------------------------------------------------------------------ */
/* 默认关闭（§6.3）                                                     */
/* ------------------------------------------------------------------ */

describe("F-17 default off (《01》 §6.3 「可选，默认关闭」)", () => {
  it("both switches are false in the shipped defaults", () => {
    expect(DEFAULT_SETTINGS.focusMode).toBe(false);
    expect(DEFAULT_SETTINGS.typewriterMode).toBe(false);
  });

  it("a corrupt settings file cannot turn either switch on by accident", () => {
    const s = sanitizeSettings({ focusMode: "yes", typewriterMode: 1 });
    expect(s.focusMode).toBe(false);
    expect(s.typewriterMode).toBe(false);
    // and a real boolean still survives the sanitizer (the switch is not dropped)
    expect(sanitizeSettings({ focusMode: true, typewriterMode: true }).focusMode).toBe(true);
  });

  it("WRITING_OFF installs no extension at all", () => {
    expect(WRITING_OFF).toEqual({ focus: false, typewriter: false });
    expect(writingActive(WRITING_OFF)).toBe(false);
    expect(writingModeExtension(WRITING_OFF)).toEqual([]);
    expect(writingThemeRules(WRITING_OFF)).toEqual({});
  });

  it("each switch is independent — 打字机 does not imply 专注 and back", () => {
    expect(writingActive({ focus: true, typewriter: false })).toBe(true);
    expect(writingActive({ focus: false, typewriter: true })).toBe(true);
    expect(writingShell(true, SHELL_ON)).toEqual({ sidebar: false, tabbar: false, statusbar: false, minimap: false });
    expect(writingThemeRules({ focus: false, typewriter: true })[".cm-content"]).toBeTruthy();
    expect(writingThemeRules({ focus: false, typewriter: true })[`.cm-line.${FOCUS_DIM_CLASS}`]).toBeUndefined();
    expect(writingThemeRules({ focus: true, typewriter: false })[".cm-content"]).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* 外壳抑制是覆盖，不是写偏好                                            */
/* ------------------------------------------------------------------ */

const SHELL_ON: WritingShell = { sidebar: true, tabbar: true, statusbar: true, minimap: true };

describe("writingShell (《00》 FR-ui-05 「隐藏侧栏/状态栏」)", () => {
  it("off hands back the very object it was given", () => {
    // identity, not a copy: the shell's other predicates (宽度带、F-09 空工作区) already
    // decided these, and a copy would let this module disagree with itself for one render.
    expect(writingShell(false, SHELL_ON)).toBe(SHELL_ON);
  });

  it("on hides all four strips without mutating the real preferences", () => {
    const input = { ...SHELL_ON };
    expect(writingShell(true, input)).toEqual({ sidebar: false, tabbar: false, statusbar: false, minimap: false });
    expect(input, "the caller's settings-derived flags must survive").toEqual(SHELL_ON);
  });

  it("on cannot resurrect a strip the user already hid", () => {
    const oneOff: WritingShell = { sidebar: false, tabbar: true, statusbar: true, minimap: false };
    expect(writingShell(true, oneOff)).toEqual({ sidebar: false, tabbar: false, statusbar: false, minimap: false });
    expect(writingShell(false, oneOff)).toBe(oneOff);
  });
});

/* ------------------------------------------------------------------ */
/* 淡化范围：块 = 空行分隔的连续行                                       */
/* ------------------------------------------------------------------ */

const PARA = ["first para a", "first para b", "", "second para", "", "```", "code a", "code b", "```", "", "tail"];

describe("blockBounds / undimmedBlocks", () => {
  it("a block is the run of non-blank lines around the caret", () => {
    expect(blockBounds(PARA, 0)).toEqual({ from: 0, to: 1 });
    expect(blockBounds(PARA, 1)).toEqual({ from: 0, to: 1 });
    expect(blockBounds(PARA, 3)).toEqual({ from: 3, to: 3 });
  });

  it("a fenced code block stays one block (no blank line inside it)", () => {
    // this is the whole reason blocks are blank-line runs instead of a syntax-tree query:
    // dimming mid-fence would fade the middle of the code the user is reading.
    expect(blockBounds(PARA, 6)).toEqual({ from: 5, to: 8 });
  });

  it("a blank line is its own block, so the caret on a separator lights nothing else", () => {
    expect(blockBounds(PARA, 2)).toEqual({ from: 2, to: 2 });
    expect(blockBounds(PARA, 4)).toEqual({ from: 4, to: 4 });
  });

  it("an empty document and out-of-range lines stay inside the array", () => {
    expect(blockBounds([], 0)).toEqual({ from: 0, to: 0 });
    expect(blockBounds(PARA, -5)).toEqual({ from: 0, to: 1 });
    expect(blockBounds(PARA, 999)).toEqual({ from: 10, to: 10 });
  });

  it("a selection keeps every block it touches lit, de-duplicated and ascending", () => {
    expect(undimmedBlocks(PARA, 0, 1)).toEqual([[0, 1]]);
    // the blank separator *inside* the range is part of the selection, so it is listed as
    // its own block — an honest, invisible no-op (there is no ink on it to fade).
    expect(undimmedBlocks(PARA, 0, 3)).toEqual([
      [0, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(undimmedBlocks(PARA, 6, 7)).toEqual([[5, 8]]);
    expect(undimmedBlocks([], 0, 4)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* 淡化的数字必须过 AA（《00》 FR-a11y / §6.1 对比度）                   */
/* ------------------------------------------------------------------ */

/** What `opacity: a` on ink over the editor background actually composites to. */
function blended(fgHex: string, bgHex: string, a: number): string {
  const fg = parseHex(fgHex)!;
  const bg = parseHex(bgHex)!;
  const mix = (x: number, y: number) => Math.round(x * a + y * (1 - a));
  return (
    "#" +
    [mix(fg.r, bg.r), mix(fg.g, bg.g), mix(fg.b, bg.b)].map((c) => c.toString(16).padStart(2, "0")).join("")
  );
}

describe("FOCUS_DIM_OPACITY is the AA floor, not a taste call", () => {
  const themes = [
    ["dark", tokensFromCss(read("../src/theme/tokens.css"))],
    ["light", tokensFromCss(read("../src/theme/light.css"))],
  ] as const;

  for (const [name, tokens] of themes) {
    it(`dimmed body ink still clears AA 4.5:1 on the editor background (${name})`, () => {
      const bg = tokens.get("--bg-editor")!;
      const ratio = contrastRatio(parseHex(blended(tokens.get("--fg")!, bg, FOCUS_DIM_OPACITY))!, parseHex(bg)!);
      expect(ratio, `${name} body ink at opacity ${FOCUS_DIM_OPACITY}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("the ladder below 0.65 is what pins the figure (light fails first)", () => {
    const light = tokensFromCss(read("../src/theme/light.css"));
    const bg = light.get("--bg-editor")!;
    const at = (a: number) => contrastRatio(parseHex(blended(light.get("--fg")!, bg, a))!, parseHex(bg)!);
    expect(at(0.6)).toBeLessThan(4.5);
    expect(at(FOCUS_DIM_OPACITY)).toBeGreaterThanOrEqual(4.5);
  });

  it("the theme rule interpolates the constant instead of copying it (裁决 19)", () => {
    const rules = writingThemeRules({ focus: true, typewriter: false });
    const dim = rules[`.cm-line.${FOCUS_DIM_CLASS}`]!;
    expect(dim.opacity).toBe(String(FOCUS_DIM_OPACITY));
    // and the stylesheets a browser actually gets carry no second definition of the
    // class — a hand-written 0.6 in app.css would pass the check above while shipping
    // something else (the same single-source rule 裁决 19 exists for).
    const css = [read("../src/app.css"), read("../src/theme/tokens.css"), read("../src/theme/light.css")].join("\n");
    expect(css, "the dim opacity is only defined in one place").not.toMatch(/md-focus-dim/);
  });
});

/* ------------------------------------------------------------------ */
/* 打字机几何（返回像素 = 可在无布局环境验证）                            */
/* ------------------------------------------------------------------ */

describe("typewriterScrollDelta", () => {
  const g = (over: Partial<Parameters<typeof typewriterScrollDelta>[0]>) =>
    typewriterScrollDelta({ blockTop: 300, blockHeight: 20, scrollTop: 200, viewportHeight: 600, padTop: 8, ...over });

  it("is zero when the caret's line already sits mid-viewport", () => {
    // centre of the line is 310; the document y currently mid-viewport is 200 + 300 - 8 = 492
    expect(g({})).toBe(310 - 492);
    expect(g({ blockTop: 482, scrollTop: 200 })).toBe(0);
  });

  it("is positive below the centre and negative above it", () => {
    expect(g({ blockTop: 600 })).toBeGreaterThan(0);
    expect(g({ blockTop: 100 })).toBeLessThan(0);
  });

  it("accounts for the padding above the content (打字机 replaces it)", () => {
    // with the 45vh runway the same scrollTop puts the caret a whole runway further down,
    // so ignoring `padTop` would re-centre against the wrong middle and drift on every key.
    expect(g({ padTop: 0 })).not.toBe(g({ padTop: 450 }));
    // mid-viewport document y is `scrollTop + H/2 - padTop` = 200 + 300 - 450 = 50,
    // so a line centred on 50 (blockTop 40 + height 10) is already centred.
    expect(g({ padTop: 450, blockTop: 40 })).toBe(0);
  });

  it("the tolerance is small enough to notice and big enough to avoid a transaction per key", () => {
    expect(TYPEWRITER_CENTER_TOLERANCE_PX).toBeGreaterThan(0);
    expect(TYPEWRITER_CENTER_TOLERANCE_PX).toBeLessThan(5);
  });

  it("the runway is tall enough to centre the first line", () => {
    // half a viewport minus the runway must be ≤ 0 for line 1 to reach the middle
    expect(TYPEWRITER_EDGE_PAD_VH).toBeGreaterThanOrEqual(40);
    expect(TYPEWRITER_EDGE_PAD_VH).toBeLessThanOrEqual(50);
  });
});

/* ------------------------------------------------------------------ */
/* F11 与键位视图（裁决 16b：视图是从派发表的读出来的，不是手抄表）        */
/* ------------------------------------------------------------------ */

describe("F11 is a real chord everywhere the keymap is read from", () => {
  it("the dispatching table binds it, and only to 专注模式", () => {
    const hits = SUBLIME_BINDINGS.filter((b) => b.accelerator === "F11");
    expect(hits.map((b) => b.command)).toEqual(["view.focusMode"]);
  });

  it("it survives the caret sitting in the editor (the B44 class of bug)", () => {
    // Alt+Z's lesson: a binding absent from INPUT_SAFE is dropped exactly where the
    // command is wanted. 专注模式 is pressed *while writing*, so F11 must be whitelisted.
    expect(documentedInputSafeAccels()).toContain("F11");
  });

  it("the 键位 view shows one F11 column, not a fake mac spelling", () => {
    const row = globalKeymapEntries("sublime").find((e) => e.id === "view.focusMode");
    expect(row, "a bound command needs its documented row").toBeTruthy();
    expect(row!.chords.map((c) => [c.win, c.mac])).toEqual([["F11", "F11"]]);
    expect(row!.chords[0]!.sameElsewhere).toBe(true);
    expect(row!.scope).toBe("input");
  });

  it("打字机模式 has no chord to promise (裁决 41, 先例 view.toggleMinimap)", () => {
    expect(SUBLIME_BINDINGS.some((b) => b.command === "view.typewriterMode")).toBe(false);
    // and therefore no row either — the view only lists chords that actually fire
    expect(globalKeymapEntries("sublime").some((e) => e.id === "view.typewriterMode")).toBe(false);
  });
});
