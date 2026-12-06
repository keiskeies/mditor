/**
 * F-16 空状态插画 contract (《01》 §3.2 F-16「建立 MDitor 品牌层：… 空状态插画」、§5.6
 * 「空状态与新手引导」、§6.3 品牌层、§7 验收「品牌字标与空状态视觉统一」).
 *
 * What this file holds is the part a mount cannot see, because `css: false` makes every
 * stylesheet the empty string inside a component test:
 *
 *  1. **One component, not a fifth dialect.** §5.6 is a table of nine states with three
 *     columns each; four of them had grown their own markup (`.sidebar__empty`,
 *     `.welcome__recent-empty*`, `.settings__empty*`, and a bare keymap `<div>`). A
 *     "unified" empty state that leaves three orphan style blocks behind is how the next
 *     one ends up as a sixth copy, so the old class names must have zero blocks and zero
 *     markup, not merely be unused today.
 *
 *  2. **The §5.6 columns stay the source of the strings.** The row is read out of 文档 and
 *     compared byte-for-byte with `t()`, so editing a dictionary entry away from the spec —
 *     or the spec away from the app — fails here rather than in a review.
 *
 *  3. **The picture carries no copy.** §5.8 图标与文本分离: an illustration that repeats the
 *     title gives a screen reader the sentence twice and cannot be translated.
 *
 * The scope boundary is asserted too (最后一条): the palette / quick-open / goto / find-bar
 * states are list rows, not panels, and §5.6 gives them no 主行动 — a shared component with a
 * 52px picture would break their ARIA shape for no gain, so they deliberately stay out.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { t } from "../src/i18n/index";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const APP_CSS = read("../src/app.css");
const EMPTY_TSX = read("../src/panels/EmptyState.tsx");
const SIDEBAR_TSX = read("../src/panels/sidebar.tsx");
const SEARCH_TSX = read("../src/panels/searchPanel.tsx");
const WELCOME_TSX = read("../src/panels/welcome.tsx");
const SETTINGS_TSX = read("../src/panels/settings.tsx");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const PANEL_DIR = "../src/panels/";

/** The §5.6 table row for a 场景 (first cell), verbatim. */
function row(scenario: string): string {
  const line = DOC01.split(/\r\n|\n/).find((l) => l.startsWith(`| ${scenario} |`));
  expect(line, `§5.6 has no 「${scenario}」 row any more`).toBeTruthy();
  return line!;
}

/** 场景 | 标题 | 说明 | 主行动 | 次行动 → the three copy cells. */
function cells(scenario: string): { title: string; desc: string; action: string } {
  const parts = row(scenario).split("|").slice(1, -1).map((c) => c.trim());
  expect(parts, `§5.6「${scenario}」 must keep its five cells`).toHaveLength(5);
  return { title: parts[1]!, desc: parts[2]!, action: parts[3]! };
}

function rule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[2]?.replace(/\s+/g, " ").trim() ?? "";
}

/** Every `.x { … }` block whose *last* compound is this class, so nested rules count. */
function blocksFor(css: string, cls: string): string[] {
  const body = strip(css);
  const out: string[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const last = (sel.split(/[\s>]+/).filter(Boolean).pop() ?? "").replace(/^\./, "").replace(/:[a-z-]+(\(.*)?$/, "");
      if (last === cls) out.push(sel);
    }
  }
  return out;
}

/** The JSX of every `<EmptyState … />` call site in a file, braces balanced by depth. */
function callSites(src: string): string[] {
  const body = strip(src);
  const out: string[] = [];
  const re = /<EmptyState\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    let depth = 0;
    for (let i = m.index; i < body.length; i++) {
      const ch = body[i];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === "/" && body[i + 1] === ">" && depth === 0) {
        out.push(body.slice(m.index, i + 2));
        break;
      }
    }
  }
  return out;
}

/** `attr={…}` of one call site, or null when the prop is absent. */
function prop(jsx: string, attr: string): string | null {
  const i = jsx.indexOf(`${attr}={`);
  if (i < 0) return null;
  let depth = 0;
  for (let j = i + attr.length + 1; j < jsx.length; j++) {
    const ch = jsx[j];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return jsx.slice(i + attr.length + 2, j);
    }
  }
  return null;
}

const ALL_SITES = [SIDEBAR_TSX, SEARCH_TSX, WELCOME_TSX, SETTINGS_TSX].flatMap(callSites);

