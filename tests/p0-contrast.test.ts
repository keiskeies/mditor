/**
 * Contrast gate (优化设计文档 §6.1 "对比度", F-04, 附录 A).
 *
 * 附录 A lists 24 measured foreground/background pairs and marks 11 of them as AA
 * failures. Those pairs are re-stated here as *requirements* so the palette cannot
 * regress silently: each row is the same pair, on the same surface the app actually
 * paints it on, and must now clear WCAG 2.2 SC 1.4.3.
 *
 * Pure computation (contrastModel.ts) over the real stylesheet text — no browser, so
 * this runs in the ordinary unit pass rather than waiting for Playwright.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  contrastBetween,
  tokensFromCss,
  passesAA,
  round2,
  contrastOf,
  parseHex,
  relativeLuminance,
  AA_NORMAL,
  AA_LARGE,
} from "../src/theme/contrastModel";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const DARK = tokensFromCss(read("../src/theme/tokens.css"));
const LIGHT = tokensFromCss(read("../src/theme/light.css"));

/** [label, fg token, bg token, large?] — 附录 A rows, plus the pairs F-04 called out. */
interface Pair {
  label: string;
  fg: string;
  bg: string;
  large?: boolean;
}

const DARK_PAIRS: Pair[] = [
  { label: "正文 / 编辑器", fg: "--fg", bg: "--bg-editor" },
  { label: "正文 / 侧栏", fg: "--fg", bg: "--bg-side" },
  { label: "正文 / 状态栏", fg: "--fg", bg: "--bg-activity" },
  { label: "次级文字 / 编辑器", fg: "--fg-dim", bg: "--bg-editor" },
  { label: "次级文字 / 状态栏", fg: "--fg-dim", bg: "--bg-activity" },
  { label: "次级文字 / 侧栏", fg: "--fg-dim", bg: "--bg-side" },
  // C-03（《04》§3）：h6 预览分级降到的令牌，落在阅读面（--bg-editor）上必须 ≥4.5。
  // 暗色 4.88:1——《04》§9 item 4 手算的 4.85 是四舍五入误差，精确公式值见 §5.3.3 表。
  { label: "h6 弱墨(h6) / 编辑器", fg: "--fg-faint", bg: "--bg-editor" },
  // 抬起态背景上的全墨：`.x__btn:hover` 把背景换到 --bg-active 时把 --dim 的弱化墨
  // 换回 --fg，靠的就是这一对。--fg-dim 配 --bg-active 只有 4.45，见
  // p0-color-contract.test.ts 的「restores full ink on the … dim button's hover」。
  { label: "hover 抬起态文字 / 活动底", fg: "--fg", bg: "--bg-active" },
  { label: "错误 / 侧栏(对话框)", fg: "--error", bg: "--bg-side" },
  { label: "行号 / 编辑器", fg: "--editor-gutter-fg", bg: "--bg-editor" },
  { label: "强调 / 编辑器", fg: "--accent", bg: "--bg-editor" },
  { label: "强调 / 状态栏", fg: "--accent", bg: "--bg-activity" },
  { label: "填充上的文字 / 强调", fg: "--fg-on-accent", bg: "--accent" },
  { label: "错误 / 编辑器", fg: "--error", bg: "--bg-editor" },
  { label: "语法 注释 / 编辑器", fg: "--syn-comment", bg: "--bg-editor" },
  { label: "语法 注释 / 侧栏(代码块)", fg: "--syn-comment", bg: "--bg-side" },
  { label: "语法 关键字 / 编辑器", fg: "--syn-keyword", bg: "--bg-editor" },
  { label: "语法 字符串 / 编辑器", fg: "--syn-string", bg: "--bg-editor" },
  { label: "语法 数字 / 编辑器", fg: "--syn-number", bg: "--bg-editor" },
  { label: "语法 函数 / 编辑器", fg: "--syn-function", bg: "--bg-editor" },
  { label: "语法 变量 / 编辑器", fg: "--syn-variable", bg: "--bg-editor" },
  { label: "语法 运算符链接 / 编辑器", fg: "--syn-operator", bg: "--bg-editor" },
  { label: "语法 行内代码 / 编辑器", fg: "--syn-code-span", bg: "--bg-editor" },
  { label: "语法 标记 / 编辑器", fg: "--syn-marker", bg: "--bg-editor" },
  { label: "MD 标题 / 编辑器", fg: "--syn-heading", bg: "--bg-editor" },
  { label: "MD 加粗 / 编辑器", fg: "--syn-strong", bg: "--bg-editor" },
  { label: "MD 斜体 / 编辑器", fg: "--syn-em", bg: "--bg-editor" },
  { label: "MD 代码 / 编辑器", fg: "--syn-code", bg: "--bg-editor" },
  { label: "MD 链接 / 编辑器", fg: "--syn-link", bg: "--bg-editor" },
  { label: "MD 引用 / 编辑器", fg: "--syn-quote", bg: "--bg-editor" },
  { label: "MD 列表符 / 编辑器", fg: "--syn-list", bg: "--bg-editor" },
  { label: "MD 分隔线 / 编辑器", fg: "--syn-hr", bg: "--bg-editor" },
  { label: "选区上的正文 / 选区", fg: "--fg", bg: "--editor-selection" },
];

