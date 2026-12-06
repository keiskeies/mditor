/**
 * F-10 / F-11 contract —— 设置对话框（《01》§5.1.3 对话框 + §5.4 Settings 行 + §5.6
 * 「设置搜索无结果」 行 + 《02》 画板 4）。
 *
 * 行为套件（tests/m8-settings.test.tsx、tests/p1-settings-dom）证明面板今天能用；本文件
 * 证明**规格**不会腐烂，因为 F-10 的原始症状全是「说不清但一眼看得出」的东西 —— 720px 一列
 * 排到底、原生复选框和自绘深色 UI 混用、没有分区导航、没有搜索无结果、没有恢复默认确认。
 * 这类东西没有一条会抛异常，所以只能靠四类静态约束守：
 *
 *  1. **数字来自文档**（ruling 19）。《01》的两张表在这里被真的解析出来（load-bearing：
 *     表改了而常量没改就红），`settingsLayout.ts` 把常量作为 `--set-*` 发布，`app.css`
 *     用同一个字面量做 fallback 消费 —— 两侧任一改动都会被抓住。两份文档冲突处（《02》
 *     画板 4 的 860×700 / 导航 176px）按 §5.1.3/§5.4 定案，且冲突本身是断言的一部分，
 *     避免后来人把 artboard 的取整当成第二份规格又改一遍。
 *  2. **控件必须真的自绘**。「原生控件和自绘深色 UI 混用」是 F-10 的原文，而它无法在
 *     jsdom 里用计算样式验证（`css:false`），所以断言下沉到样式文本：复选框被透明覆盖 +
 *     轨道自绘、`<select>` appearance:none + 自绘 chevron、range 自绘轨道与滑块。
 *     保留原生控件本身是刻意的：`getByRole("checkbox"/"combobox")` 既测的是它、读屏 also
 *     读的是它，换成一段 div 就只剩外观。
 *  3. **焦点陷阱的选择器不能把不可 Tab 的元素算进来**。tablist 的 roving tabindex 让未选中
 *     页签带 `tabindex="-1"`；选择器若在 `button` 那一支漏掉排除，环绕就会停在一个
 *     Tab 永远到不了的地方 —— 这条只能靠选择器文本断言。
 *  4. **对话框只认 `--set-*` 与语义令牌**，圆角按 §5.1.3 的 4/6/8 阶梯，且不再出现
 *     `FORBIDDEN_TOKENS`（同 `tests/p0-theme-tokens.test.ts` 的规则，作用域换成本文件
 *     负责的样式段）。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  SETTINGS_W_PX,
  SETTINGS_H_PX,
  SETTINGS_NAV_W_PX,
  SETTINGS_KEYMAP_W_PX,
  SETTINGS_VW_MAX,
  SETTINGS_MAX_H_VH,
  SETTINGS_TOP_VH,
  SETTINGS_HEAD_H_PX,
  SETTINGS_FOOT_H_PX,
  SETTINGS_ROW_H_PX,
  SETTINGS_CTRL_H_PX,
  SETTINGS_TOGGLE_W_PX,
  SETTINGS_TOGGLE_H_PX,
  SETTINGS_TOGGLE_KNOB_PX,
  SETTINGS_HIT_PX,
  SETTINGS_SLIDER_TRACK_PX,
  SETTINGS_SLIDER_THUMB_PX,
  SETTINGS_CSS_VARS,
  SETTINGS_FOCUSABLE,
} from "../src/app/settingsLayout";
import { FORBIDDEN_TOKENS, LOCAL_LAYOUT_TOKENS, PRIMITIVES, SEMANTIC_TOKENS } from "../src/theme/tokenContract";
import { t } from "../src/i18n";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const TOKENS_CSS = read("../src/theme/tokens.css");
const PANEL_TSX = read("../src/panels/settings.tsx");
const LAYOUT_TS = read("../src/app/settingsLayout.ts");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC02 = read("../docs/design/02-页面设计稿.md");

/* ------------------------------------------------------------------ */
/* 文档解析（load-bearing：解析不出来就 throw，不许静默变空话）          */
/* ------------------------------------------------------------------ */