describe("一份空状态组件 (《01》 §7「空状态视觉统一」)", () => {
  it("is one component, and every panel-level state goes through it", () => {
    expect(EMPTY_TSX).toContain("export function EmptyState(");
    // 侧栏无根(树) / 搜索无根 / 搜索无结果 / 最近为空 / 设置无结果 / 键位无结果
    expect(ALL_SITES.length).toBe(6);
    for (const [name, src] of [
      ["sidebar.tsx", SIDEBAR_TSX],
      ["searchPanel.tsx", SEARCH_TSX],
      ["welcome.tsx", WELCOME_TSX],
      ["settings.tsx", SETTINGS_TSX],
    ] as const) {
      expect(src, `${name} draws its own empty state`).toContain('from "./EmptyState.js"');
    }
  });

  it("replaces the four dialects it absorbs: no markup and no style block survives", () => {
    const dead = ["sidebar__empty", "welcome__recent-empty", "welcome__recent-empty-title", "welcome__recent-empty-desc", "settings__empty", "settings__empty-title", "settings__empty-hint"];
    const markup = [SIDEBAR_TSX, SEARCH_TSX, WELCOME_TSX, SETTINGS_TSX].join("\n");
    for (const cls of dead) {
      expect(blocksFor(APP_CSS, cls), `${cls} is still styled in app.css`).toEqual([]);
      expect(markup, `${cls} is still used in the panels`).not.toContain(cls);
    }
  });

  it("keeps the shared block off raw colour so both themes repaint it", () => {
    for (const cls of ["emptystate", "emptystate__art", "emptystate__pic", "emptystate__mark", "emptystate__title", "emptystate__desc", "emptystate__action"]) {
      expect(rule(APP_CSS, `.${cls}`), `.emptystate block is missing .${cls}`).not.toBe("");
    }
    // The picture strokes in currentColor exactly like `Icon`, which is what lets one file
    // sheet serve nine states: a hex here would be a second palette to keep in sync.
    const pic = rule(APP_CSS, ".emptystate__pic");
    expect(pic).toContain("stroke: currentColor");
    expect(pic).toContain("fill: none");
    const block = ["emptystate", "emptystate__art", "emptystate__pic", "emptystate__mark", "emptystate__title", "emptystate__desc", "emptystate__action"]
      .map((c) => rule(APP_CSS, `.${c}`))
      .join(" ");
    expect(block, "an empty state with a hard-coded colour stops following the theme").not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("leaves the list-row surfaces alone (they are rows, not panels)", () => {
    // p0-aria pins their `<li role="presentation">` shape, they are ~30px tall, and §5.6
    // gives 查找/命令面板 no 主行动 — so they keep one-line markup on purpose.
    for (const f of ["commandPalette.tsx", "quickOpen.tsx", "gotoPanels.tsx", "findBar.tsx"]) {
      expect(read(PANEL_DIR + f), `${f} pulled in the panel-shaped empty state`).not.toContain("EmptyState");
    }
    for (const scenario of ["查找无结果", "命令面板无结果"]) {
      expect(cells(scenario).action).toBe("—");
    }
  });
});

describe("插画不承载文案 (§5.8 图标与文本分离)", () => {
  it("is built out of paths, so a translated title can never be baked into it", () => {
    const art = /<span className="emptystate__art"[\s\S]*?<\/span>\s*<\/span>/.exec(EMPTY_TSX)?.[0] ?? "";
    expect(art, "the illustration element disappeared from the component").not.toBe("");
    expect(art).not.toMatch(/<(text|tspan)\b/);
    expect(art.match(/<path\b/g)?.length).toBeGreaterThanOrEqual(3);
    // Strip every tag: what is left is the text the picture would contribute to the
    // accessibility tree. Anything here is a caption living inside art (§5.8).
    expect(art.replace(/<[^>]*>/g, "").trim(), "the illustration carries copy").toBe("");
    // …and the wrapper is hidden anyway, so AT reads 标题 + 说明 and nothing else.
    expect(EMPTY_TSX).toMatch(/<span className="emptystate__art" aria-hidden/);
  });

  it("puts the testid on the title only, so the §5.6 columns stay readable apart", () => {
    expect(EMPTY_TSX).toMatch(/className="emptystate__title" data-testid=\{titleTestId\}/);
    expect(EMPTY_TSX).not.toMatch(/className="emptystate__(desc|action)" data-testid/);
    // Only the title carries a testid, so a state can never expose one aggregate string.
    expect(ALL_SITES.every((j) => prop(j, "titleTestId") === null || prop(j, "title")?.includes("t("))).toBe(true);
  });
});

describe("§5.6 的列仍是文案来源", () => {
  it("全局搜索无结果：三格一字不差", () => {
    const c = cells("全局搜索无结果");
    expect(t("search.noResults")).toBe(c.title);
    expect(t("search.noResults.desc")).toBe(c.desc);
    expect(t("search.clearFilters")).toBe(c.action);
  });

  it("侧栏无根：卡片与树用的是同一句话", () => {
    const c = cells("侧栏无根");
    expect(t("start.title")).toBe(c.title);
    // 说明 carries a live chord, so the doc's `Ctrl+Shift+O` sits between the two halves.
    expect(row("侧栏无根")).toContain(t("start.desc.a"));
    expect(row("侧栏无根")).toContain("Ctrl+Shift+O");
    expect(SIDEBAR_TSX).toContain('title={t("start.title")}');
  });

  it("最近为空：两格一字不差", () => {
    const c = cells("最近为空");
    expect(t("welcome.recentEmpty.title")).toBe(c.title);
    expect(t("welcome.recentEmpty.desc")).toBe(c.desc);
  });

  it("写作要求：标题 ≤12 字、说明 ≤40 字、主行动动词开头", () => {
    // The zh half only: §5.6 counts 字, which is what the Chinese column is written in.
    const zhDict = read("../src/i18n/index.ts").split("const en")[0] ?? "";
    const zhLen = (key: string) => {
      const value = new RegExp(`"${key}": "([^"]*)"`).exec(zhDict)?.[1];
      expect(value, `${key} is missing from the zh dictionary`).toBeTruthy();
      return [...value!].length;
    };
    // §5.6's own 「最近为空」 标题 is 13 字, so that row is longer than the rule printed
    // under its own table. The copy stays byte-identical to the spec (asserted above);
    // shortening it here would move the app away from the row a reviewer reads.
    const limits: Record<string, number> = {
      "search.noResults": 12,
      "search.noResults.desc": 40,
      "search.clearFilters": 12,
      "start.title": 12,
      "welcome.recentEmpty.title": 13,
    };
    for (const [key, limit] of Object.entries(limits)) {
      expect(zhLen(key), `${key} exceeds its §5.6 length limit`).toBeLessThanOrEqual(limit);
    }
    expect(t("search.clearFilters")).toMatch(/^(清除|清空|Clear)/);
  });

  it("每个调用点的标题都经过 t()，且最多一个主行动", () => {
    for (const jsx of ALL_SITES) {
      const title = prop(jsx, "title");
      expect(title, "an empty state renders a title without t()").toBeTruthy();
      expect(title).toContain("t(");
      expect(jsx.match(/\baction=\{/g)?.length ?? 0, "§5.6 主行动最多 1 个").toBeLessThanOrEqual(1);
    }
  });

  it("keeps 最近为空 to one 打开文件 button per empty session", () => {
    // §5.6 gives this row 主行动「打开文件」, and Welcome's own action row sits directly above
    // it with exactly that button. A second one inside the card is the duplicate F-09 was
    // raised about, so the row is satisfied by the page-level button — this fails if either
    // side grows a copy.
    expect(WELCOME_TSX.match(/data-testid="welcome-open-file"/g)?.length).toBe(1);
    expect(callSites(WELCOME_TSX).every((j) => prop(j, "action") === null)).toBe(true);
  });
});

describe("空状态不再重复同一句话", () => {
  it("drops the dictionary key the tree no longer prints", () => {
    // The tree fallback used `sidebar.noRoot`; it now says what the 「开始」 card says (§5.6
    // 侧栏无根), so the old string has no consumer and must not linger as a fifth dialect.
    expect(read("../src/i18n/index.ts")).not.toMatch(/"sidebar\.noRoot"/);
    expect([SIDEBAR_TSX, SEARCH_TSX, WELCOME_TSX, SETTINGS_TSX].join("\n")).not.toContain("sidebar.noRoot");
  });

  it("leaves the no-result copy to the panel body, not the search status line", () => {
    // The status line used to print 「没有匹配结果」 beside an empty result list.
    const summary = /<span data-testid="search-summary">([\s\S]*?)<\/span>/.exec(SEARCH_TSX)?.[1] ?? "";
    expect(summary, "the status line states the empty result again").not.toContain("search.noResults");
    expect(summary).toContain("search.resultsIn");
  });
});