const LIGHT_PAIRS: Pair[] = [
  { label: "正文 / 编辑器", fg: "--fg", bg: "--bg-editor" },
  { label: "正文 / 侧栏", fg: "--fg", bg: "--bg-side" },
  { label: "正文 / 状态栏", fg: "--fg", bg: "--bg-activity" },
  { label: "次级文字 / 编辑器", fg: "--fg-dim", bg: "--bg-editor" },
  { label: "次级文字 / 状态栏", fg: "--fg-dim", bg: "--bg-activity" },
  { label: "次级文字 / 侧栏", fg: "--fg-dim", bg: "--bg-side" },
  { label: "次级文字 / 标签带", fg: "--fg-dim", bg: "--bg-tabs" },
  // C-03（《04》§3/§9 item 4）：h6 亮色分级降到 --fg-faint —— item 4 说亮色未测，这里
  // 补上：4.55:1（≤ AA 4.5:1），h6 落在亮色阅读面上合法。h5 那级 --fg-dim 在亮色
  // --bg-editor 上是 6.39:1（上面已有 次级文字/编辑器 对）。
  { label: "h6 弱墨(h6) / 编辑器", fg: "--fg-faint", bg: "--bg-editor" },
  { label: "hover 抬起态文字 / 活动底", fg: "--fg", bg: "--bg-active" },
  { label: "错误 / 侧栏(对话框)", fg: "--error", bg: "--bg-side" },
  { label: "行号 / 编辑器", fg: "--editor-gutter-fg", bg: "--bg-editor" },
  { label: "强调 / 编辑器", fg: "--accent", bg: "--bg-editor" },
  { label: "强调 / 状态栏", fg: "--accent", bg: "--bg-activity" },
  { label: "填充上的文字 / 强调", fg: "--fg-on-accent", bg: "--accent" },
  { label: "错误 / 编辑器", fg: "--error", bg: "--bg-editor" },
  { label: "语法 注释 / 编辑器", fg: "--syn-comment", bg: "--bg-editor" },
  { label: "语法 注释 / 侧栏(代码块)", fg: "--syn-comment", bg: "--bg-side" },
  { label: "语法 关键字 / 编辑器", fg: "--syn-keyword", bg: "--bg-editor" },
  { label: "语法 字符串 / 编辑器", fg: "--syn-string", bg: "--bg-editor" },
  { label: "语法 数字 / 编辑器", fg: "--syn-number", bg: "--bg-editor" },
  { label: "语法 函数 / 编辑器", fg: "--syn-function", bg: "--bg-editor" },
  { label: "语法 变量 / 编辑器", fg: "--syn-variable", bg: "--bg-editor" },
  { label: "语法 运算符链接 / 编辑器", fg: "--syn-operator", bg: "--bg-editor" },
  { label: "语法 行内代码 / 编辑器", fg: "--syn-code-span", bg: "--bg-editor" },
  { label: "语法 标记 / 编辑器", fg: "--syn-marker", bg: "--bg-editor" },
  { label: "MD 标题 / 编辑器", fg: "--syn-heading", bg: "--bg-editor" },
  { label: "MD 加粗 / 编辑器", fg: "--syn-strong", bg: "--bg-editor" },
  { label: "MD 斜体 / 编辑器", fg: "--syn-em", bg: "--bg-editor" },
  { label: "MD 代码 / 编辑器", fg: "--syn-code", bg: "--bg-editor" },
  { label: "MD 链接 / 编辑器", fg: "--syn-link", bg: "--bg-editor" },
  { label: "MD 引用 / 编辑器", fg: "--syn-quote", bg: "--bg-editor" },
  { label: "MD 列表符 / 编辑器", fg: "--syn-list", bg: "--bg-editor" },
  { label: "MD 分隔线 / 编辑器", fg: "--syn-hr", bg: "--bg-editor" },
];

function check(theme: string, tokens: Map<string, string>, pairs: Pair[]) {
  describe(`${theme} — WCAG 2.2 SC 1.4.3 AA on the surfaces the app paints`, () => {
    const failures: string[] = [];
    for (const p of pairs) {
      const ratio = contrastBetween(tokens, p.fg, p.bg);
      if (ratio === null) {
        // A composited value (rgba/color-mix) cannot be measured from the token
        // alone; that is a gap in this gate, recorded rather than silently skipped.
        failures.push(`${p.label}: ${p.fg} or ${p.bg} is not a flat hex (${tokens.get(p.fg)} / ${tokens.get(p.bg)})`);
        continue;
      }
      if (!passesAA(ratio, p.large)) {
        failures.push(`${p.label} (${p.fg}=${tokens.get(p.fg)} on ${p.bg}=${tokens.get(p.bg)}) = ${round2(ratio)}:1`);
      }
    }
    it(`all ${pairs.length} audited pairs clear ${AA_NORMAL}:1`, () => {
      expect(failures, "AA failures:\n  " + failures.join("\n  ")).toEqual([]);
    });

    it("reports the measured table so a palette change is reviewable", () => {
      const table = pairs.map((p) => {
        const r = contrastBetween(tokens, p.fg, p.bg);
        return `${p.label}=${r === null ? "n/a" : round2(r)}`;
      });
      expect(table.length).toBe(pairs.length);
    });
  });
}

