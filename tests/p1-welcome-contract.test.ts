/**
 * F-09 契约 —— 空状态重做（《01》§3.3 F-09 / 《02》§1 欢迎页 artboard 1）。
 *
 * F-09 的原始症状是三处同时说同一句「还没有工作区」（空欢迎卡、侧栏提示、空白标签栏），
 * 而三处都不教产品真正的卖点（一份源码三种模式），也不给最近文件任何解释。本文件因此断言
 * 的不是「有没有一行字」，而是四条结构性约束：
 *
 *  1. **可见性判定是纯函数**。「无工作区时默认隐藏侧栏与标签栏」与《00》FR-ui-03
 *     （每种布局都要有标签栏和侧栏，P0）看起来直接冲突，两者只在「无工作区」被理解成
 *     *没有打开任何文档且没有加载文件夹* 时才同时成立 —— 从文件选择器直接打开一个 .md
 *     的会话仍然有标签，那条标签栏是唯一寻址它们的东西，必须留着。判定所以写在
 *     `welcomeLayout.ts` 里，测试可以穷举四种会话组合，而不必靠肉眼截图去猜。
 *  2. **数字来自文档**（ruling 19）。《02》的规格表在这里被真的解析出来（load-bearing：
 *     表改了而常量没改就红），组件再把常量作为 inline 自定义属性发布，`app.css` 用同一个
 *     字面量做 fallback 消费。`css:false` 下读不到计算样式，所以样式侧只做文本断言。
 *  3. **快捷键不硬编码**（F-19 的规则提前执行）。提示里的键位从当前 keymap 表推导，
 *     改绑定后提示不会变陈旧；平台拼写按运行平台而不是按写代码的人。
 *  4. **「最近」只有一份数据源**。F-09 的「不重复渲染」指的是一个 store（`useRecentDocs`），
 *     不是把同一段 JSX 拷两遍 —— 本文件断言两个面都读它。
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  WELCOME_WIDE_MIN_PX,
  WELCOME_INNER_MAX_PX,
  WELCOME_RECENT_MAX,
  WELCOME_CSS_VARS,
  WELCOME_TITLE_PX,
  WELCOME_TITLE_LINE,
  WELCOME_SUB_PX,
  WELCOME_SUB_LINE,
  WELCOME_BTN_H_PX,
  WELCOME_MODE_RADIUS_PX,
  WELCOME_MODE_ROW_H_PX,
  WELCOME_RECENT_ROW_H_PX,
  WELCOME_ICON_PX,
  welcomeBand,
  isEmptyWorkspace,
  shouldShowTabBar,
  shouldShowSidebar,
  sidebarShowsStartCard,
  chordFor,
  relativeTime,
  hasRecentTime,
} from "../src/app/welcomeLayout";
import { SUBLIME_BINDINGS } from "../src/app/keymap";
import { bindingsForStyle, displayAccelerator, displayAcceleratorMac } from "../src/app/keymapModel";
import { primeChordPlatform, getCachedChordPlatform } from "../src/app/chordPlatform";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const WELCOME_TSX = read("../src/panels/welcome.tsx");
const SIDEBAR_TSX = read("../src/panels/sidebar.tsx");
const APP_TSX = read("../src/App.tsx");
const DOC02 = read("../docs/design/02-页面设计稿.md");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");

/* ------------------------------------------------------------------ */
/* 《02》 §1 规格表 —— 文档是唯一数字来源（ruling 19）                  */
/* ------------------------------------------------------------------ */

/** artboard 1 「规格」 table row by its 元素 label. Throws so a renamed row cannot turn
 *  the assertions below into `undefined === undefined`. */
function specRow(label: string): string {
  const row = DOC02.split(/\r\n|\n/).find((l) => l.startsWith(`| ${label} |`));
  if (!row) throw new Error(`《02》 has no 「${label}」 规格 row any more`);
  return row;
}

const num = (s: string, re: RegExp, what: string): number => {
  const m = re.exec(s);
  if (!m) throw new Error(`《02》 规格 row no longer states ${what}: ${s}`);
  return Number(m[1]);
};

const TITLE = specRow("标题");
const SUB = specRow("副标题");
const BTN = specRow("主按钮");
const MODE_CARD = specRow("模式卡");
const RECENT = specRow("最近文件");