const lines = (s: string) => s.split(/\r\n|\n/);

/** 《01》 §5.1.3 / §5.4 的表格行，按第一列标签取。 */
function docRow(doc: string, label: string): string {
  const row = lines(doc).find((l) => l.startsWith(`| ${label} |`));
  if (!row) throw new Error(`《01》/《02》 has no 「${label}」 row any more`);
  return row;
}

const num = (s: string, re: RegExp, what: string, group = 1): number => {
  const m = re.exec(s);
  if (!m) throw new Error(`the spec no longer states ${what}: ${s}`);
  return Number(m[group]);
};

/** Table cells without the two empty edge cells a `|`-row splits into. */
function cells(row: string): string[] {
  return row.split("|").slice(1, -1).map((c) => c.trim());
}

const DIALOG_ROW = docRow(DOC01, "对话框");
const SETTINGS_ROW = docRow(DOC01, "Settings");
/** §5.6 的文案表：场景 | 标题 | 说明 | 主行动 | 次行动。 */
const NO_RESULT_ROW = docRow(DOC01, "设置搜索无结果");

/* ------------------------------------------------------------------ */
/* 本文件负责的样式段（`.settings` 到键位小节结束，不含 M10 响应式）      */
/* ------------------------------------------------------------------ */

/** Strip comments: a token named in prose is not a declaration or a consumer (F-01
 *  is exactly the bug a comment mention would fake — same rule as p0-theme-tokens). */
const stripCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The settings block of `app.css`: from the section banner to the M10 banner. */
const SETTINGS_CSS = (() => {
  const start = APP_CSS.indexOf("/* ---------------- settings dialog");
  const end = APP_CSS.indexOf("/* ── M10: Mobile responsive shell");
  if (start < 0 || end < start) throw new Error("the settings block of app.css moved or was renamed");
  return stripCss(APP_CSS.slice(start, end));
})();

function rulesFor(sel: string): string[] {
  const out: string[] = [];
  for (const m of SETTINGS_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(",").map((s) => s.trim());
    if (selectors.includes(sel)) out.push(m[2]!);
  }
  if (out.length === 0) throw new Error(`app.css's settings block has no rule for "${sel}"`);
  return out;
}

/**
 * Every declaration that applies to a selector in the settings block.
 *
 * Union rather than "the one rule": `.settings__select` is both in the shared
 * `num/text/select` box and in its own skin rule, and only the pair together is the
 * control's style. Matching whole selectors (not substrings) keeps `.settings__tab`
 * from swallowing `.settings__tab--on`.
 */
function declsFor(sel: string): string {
  return rulesFor(sel).join("\n");
}

/**
 * The one rule that styles a selector on its own. Pairs with `declsFor`: a test that
 * reads a lone declaration (「opacity: 0」, 「background: transparent」) means it, so the
 * selector must not also live in a shared rule — otherwise the "missing" declaration could
 * be hiding in a group rule and the assertion would be checking the wrong thing.
 */
function ruleBody(sel: string): string {
  const all = rulesFor(sel);
  if (all.length !== 1) throw new Error(`"${sel}" is styled by ${all.length} rules — assert with declsFor instead`);
  return all[0]!;
}

/* ------------------------------------------------------------------ */
/* 0. 守卫：文档还解析得出来，下面的比较才有意义                         */
/* ------------------------------------------------------------------ */