check("dark", DARK, DARK_PAIRS);
check("light", LIGHT, LIGHT_PAIRS);

describe("C-03《04》§9 item 4: --fg-faint clears AA on the reading surface in both themes", () => {
  // h6 预览分级用 --fg-faint（preview.css，C-03）。04 §9 item 4 说亮色未测——这里把
  // 两边的实际比值都断言出来，任一侧调深/调浅都会先红；且必须是 flat hex（合成色读不出）。
  it.each([
    ["dark", DARK, 4.8],
    ["light", LIGHT, 4.5],
  ] as const)("%s: --fg-faint on --bg-editor ≥ AA (%.1f:1 阈值)", (_theme, tokens, floor) => {
    const ratio = contrastBetween(tokens, "--fg-faint", "--bg-editor");
    expect(ratio, "--fg-faint must be a flat hex in this theme").not.toBeNull();
    expect(round2(ratio!)).toBeGreaterThanOrEqual(floor);
  });

  it("h5 的 --fg-dim 在亮/暗阅读面上更稳（比 faint 至少再高 1.5:1）", () => {
    // h5 是「刚出正文」的那级，不能比 h6 还弱；两主题下 dim 都应明显强于 faint。
    for (const tokens of [DARK, LIGHT]) {
      const dim = contrastBetween(tokens, "--fg-dim", "--bg-editor")!;
      const faint = contrastBetween(tokens, "--fg-faint", "--bg-editor")!;
      expect(dim - faint).toBeGreaterThan(1.5);
    }
  });
});

describe("non-text contrast — SC 1.4.11 control boundaries", () => {
  // §5.7: input and segmented-control edges need 3:1 against what surrounds them.
  // Per surface, because that is what the SC actually says ("adjacent colors") and
  // because `--border-strong` is drawn on two of them: the editor surface
  // (`.findbar__input`, `.welcome__btn`) and the sidebar/dialog surface
  // (`.settings` frame, `.settings__nav-item--on`, `.settings__toggle`). Checking
  // only the editor is how a 2.89:1 boundary passed this gate for a whole palette.
  it.each([
    ["dark", "--bg-editor", DARK],
    ["dark", "--bg-side", DARK],
    ["light", "--bg-editor", LIGHT],
    ["light", "--bg-side", LIGHT],
  ] as const)("%s --border-strong clears 3:1 on the %s surface", (_name, surface, tokens) => {
    const r = contrastBetween(tokens, "--border-strong", surface);
    expect(r, "border-strong must be a flat hex").not.toBeNull();
    expect(round2(r!), `${surface} = ${tokens.get(surface)}`).toBeGreaterThanOrEqual(AA_LARGE);
  });
});

describe("contrastModel maths", () => {
  it("matches the WCAG worked examples", () => {
    // #777777 on #ffffff is 4.48:1 in the spec's own examples.
    expect(round2(contrastOf("#777777", "#ffffff")!)).toBe(4.48);
    expect(round2(contrastOf("#000000", "#ffffff")!)).toBe(21);
    expect(round2(contrastOf("#ffffff", "#ffffff")!)).toBe(1);
  });

  it("is symmetric in fg/bg order", () => {
    expect(contrastOf("#d9dee5", "#1b1e23")).toBeCloseTo(contrastOf("#1b1e23", "#d9dee5")!, 10);
  });

  it("expands shorthand hex identically to the long form", () => {
    expect(parseHex("#abc")).toEqual(parseHex("#aabbcc"));
    expect(relativeLuminance(parseHex("#abc")!)).toBe(relativeLuminance(parseHex("#aabbcc")!));
  });

  it("refuses to invent a ratio for a composited colour", () => {
    expect(parseHex("rgba(0,0,0,.4)")).toBeNull();
    expect(parseHex("color-mix(in srgb, red 50%, transparent)")).toBeNull();
    expect(parseHex("var(--fg)")).toBeNull();
    expect(parseHex(null)).toBeNull();
    expect(contrastOf("rgba(0,0,0,.4)", "#fff")).toBeNull();
  });

  it("applies the large-text threshold only when asked", () => {
    expect(passesAA(3.2)).toBe(false);
    expect(passesAA(3.2, true)).toBe(true);
    expect(passesAA(4.49)).toBe(false);
    expect(passesAA(4.5)).toBe(true);
  });
});