/* ------------------------------------------------------------------ */
/* 本文件的守卫：防止这些断言悄悄变成空话                              */
/* ------------------------------------------------------------------ */

describe("《02》 §1 的数字仍然解析得出来", () => {
  it("所以下面的常量比较不会静默失去意义", () => {
    expect(num(TITLE, /(\d+(?:\.\d+)?)px/, "the title size")).toBe(WELCOME_TITLE_PX);
    expect(num(TITLE, /\/\s*(\d+(?:\.\d+)?)/, "the title line-height")).toBe(WELCOME_TITLE_LINE);
    expect(TITLE).toContain("700");
    expect(num(SUB, /(\d+(?:\.\d+)?)px/, "the subtitle size")).toBe(WELCOME_SUB_PX);
    expect(num(SUB, /\/\s*(\d+(?:\.\d+)?)/, "the subtitle line-height")).toBe(WELCOME_SUB_LINE);
    expect(SUB).toContain("--fg-dim");
    expect(num(BTN, /(\d+(?:\.\d+)?)px/, "the primary button height")).toBe(WELCOME_BTN_H_PX);
    expect(num(MODE_CARD, /圆角\s*(\d+(?:\.\d+)?)px/, "the mode-card radius")).toBe(WELCOME_MODE_RADIUS_PX);
    expect(num(MODE_CARD, /行高\s*(\d+(?:\.\d+)?)px/, "the mode row height")).toBe(WELCOME_MODE_ROW_H_PX);
    expect(MODE_CARD).toContain("--bg-hover");
    expect(num(RECENT, /行高\s*(\d+(?:\.\d+)?)px/, "the recent row height")).toBe(WELCOME_RECENT_ROW_H_PX);
    expect(num(RECENT, /图标\s*(\d+)/, "the recent icon size")).toBe(WELCOME_ICON_PX);
    expect(RECENT).toContain("--fg-faint");
    // and the stylesheets/components under test really are the files, not empty strings
    expect(APP_CSS).toContain(".welcome__btn");
    expect(WELCOME_TSX).toContain("welcome__mode");
    expect(SIDEBAR_TSX).toContain("sidebar-start");
  });

  it("《01》 F-09 的四条建议仍然是四条", () => {
    const lines = DOC01.split(/\r\n|\n/);
    const start = lines.findIndex((l) => l.startsWith("#### F-09"));
    expect(start).toBeGreaterThan(-1);
    const bullets = lines.slice(start, start + 20).filter((l) => l.startsWith("- "));
    expect(bullets.length).toBe(4);
    // 逐条对应本文件的一组断言
    expect(bullets.some((b) => b.includes("隐藏侧栏与标签栏"))).toBe(true);
    expect(bullets.some((b) => b.includes("开始"))).toBe(true);
    expect(bullets.some((b) => b.includes("快捷键提示"))).toBe(true);
    expect(bullets.some((b) => b.includes("共享同一列表"))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 1. 可见性判定：F-09 与《00》FR-ui-03 的共存方式                     */
/* ------------------------------------------------------------------ */

describe("F-09 的空会话只有一个定义", () => {
  it("既没有打开的文档、也没有加载文件夹", () => {
    expect(isEmptyWorkspace(false, null)).toBe(true);
    expect(isEmptyWorkspace(true, null)).toBe(false);
    expect(isEmptyWorkspace(false, "/Root")).toBe(false);
    expect(isEmptyWorkspace(true, "/Root")).toBe(false);
  });

  it("标签栏只在空会话隐藏（FR-ui-03 的例外只有这一个）", () => {
    expect(shouldShowTabBar(false, null)).toBe(false);
    // 直接从文件选择器打开的会话：有标签但没有工作区，那条标签栏是标签的唯一入口
    expect(shouldShowTabBar(true, null)).toBe(true);
    expect(shouldShowTabBar(true, "/Root")).toBe(true);
  });

  it("侧栏是「默认隐藏」而不是「强制隐藏」", () => {
    // 《02》「按 Ctrl/⌘+B 仍可随时打开侧栏」：空会话里用户动作说了算（sidebarRevealed），
    // 其他会话仍然听持久化的「显示侧栏」偏好，否则设置界面会撒谎。
    expect(shouldShowSidebar(false, null, true, false)).toBe(false);
    expect(shouldShowSidebar(false, null, true, true)).toBe(true);
    expect(shouldShowSidebar(false, null, false, true)).toBe(true);
    expect(shouldShowSidebar(true, null, true, false)).toBe(true);
    expect(shouldShowSidebar(true, null, false, false)).toBe(false);
    expect(shouldShowSidebar(true, "/Root", true, false)).toBe(true);
    expect(shouldShowSidebar(true, "/Root", false, true)).toBe(false);
  });

  it("「开始」卡替换的是整个页签条，且只在真空会话", () => {
    expect(sidebarShowsStartCard(false, null, "files")).toBe(true);
    // 有文档时 大纲 是有用的页签（《00》FR-nav-01「三种模式下都能打开大纲」）
    expect(sidebarShowsStartCard(true, null, "files")).toBe(false);
    expect(sidebarShowsStartCard(false, "/Root", "files")).toBe(false);
    // 显式要求的页签（如在文件里查找）必须能到达自己的面板，不能被卡片挡住
    expect(sidebarShowsStartCard(false, null, "search")).toBe(false);
    expect(sidebarShowsStartCard(false, null, "outline")).toBe(false);
  });

  it("App 与侧栏读的是同一组判定，不是各自重新推导", () => {
    for (const fn of ["shouldShowTabBar", "shouldShowSidebar", "isEmptyWorkspace"]) {
      expect(APP_TSX, `App.tsx must call ${fn}()`).toContain(fn);
    }
    expect(SIDEBAR_TSX).toContain("sidebarShowsStartCard");
    // 反面：组件里不该再出现「自己算一遍」的可见性表达式
    expect(WELCOME_TSX).toContain("shouldShowTabBar");
  });
});

/* ------------------------------------------------------------------ */
/* 2. 折叠带宽：CSS 读 [data-band]，不重复写断点                       */
/* ------------------------------------------------------------------ */

describe("欢迎页的两栏 → 单栏折叠只有一个来源", () => {
  it("宽度由 TS 决定，0（尚未测量）保留更完整的双栏", () => {
    expect(welcomeBand(0)).toBe("wide");
    expect(welcomeBand(WELCOME_WIDE_MIN_PX)).toBe("wide");
    expect(welcomeBand(WELCOME_WIDE_MIN_PX - 1)).toBe("narrow");
    expect(welcomeBand(1440)).toBe("wide");
    expect(welcomeBand(600)).toBe("narrow");
  });

  it("样式表按 [data-band] 折叠，而不是自己再写一个断点", () => {
    expect(APP_CSS).toMatch(/\.welcome__inner\[data-band="narrow"\]/);
    // ruling 19：欢迎页的列宽不写在样式表里（只作为 var() 的 fallback 字面量出现一次），
    // 且那个 fallback 必须与常量同值 —— 组件没挂载/属性没发布时它才是真正生效的那个数。
    const fallbacks = APP_CSS.match(/max-width:\s*var\(--welcome-inner-max[^)]*\)/g) ?? [];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toBe(`max-width: var(--welcome-inner-max, ${WELCOME_INNER_MAX_PX}px)`);
    // 组件确实发布的是它，而不是把 1080 直接写进 JSX
    expect(WELCOME_TSX).toContain("WELCOME_CSS_VARS");
    expect(WELCOME_TSX).toContain('data-band={band}');
  });

  it("发布的每个自定义属性都被样式表消费", () => {
    for (const name of Object.keys(WELCOME_CSS_VARS)) {
      expect(APP_CSS, `${name} is published but never consumed`).toContain(`var(${name}`);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 3. 快捷键提示：从绑定表推导，按平台拼写                             */
/* ------------------------------------------------------------------ */

describe("F-09 的快捷键提示不会变陈旧", () => {
  afterEach(() => primeChordPlatform(null));

  it("Win/Linux 拼写用修饰词，与菜单栏一致", () => {
    const b = bindingsForStyle("sublime");
    expect(chordFor("file.openFolder", b, "windows")).toBe("Ctrl+Shift+O");
    expect(chordFor("view.toggleSidebar", b, "windows")).toBe("Ctrl+B");
    expect(chordFor("view.commandPalette", b, "windows")).toBe("Ctrl+Shift+P");
    expect(chordFor("view.quickOpen", b, "windows")).toBe("Ctrl+P");
  });

  it("macOS 拼写用符号且顺序固定（⌥⌘⇧+键）", () => {
    const b = bindingsForStyle("sublime");
    expect(chordFor("file.openFolder", b, "macos")).toBe("⌘⇧O");
    expect(chordFor("view.modeSource", b, "macos")).toBe("⌥⌘1");
    expect(chordFor("view.toggleSidebar", b, "macos")).toBe("⌘B");
  });

  it("未知命令返回空串而不是编造一个键位", () => {
    expect(chordFor("nope.nothing", bindingsForStyle("sublime"), "windows")).toBe("");
  });

  it("两个打印器对同一个 chord 只有一种拼法", () => {
    // `keymapModel` 是键位面板的官方拼写器（appendix A 冻结的就是它）。欢迎页/开始卡的提示
    // 走 `chordFor`，两条代码路径 —— 一旦分叉，同一个 Cmd+Shift+O 会在两个界面长得不一样，
    // 用户没法把提示和菜单对上。这里按提示里真的出现的命令逐个对齐，而不是抽查两三个。
    const b = bindingsForStyle("sublime");
    const hinted = [...`${WELCOME_TSX}\n${SIDEBAR_TSX}`.matchAll(/command="([a-zA-Z.]+)"/g)].map((m) => m[1]!);
    expect(hinted.length).toBeGreaterThan(4);
    for (const cmd of hinted) {
      const accel = b.find((x) => x.command === cmd)?.accelerator;
      expect(accel, `${cmd} is hinted but unbound`).toBeTruthy();
      expect(chordFor(cmd, b, "windows"), `${cmd} win`).toBe(displayAccelerator(accel!));
      expect(chordFor(cmd, b, "macos"), `${cmd} mac`).toBe(displayAcceleratorMac(accel!));
    }
  });

  it("提示里的每个命令都真的出现在欢迎页/开始卡上", () => {
    const hinted = [...`${WELCOME_TSX}\n${SIDEBAR_TSX}`.matchAll(/command="([a-zA-Z.]+)"/g)].map((m) => m[1]!);
    expect(hinted.length).toBeGreaterThan(4);
    const known = new Set(SUBLIME_BINDINGS.map((x) => x.command));
    for (const cmd of hinted) expect(known.has(cmd), `${cmd} has no binding to hint`).toBe(true);
  });

  it("平台来自桥接层，不是写死 windows（§5.6「按平台格式化」）", () => {
    expect(WELCOME_TSX + SIDEBAR_TSX).not.toMatch(/"windows"/);
    expect(getCachedChordPlatform()).toBe("windows");
    primeChordPlatform("macos");
    expect(getCachedChordPlatform()).toBe("macos");
    expect(chordFor("view.modeLive", bindingsForStyle("sublime"), getCachedChordPlatform())).toBe("⌥⌘3");
  });
});

/* ------------------------------------------------------------------ */
/* 4. 「最近」列表：一份数据、有时间列、空态有解释                      */
/* ------------------------------------------------------------------ */

describe("「最近」列的口径", () => {
  it("条目上限是文档口径（「最多 5–10 条」）", () => {
    expect(WELCOME_RECENT_MAX).toBeGreaterThanOrEqual(5);
    expect(WELCOME_RECENT_MAX).toBeLessThanOrEqual(10);
    expect(WELCOME_TSX).toContain("WELCOME_RECENT_MAX");
    expect(SIDEBAR_TSX).toContain("WELCOME_RECENT_MAX");
  });

  it("两个面读的是同一个 store", () => {
    expect(WELCOME_TSX).toContain("useRecentDocs");
    expect(SIDEBAR_TSX).toContain("useRecentDocs");
    expect(SIDEBAR_TSX).toContain('className="welcome__file"');
  });

  it("相对时间：分钟 → 小时 → 天 → 日期，未来时钟读作「刚刚」", () => {
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    // 所有形态都出自 Intl（§5.6 要求按 locale 格式化），而 Intl 的中文输出在不同 ICU
    // 版本里空格不一，所以比较时统一去掉空白，断言的是量级而不是排版。
    const flat = (s: string) => s.replace(/\s/g, "");
    const t = (mins: number, locale = "zh-CN") => flat(relativeTime(now - mins * 60_000, now, locale));
    expect(t(0)).toBe("刚刚");
    expect(t(-5)).toBe("刚刚"); // 时钟漂到未来不能读成「-5 分钟后」
    expect(t(2)).toBe("2分钟前");
    expect(t(120)).toBe("2小时前");
    expect(t(60 * 26)).toBe("昨天");
    expect(t(60 * 24 * 3)).toBe("3天前");
    expect(t(60 * 24 * 20)).toMatch(/^1[01]月\d+日$/);
    expect(t(2, "en")).toBe("2minutesago");
  });

  it("旧格式（没有时间戳）不开第二份时间列", () => {
    expect(hasRecentTime(undefined)).toBe(false);
    expect(hasRecentTime(null)).toBe(false);
    expect(hasRecentTime(0)).toBe(false);
    expect(hasRecentTime(Number.NaN)).toBe(false);
    expect(hasRecentTime(1_700_000_000_000)).toBe(true);
    expect(WELCOME_TSX).toContain("hasRecentTime");
    expect(SIDEBAR_TSX).toContain("hasRecentTime");
  });
});

/* ------------------------------------------------------------------ */
/* 5. 样式表侧：《02》 的数字落到 app.css（css:false，只能读文本）      */
/* ------------------------------------------------------------------ */

/** The winning declaration of `prop` for an exact selector (cascade order respected). */
function decl(css: string, selector: string, prop: string): string | undefined {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let found: string | undefined;
  for (const block of body.split("}")) {
    const i = block.indexOf("{");
    if (i < 0) continue;
    const sels = block.slice(0, i).split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (!sels.includes(selector)) continue;
    for (const line of block.slice(i + 1).split(";")) {
      const [p, ...rest] = line.split(":");
      if (!p || !rest.length) continue;
      if (p.trim() === prop) found = rest.join(":").trim();
    }
  }
  return found;
}

/** Either a plain px value or the published custom property that carries it. */
function pxOrToken(selector: string, prop: string, token: string, literal: number): void {
  const v = decl(APP_CSS, selector, prop);
  expect(v, `${selector} { ${prop} } is missing`).toBeDefined();
  const ok = v === `${literal}px` || v === `var(${token}, ${literal}px)`;
  expect(ok, `${selector} { ${prop}: ${v} } — expected ${literal}px (or var(${token}))`).toBe(true);
}

/**
 * The same contract for a unitless multiplier (`line-height: 1.24`). A `px` helper
 * applied here would demand `1.24px`, i.e. a 1px-tall title, and the failure message
 * would point at the stylesheet instead of at the helper.
 */
function numOrToken(selector: string, prop: string, token: string, literal: number): void {
  const v = decl(APP_CSS, selector, prop);
  expect(v, `${selector} { ${prop} } is missing`).toBeDefined();
  const ok = v === `${literal}` || v === `var(${token}, ${literal})`;
  expect(ok, `${selector} { ${prop}: ${v} } — expected ${literal} (or var(${token}))`).toBe(true);
}

describe("《02》 规格在 app.css 里生效", () => {
  it("标题 / 副标题 / 主按钮 / 模式卡 / 最近行", () => {
    pxOrToken(".welcome__headline", "font-size", "--welcome-title-px", WELCOME_TITLE_PX);
    numOrToken(".welcome__headline", "line-height", "--welcome-title-line", WELCOME_TITLE_LINE);
    expect(decl(APP_CSS, ".welcome__headline", "font-weight")).toBe("700");
    expect(decl(APP_CSS, ".welcome__headline em", "color")).toContain("var(--accent)");
    pxOrToken(".welcome__sub", "font-size", "--welcome-sub-px", WELCOME_SUB_PX);
    numOrToken(".welcome__sub", "line-height", "--welcome-sub-line", WELCOME_SUB_LINE);
    expect(decl(APP_CSS, ".welcome__sub", "color")).toBe("var(--fg-dim)");
    pxOrToken(".welcome__btn", "min-height", "--welcome-btn-h", WELCOME_BTN_H_PX);
    expect(decl(APP_CSS, ".welcome__btn--primary", "background")).toContain("var(--accent)");
    expect(decl(APP_CSS, ".welcome__btn--primary", "color")).toBe("var(--fg-on-accent)");
    pxOrToken(".welcome__modes", "border-radius", "--welcome-mode-radius", WELCOME_MODE_RADIUS_PX);
    pxOrToken(".welcome__mode", "min-height", "--welcome-mode-row-h", WELCOME_MODE_ROW_H_PX);
    expect(decl(APP_CSS, ".welcome__mode:hover", "background")).toContain("var(--bg-hover)");
    pxOrToken(".welcome__file", "min-height", "--welcome-recent-row-h", WELCOME_RECENT_ROW_H_PX);
    expect(decl(APP_CSS, ".welcome__file-dir", "color")).toBe("var(--fg-faint)");
    expect(decl(APP_CSS, ".welcome__file-time", "color")).toBe("var(--fg-faint)");
  });

  it("图标统一 14px（SVG 上的 width/height 属性，与文件树同一档）", () => {
    // F-13 lifted the glyphs out of welcome.tsx into the shell-wide `Icon`, so the size is
    // no longer spelled out at each call site — it is the shared default. Asserting the
    // literal `width="14"` in this file would then have failed on a correct page; the
    // rendered attribute is checked in `p1-welcome-dom.test.tsx` instead.
    const ICONS_TSX = read("../src/panels/icons.tsx");
    expect(ICONS_TSX).toMatch(/size = 14/);
    expect(ICONS_TSX).toMatch(/width=\{size\} height=\{size\}/);
    // And Welcome takes that default: 8 glyphs, none of them re-sized locally. The eighth
    // is 《03》 R-08's folder glyph — the 「最近文件夹」 section reuses the same row markup
    // (and therefore the same shared default) as 「最近文件」 rather than styling its own.
    const calls = WELCOME_TSX.match(/<Icon className="welcome__ico"[^/]*\/>/g) ?? [];
    expect(calls.length).toBe(8);
    expect(calls.filter((c) => c.includes("size="))).toEqual([]);
  });

  it("主行动只有一个", () => {
    expect(WELCOME_TSX.match(/welcome__btn--primary/g)).toHaveLength(1);
    // 《02》：主按钮 = 打开文件夹，且它是第一个
    const actions = WELCOME_TSX.slice(
      WELCOME_TSX.indexOf("welcome__actions"),
      WELCOME_TSX.indexOf("welcome__drop"),
    );
    expect(actions.indexOf("welcome-open-folder")).toBeLessThan(actions.indexOf("welcome-open-file"));
    expect(actions.indexOf("welcome-open-file")).toBeLessThan(actions.indexOf("welcome-new-file"));
  });

  it("首屏教三种模式，每种带一句用途与快捷键", () => {
    const block = WELCOME_TSX.slice(
      WELCOME_TSX.indexOf("welcome__modes"),
      WELCOME_TSX.indexOf("welcome__tip"),
    );
    for (const cmd of ["view.modeSource", "view.modeSplit", "view.modeLive"]) {
      expect(block, `${cmd} is not on the first screen`).toContain(cmd);
    }
    // 名称 + 一句用途 + 一个键位提示，三者缺一不可（否则只是把菜单抄了一遍）
    expect(block).toContain("welcome.mode.source");
    expect(block).toContain("welcome.mode.split");
    expect(block).toContain("welcome.mode.live");
    expect(block).toContain("<Chord command={cmd} />");
    expect(block).toContain("welcome__mode-keys");
  });

  it("暗色背景有径向微光 + 点阵纹理（避免纯色大块）", () => {
    expect(decl(APP_CSS, ".welcome", "background")).toContain("radial-gradient");
    const dots = decl(APP_CSS, ".welcome::before", "background-image");
    expect(dots).toContain("radial-gradient");
    expect(decl(APP_CSS, ".welcome::before", "pointer-events")).toBe("none");
  });

  it("拖放提示存在且紧贴主按钮之后", () => {
    expect(WELCOME_TSX).toContain("welcome__drop");
    expect(WELCOME_TSX.indexOf("welcome__drop")).toBeGreaterThan(WELCOME_TSX.indexOf("welcome__actions"));
  });

  it("侧栏开关的可见名字与快捷键同时存在（《02》「按 Ctrl/⌘+B 仍可随时打开侧栏」）", () => {
    expect(WELCOME_TSX).toContain("welcome__sidebar-toggle");
    expect(WELCOME_TSX).toContain('<Chord command="view.toggleSidebar" />');
    expect(SIDEBAR_TSX).toContain('<Chord command="view.toggleSidebar" />');
  });
});