describe("F-10 的规格来源仍然解析得出来", () => {
  it("所以常量比较与样式断言不会静默失去意义", () => {
    expect(DIALOG_ROW).toContain("设置");
    expect(SETTINGS_ROW).toContain("760×620");
    expect(NO_RESULT_ROW.split("|")).toHaveLength(7); // 5 cells + 2 empty edges
    expect(cells(NO_RESULT_ROW)).toHaveLength(5);
    // and the files under test really are the files, not empty strings
    expect(SETTINGS_CSS).toContain(".settings__nav-item");
    expect(PANEL_TSX).toContain("SETTINGS_CSS_VARS");
    expect(LAYOUT_TS).toContain("SETTINGS_FOCUSABLE");
  });

  it("§5.4 仍然要求 section/search/no-result/reset-confirm 与 focus trap", () => {
    const c = cells(SETTINGS_ROW);
    expect(c[2]!.split("/").sort()).toEqual(["no-result", "reset-confirm", "search", "section"]);
    expect(c[3]).toContain("focus trap");
    expect(c[3]).toContain("返回焦点");
    expect(c[3]).toContain("tablist");
  });
});

/* ------------------------------------------------------------------ */
/* 1. §5.1.3 / §5.4 的数字 —— 两份文档冲突时 §5.1.3/§5.4 定案            */
/* ------------------------------------------------------------------ */

describe("对话框尺寸只有一个来源（§5.1.3 与 §5.4，不是《02》的 artboard）", () => {
  it("760×620 由两张表共同固定", () => {
    expect(num(DIALOG_ROW, /设置\s*(\d+)×\d+/, "the settings dialog width")).toBe(SETTINGS_W_PX);
    expect(num(DIALOG_ROW, /设置\s*\d+×(\d+)/, "the settings dialog height")).toBe(SETTINGS_H_PX);
    expect(num(SETTINGS_ROW, /(\d+)×(\d+)/, "the settings dialog width")).toBe(SETTINGS_W_PX);
    expect(num(SETTINGS_ROW, /(\d+)×(\d+)/, "the settings dialog height", 2)).toBe(SETTINGS_H_PX);
  });

  it("左侧导航 160px", () => {
    expect(num(SETTINGS_ROW, /左侧\s*(\d+)\s*导航/, "the section-nav width")).toBe(SETTINGS_NAV_W_PX);
  });

  it("《02》 画板 4 的 860×700 / 176px 是取整，定案理由写在模块里", () => {
    const artboard = lines(DOC02).find((l) => l.includes("860×700"));
    expect(artboard, "if 《02》 changed its numbers, re-read the ruling instead of trusting this test").toBeTruthy();
    // 冲突是已知的，所以「谁赢」必须留在代码里，而不是只存在于提交信息里
    expect(SETTINGS_W_PX).not.toBe(860);
    expect(SETTINGS_NAV_W_PX).not.toBe(176);
    expect(LAYOUT_TS).toContain("860×700");
    expect(LAYOUT_TS).toMatch(/§5\.1\.3/);
  });

  it("《02》 独有的结构数字（头部/底部 56、行 46、控件 28）与 artboard 一致", () => {
    const head = lines(DOC02).find((l) => l.startsWith("- 头部 "));
    const foot = lines(DOC02).find((l) => l.startsWith("- 底部 "));
    const row = lines(DOC02).find((l) => l.includes("每行 46px"));
    expect(num(head ?? "", /(\d+)px/, "the header height")).toBe(SETTINGS_HEAD_H_PX);
    expect(num(foot ?? "", /(\d+)px/, "the footer height")).toBe(SETTINGS_FOOT_H_PX);
    expect(row, "《02》 no longer states the 46px row").toBeTruthy();
    expect(SETTINGS_ROW_H_PX).toBe(46);
    expect(SETTINGS_CTRL_H_PX).toBe(28);
  });

  it("开关 34×18 / 滑块 14 与 F-11 的 24px 命中区下限同时成立", () => {
    expect([SETTINGS_TOGGLE_W_PX, SETTINGS_TOGGLE_H_PX, SETTINGS_TOGGLE_KNOB_PX]).toEqual([34, 18, 18]);
    expect(SETTINGS_SLIDER_TRACK_PX).toBe(4);
    expect(SETTINGS_SLIDER_THUMB_PX).toBe(14);
    // F-11: 「统一 24px 命中区」. The switch track is smaller than the hit area on
    // purpose; every other control clears 24 on its own.
    expect(SETTINGS_HIT_PX).toBeGreaterThanOrEqual(24);
    expect(SETTINGS_CTRL_H_PX).toBeGreaterThanOrEqual(24);
    expect(SETTINGS_ROW_H_PX).toBeGreaterThanOrEqual(24);
  });

  it("键位页签比表单更宽（三列），且不会顶破窗口", () => {
    expect(SETTINGS_KEYMAP_W_PX).toBeGreaterThan(SETTINGS_W_PX);
    expect(SETTINGS_VW_MAX).toBeLessThanOrEqual(100);
    expect(SETTINGS_MAX_H_VH + SETTINGS_TOP_VH).toBeLessThanOrEqual(100);
  });
});

/* ------------------------------------------------------------------ */
/* 2. ruling 19：常量 → `--set-*` → CSS 同一字面量                      */
/* ------------------------------------------------------------------ */

describe("--set-* 与 app.css 不许各写一套数", () => {
  const entries = Object.entries(SETTINGS_CSS_VARS) as [keyof typeof SETTINGS_CSS_VARS, string][];

  it("dialog 把每一个常量作为自定义属性发布", () => {
    expect(entries.length).toBeGreaterThan(10);
    for (const [name, value] of entries) expect(value, name).toMatch(/^[\d.]+(px|vh|vw)$/);
    // the panel must publish the object rather than hand-copying values into a style
    expect(PANEL_TSX).toMatch(/style=\{SETTINGS_CSS_VARS/);
  });

  it("`.settings` 用同一个字面量声明每个变量", () => {
    const body = ruleBody(".settings");
    for (const [name, value] of entries) {
      expect(body, `${name} is not declared with the constant's literal`).toContain(`${name}: ${value};`);
    }
  });

  it("消费处写的 fallback 就是那个字面量（组件不挂载时样式仍成立）", () => {
    for (const [name, value] of entries) {
      const re = new RegExp(`var\\(${name},\\s*([^)]*)\\)`, "g");
      const used = [...SETTINGS_CSS.matchAll(re)];
      expect(used.length, `${name} is declared but never consumed`).toBeGreaterThan(0);
      for (const m of used) expect(m[1]!.trim(), `${name} fallback drifted`).toBe(value);
    }
  });

  it("宽度/圆角按 §5.1.3 的阶梯：对话框 8、控件 4", () => {
    const dialog = ruleBody(".settings");
    expect(dialog).toContain("var(--radius-dialog)");
    expect(dialog).toMatch(/width:\s*min\(var\(--set-w,/);
    for (const sel of [".settings__num", ".settings__text", ".settings__select", ".settings__btn", ".settings__tab"]) {
      expect(declsFor(sel), `${sel} must use the control radius`).toContain("var(--radius-control)");
    }
  });
});

/* ------------------------------------------------------------------ */
/* 3. 令牌卫生（同 p0-theme-tokens 的规则，作用域是本文件的样式段）       */
/* ------------------------------------------------------------------ */

describe("设置对话框只用设计令牌", () => {
  /**
   * `--shadow` is declared by the theme (`src/theme/tokens.css`) but is in none of the
   * contract lists — it is neither semantic nor a primitive, so p0 leaves it out.
   * Raising it to the contract for one consumer would overstate it, so the exception
   * lives here with its reason, and the next test pins the one thing it may be used for.
   */
  const SHADOW_TOKEN = "--shadow";
  const allowed = new Set<string>([
    ...SEMANTIC_TOKENS,
    ...PRIMITIVES,
    ...LOCAL_LAYOUT_TOKENS,
    ...Object.keys(SETTINGS_CSS_VARS),
    SHADOW_TOKEN,
  ]);

  it("每个 var() 要么是 --set-*，要么是语义/原语令牌", () => {
    const used = [...SETTINGS_CSS.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(20);
    const unknown = [...new Set(used)].filter((n) => !allowed.has(n));
    expect(unknown, "tokens the theme never publishes").toEqual([]);
  });

  it("唯一的例外 --shadow 由主题声明，且浮层投影只认它（§5.1.3 阴影阶梯）", () => {
    expect(TOKENS_CSS).toContain(`${SHADOW_TOKEN}:`);
    const shadows = [...SETTINGS_CSS.matchAll(/box-shadow:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(shadows.length).toBeGreaterThan(0);
    // `inset` 的那些是分隔线（1px 内阴影），不是高度层级 —— 层级只能来自主题那一档
    const elevation = shadows.filter((s) => !s.startsWith("inset"));
    expect(elevation.length).toBeGreaterThan(0);
    for (const s of elevation) {
      expect(s, "the dialog must not invent its own elevation").toBe(`var(${SHADOW_TOKEN})`);
    }
    // 令牌本身仍是主题那一条，组件侧不许重新定义数值
    expect(LAYOUT_TS).not.toContain(SHADOW_TOKEN);
  });

  it(`不出现 FORBIDDEN_TOKENS（${FORBIDDEN_TOKENS.join(", ")}）`, () => {
    // Compare extracted names, not substrings: `--bg` is forbidden while `--bg-window`
    // is required, and a substring check cannot tell them apart.
    const names = new Set([...SETTINGS_CSS.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((m) => m[1]!));
    for (const bad of FORBIDDEN_TOKENS) {
      expect(names.has(bad), `${bad} is forbidden`).toBe(false);
      expect(SETTINGS_CSS, `${bad} must not be declared`).not.toMatch(new RegExp(`${bad.replace(/-/g, "\\-")}\\s*:`));
    }
  });
});

/* ------------------------------------------------------------------ */
/* 4. F-10 的「原生控件与自绘 UI 混用」必须在样式层修好                 */
/* ------------------------------------------------------------------ */

describe("控件体系是画板 4 的那五件套，不是原生外观", () => {
  it("复选框：原生 input 保留（角色/键盘），外观由自绘轨道承担", () => {
    const check = ruleBody(".settings__check");
    expect(check).toContain("opacity: 0");
    expect(check).toContain("appearance: none");
    // the hit area is the whole 34×24, not the 13px system box
    expect(check).toContain("inset: 0");
    expect(SETTINGS_CSS).toContain(".settings__check:checked + .settings__toggle");
    expect(SETTINGS_CSS).toContain(".settings__check:focus-visible + .settings__toggle");
    const toggle = ruleBody(".settings__toggle");
    expect(toggle).toContain("var(--set-toggle-w");
    expect(SETTINGS_CSS).toContain(".settings__toggle::after");
    expect(SETTINGS_CSS).toContain("translateX(");
    // 装饰必须是装饰：读屏不能读出第二个「复选框」
    expect(PANEL_TSX).toMatch(/className="settings__toggle"\s+aria-hidden="true"/);
  });

  it("下拉：appearance:none + 自绘 chevron（保留 combobox 角色）", () => {
    // 刻意跨两条规则：`num/text/select` 共用的盒子给高度与边框，自己的皮肤规则给箭头
    const sel = declsFor(".settings__select");
    expect(sel).toContain("appearance: none");
    expect(sel).toContain("background-image");
    expect(sel).toContain("var(--fg-dim)");
    expect(sel).toContain("var(--set-ctrl-h");
  });

  it("滑块：自绘 4px 轨道 + 14px 滑块，两端前缀齐全，命中区 24px", () => {
    expect(SETTINGS_CSS).toContain(".settings__slider::-webkit-slider-runnable-track");
    expect(SETTINGS_CSS).toContain(".settings__slider::-webkit-slider-thumb");
    expect(SETTINGS_CSS).toContain(".settings__slider::-moz-range-track");
    expect(SETTINGS_CSS).toContain(".settings__slider::-moz-range-thumb");
    const thumb = SETTINGS_CSS.slice(SETTINGS_CSS.indexOf(".settings__slider::-webkit-slider-thumb"));
    expect(thumb).toContain("var(--set-slider-thumb");
    // F-11: the 14px thumb is what you *see*, not what you must hit. The input is the
    // 24px target with the 14px painted band as its content box, so no `::before`
    // overlay is needed (and none of the prefixes may shrink back to 14px).
    const slider = ruleBody(".settings__slider");
    expect(slider).toContain("height: var(--set-hit");
    expect(slider).toMatch(/padding:\s*5px 0/);
    expect(slider).toContain("box-sizing: border-box");
  });

  it("恢复默认弱化、完成是唯一主行动（《02》 底部条）", () => {
    expect(ruleBody(".settings__btn--quiet")).toContain("background: transparent");
    const go = ruleBody(".settings__btn--go");
    expect(go).toContain("var(--accent)");
    expect(go).toContain("var(--fg-on-accent)");
    // exactly the 完成 button carries the accent besides the confirm's 恢复默认
    expect(PANEL_TSX).toMatch(/settings__btn settings__btn--go" data-testid="settings-close"/);
    expect(PANEL_TSX).toMatch(/data-testid="settings-close"[\s\S]{0,120}t\("common\.done"\)/);
  });

  it("键位宽度用 data-tab 而不是 `:has()`（与 dialog 状态同源）", () => {
    expect(PANEL_TSX).toMatch(/data-tab=\{tab\}/);
    expect(SETTINGS_CSS).toContain('.settings[data-tab="keymap"]');
    expect(SETTINGS_CSS).not.toContain(":has(.keymap)");
  });
});

/* ------------------------------------------------------------------ */
/* 5. §5.6 文案行 —— 标题/说明/主行动三件事都取自文档                   */
/* ------------------------------------------------------------------ */

describe("§5.6「设置搜索无结果」的三格都渲染出来", () => {
  it("面板的三个字符串与文档一字不差", () => {
    // 场景 | 标题 | 说明 | 主行动 | 次行动 —— 前两格是场景，不是文案
    const [, , title, hint, action] = NO_RESULT_ROW.split("|").map((c) => c.trim());
    expect(t("settings.empty")).toBe(title);
    expect(t("settings.emptyHint")).toBe(hint);
    expect(t("settings.clearSearch")).toBe(action);
  });

  it("遵守 §5.6 的写作要求：标题 ≤12 字、说明 ≤40 字、主行动动词开头", () => {
    expect([...t("settings.empty")].length).toBeLessThanOrEqual(12);
    expect([...t("settings.emptyHint")].length).toBeLessThanOrEqual(40);
    expect(t("settings.clearSearch")).toMatch(/^(清除|清空|Clear)/);
  });

  it("恢复默认确认说明存在且不超过 40 字", () => {
    expect(t("settings.resetConfirm").length).toBeGreaterThan(0);
    expect([...t("settings.resetConfirm")].length).toBeLessThanOrEqual(40);
  });
});

/* ------------------------------------------------------------------ */
/* 6. 焦点陷阱：选择器不能把不可 Tab 的元素算进环里                     */
/* ------------------------------------------------------------------ */

describe("SETTINGS_FOCUSABLE 与 roving tabindex 共处", () => {
  it("每一支都排除 tabindex=-1", () => {
    const clauses = SETTINGS_FOCUSABLE.split(",").map((c) => c.trim());
    expect(clauses.length).toBeGreaterThanOrEqual(5);
    for (const c of clauses) expect(c, `${c} would match a non-tabbable element`).toContain(':not([tabindex="-1"])');
    for (const tag of ["button", "input", "select", "textarea"]) {
      const clause = clauses.find((c) => c.startsWith(`${tag}:`));
      expect(clause, `${tag} clause missing from the focus-trap selector`).toBeTruthy();
      expect(clause!, `${tag} clause missing disabled exclusion`).toContain(":not([disabled])");
    }
  });

  it("面板里有 roving tabindex 供它排除", () => {
    expect(PANEL_TSX).toMatch(/tabIndex=\{tab === "settings" \? 0 : -1\}/);
    expect(PANEL_TSX).toMatch(/tabIndex=\{tab === "keymap" \? 0 : -1\}/);
  });

  it("trap 与归还焦点都在面板里，且不会与「打开即重置」挤在同一个 effect", () => {
    expect(PANEL_TSX).toMatch(/SETTINGS_FOCUSABLE/);
    expect(PANEL_TSX).toContain('if (e.key !== "Tab") return;');
    expect(PANEL_TSX).toContain("addEventListener(\"keydown\", onKey, true)");
    expect(PANEL_TSX).toMatch(/const opener = document\.activeElement/);
    // 若确认状态与 setQuery("") 同处一个 effect，重跑就会把刚打开的确认关掉
    const openReset = PANEL_TSX.indexOf("setActiveGroup(\"appearance\")");
    const trapDeps = PANEL_TSX.indexOf("[open, confirmReset]");
    expect(openReset).toBeGreaterThan(-1);
    expect(trapDeps).toBeGreaterThan(openReset);
    expect(PANEL_TSX.slice(openReset, trapDeps)).not.toContain("setQuery(\"\");");
  });

  it("确认状态吃掉 Escape，而不是连带关掉对话框", () => {
    expect(PANEL_TSX).toContain("if (confirmReset) {");
    const esc = PANEL_TSX.indexOf('if (e.key === "Escape")');
    const close = PANEL_TSX.indexOf("close();", esc);
    expect(PANEL_TSX.indexOf("if (confirmReset) {", esc)).toBeLessThan(close);
  });
});

/* ------------------------------------------------------------------ */
/* 7. 分区导航：只列有内容的分区，且当前项有语义                        */
/* ------------------------------------------------------------------ */

describe("左侧分区导航（§5.4 「section」）", () => {
  it("导航项来自过滤后的分组，不是写死的五个名字", () => {
    expect(PANEL_TSX).toMatch(/const navGroups = tab === "settings" \? groups : \[\]/);
    expect(PANEL_TSX).toMatch(/navGroups\.map/);
    expect(PANEL_TSX).toMatch(/data-testid=\{`settings-nav-\$\{g\.id\}`\}/);
    // 键位页签没有分区可言 → 不渲染导航（也不会留一条空栏）
    expect(PANEL_TSX).toMatch(/navGroups\.length > 0 &&/);
  });

  it("当前项用 aria-current 表达，滚动与点击都会更新它", () => {
    expect(PANEL_TSX).toMatch(/aria-current=\{g\.id === active \? "true" : undefined\}/);
    expect(PANEL_TSX).toContain("onScroll={onBodyScroll}");
    expect(PANEL_TSX).toContain("body.getBoundingClientRect().height > 0");
  });

  it("导航有可及名称，语言环境由 i18n 提供", () => {
    expect(PANEL_TSX).toMatch(/aria-label=\{t\("settings\.navAria"\)\}/);
    expect(t("settings.navAria").length).toBeGreaterThan(0);
  });

  it("导航项的高度也走常量，不是顺手写死的 28", () => {
    // 「同一字面量」只保证写出来的 var() 没跑偏；一个裸 `height: 28px` 会绕过常量，
    // 于是改常量时导航先掉队 —— 所以这里按元素逐个要 var()。
    expect(ruleBody(".settings__nav-item")).toContain("height: var(--set-ctrl-h");
    const bare = [...SETTINGS_CSS.matchAll(/height:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(bare, "every height must come from a --set-* constant").toEqual([]);
  });

  it(`头部不再重复标题：页签条就是可见名称（且 24px 命中区由 --set-ctrl-h 保证）`, () => {
    expect(PANEL_TSX).not.toContain('className="settings__title"');
    expect(ruleBody(".settings__tab")).toContain("var(--set-ctrl-h");
    // 关闭仍在头部（《02》：标题 + 全局搜索 + 关闭），且有名称
    expect(PANEL_TSX).toMatch(/data-testid="settings-x"[\s\S]{0,80}aria-label=\{t\("common\.close"\)\}/);
    expect(ruleBody(".settings__x")).toContain("var(--set-hit");
  });
});
