/**
 * F-16 关于页 contract (《01》 §6.3 「品牌层：字标、强调色、空状态插画、关于页」、
 * 《02》 画板 4 「… 键位 / 关于」、《00》 §5.3 lists AboutDialog among the page-owned parts).
 *
 * The behaviour suite (tests/p2-about-dom) proves the page renders. This file guards the two
 * ways it could rot without anything failing:
 *
 *  1. **The third tab stops being a tab.** With two tabs the arrow ring was a pair of
 *     ternaries; that shape cannot express a third member and fails silently — the user
 *     presses ArrowRight from 键位 and nothing happens. So the ring is asserted to be index
 *     arithmetic over `TAB_ORDER`, and every tab to publish its own roving `tabIndex`.
 *  2. **The page starts inventing facts.** 关于 is the surface where a plausible-looking row
 *     (「许可证 MIT」「© 2026 …」) is easy to add and impossible to verify. Only
 *     `bridge().appInfo()` may be printed here, so the platform *spelling* table lives in a
 *     model module where a test can ask whether it covers every id the bridge can return —
 *     and whether an id it has never seen still shows up instead of vanishing.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { platformName, uiModeName } from "../src/app/aboutModel";
import { BRAND_NAME } from "../src/app/brand";
import { dictKeys, t } from "../src/i18n";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_TSX = read("../src/App.tsx");
const PANEL_TSX = read("../src/panels/settings.tsx");
const APP_CSS = read("../src/app.css");
const I18N_TS = read("../src/i18n/index.ts");
const BRIDGE_TS = read("../src/bridge/index.ts");

/** `.x { … }` blocks whose last compound is this class (nested selectors count). */
function blocksFor(css: string, cls: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const last = sel.split(/[\s>]+/).filter(Boolean).pop() ?? "";
      if (last.replace(/^\./, "").replace(/:[a-z-]+(\(.*)?$/, "") === cls) {
        out.push(`${sel} { ${(m[2] ?? "").replace(/\s+/g, " ").trim()} }`);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 1. 第三个页签是真的页签，不是补丁                                  */
/* ------------------------------------------------------------------ */

describe("关于 is the dialog's third tab, not a second surface", () => {
  it("TAB_ORDER names all three and TAB_LABEL covers each one", () => {
    const order = /const TAB_ORDER = \[([^\]]+)\] as const/.exec(PANEL_TSX);
    expect(order, "TAB_ORDER is gone from settings.tsx").toBeTruthy();
    expect(order![1]!.match(/"([^"]+)"/g)).toEqual(['"settings"', '"keymap"', '"about"']);
    // The dialog and the tabpanel take their accessible name from the selected tab, so a
    // new tab without a label row would render `t(undefined)`.
    for (const kind of ["settings", "keymap", "about"]) {
      expect(PANEL_TSX, `TAB_LABEL has no ${kind} entry`).toMatch(new RegExp(`${kind}: "[a-z.]+"`));
    }
    expect(PANEL_TSX).toContain("aria-label={t(TAB_LABEL[tab])}");
  });

  it("the arrow ring walks TAB_ORDER by index, including the wrap", () => {
    // Two tabs allowed `tab === "settings" ? "keymap" : "settings"`; that shape *drops* a
    // third member (ArrowRight from 键位 lands back on 键位) without throwing.
    expect(PANEL_TSX).toContain("TAB_ORDER.indexOf(tab)");
    expect(PANEL_TSX).toMatch(/TAB_ORDER\[\(at \+ step \+ TAB_ORDER\.length\) % TAB_ORDER\.length\]/);
    expect(PANEL_TSX).not.toMatch(/const next = tab === "settings" \? "keymap" : "settings"/);
  });

  it("every tab publishes its own roving tabIndex and one panel id", () => {
    for (const kind of ["settings", "keymap", "about"]) {
      expect(PANEL_TSX, `${kind} tab stop is not roving`).toMatch(
        new RegExp(`tabIndex=\\{tab === "${kind}" \\? 0 : -1\\}`),
      );
      expect(PANEL_TSX).toContain(`id="settings-tab-btn-${kind}"`);
      expect(PANEL_TSX).toContain(`data-testid="settings-tab-${kind}"`);
    }
    // One tabpanel for three tabs (F-11): `aria-controls` on each names the same node.
    expect((PANEL_TSX.match(/aria-controls="settings-panel"/g) ?? []).length).toBe(3);
  });

  it("关于 has nothing to filter, so the search box is not mounted on it", () => {
    // 《01》 §5.4 scopes 搜索过滤 to the settings form. An always-mounted input on a page
    // with zero filterable rows is a dead affordance — the same rule the menus follow.
    expect(PANEL_TSX).toContain('const searchHidden = tab === "about"');
    expect(PANEL_TSX).toMatch(/\{!searchHidden && \(\s*<input/);
    // and the section nav, which only ever lists form groups
    expect(PANEL_TSX).toContain('const navGroups = tab === "settings" ? groups : []');
  });
});

/* ------------------------------------------------------------------ */
/* 2. 页面只报桥报的事实                                               */
/* ------------------------------------------------------------------ */

describe("关于页不发明事实", () => {
  it("help.about opens the page instead of handing text to the host", () => {
    expect(APP_TSX).toContain('commands.register({ id: "help.about", titleKey: "cmd.about", run: () => useUi.getState().setQuickPanel("about") })');
    // The old shape was `bridge().alert("MDitor", …)`: a fourth hand-spelled copy of the
    // name (see src/app/brand.ts) plus a label the page invented.
    expect(APP_TSX).not.toContain("aboutDialog");
    expect(APP_TSX).not.toMatch(/alert\("MDitor"/);
  });

  it("the entry point is a QuickPanelKind, so the store stays the only opener", () => {
    // `view.settings` still writes "settings" — the dialog reads the kind once on open, so
    // the menu item cannot disturb the 打开即搜 contract the F-10 tests pin.
    expect(PANEL_TSX).toContain('const open = panelKind === "settings" || panelKind === "about"');
    expect(PANEL_TSX).toContain('const kind: SettingsTab = panelKind === "about" ? "about" : "settings"');
  });

  it("prints only appInfo fields, and the version is not formatted by hand", () => {
    const tab = /function AboutTab\(\)[\s\S]*?\n\}/.exec(PANEL_TSX);
    expect(tab, "AboutTab is gone").toBeTruthy();
    const body = tab![0];
    expect(body).toContain("bridge()");
    expect(body).toContain("appInfo()");
    for (const field of ["info.version", "platformName(info.platform)", "uiModeName(info.uiMode)"]) {
      expect(body, `AboutTab no longer prints ${field}`).toContain(field);
    }
    // A license/author row would be the invented kind of fact: this project ships no LICENSE
    // file and package.json carries no license field, so the page must stay silent instead.
    expect(body).not.toMatch(/license|©|copyright/i);
    expect(I18N_TS).not.toMatch(/"about\.(license|author|copyright)"/);
    // the wordmark comes from the brand component, not a fifth literal
    expect(body).toContain("<BrandMark />");
    expect(PANEL_TSX.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain(BRAND_NAME);
  });

  it("spellings cover every platform id the bridge documents, and unknown ids survive", () => {
    // `AppInfo.platform`'s comment is the union; `web` is what the web bridge reports.
    const comment = /platform: string; \/\/ ([^\n]+)/.exec(BRIDGE_TS);
    expect(comment, "AppInfo.platform lost its id list").toBeTruthy();
    const ids = [...comment![1]!.trim().split(/\s*\|\s*/), "web"];
    expect(ids.length).toBeGreaterThan(4);
    const expected: Record<string, string> = {
      windows: "Windows",
      macos: "macOS",
      linux: "Linux",
      android: "Android",
      ios: "iOS",
      harmony: "HarmonyOS Next",
      web: "Web",
    };
    // Spelled out rather than pattern-matched: `macOS` and `iOS` are exactly the cases where
    // a mechanical capitalisation of the id would look plausible and be wrong.
    expect(Object.keys(expected).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect(platformName(id), `${id} has no display spelling`).toBe(expected[id]);
    }
    // A sixth platform must print its own id rather than erase its row: dropping the value
    // would make the row look like a loading failure.
    expect(platformName("haiku")).toBe("haiku");
  });

  it("界面形态 names a dictionary key in each language, not a hard-coded word", () => {
    // uiMode is the shell the host asked for (F-02/F-03 keep it apart from window width).
    expect(uiModeName("desktop")).toBe("about.uiMode.desktop");
    expect(uiModeName("mobile")).toBe("about.uiMode.mobile");
    // `t()` falls back to the key, so a missing entry would print the key itself.
    expect(t(uiModeName("desktop"))).not.toBe(uiModeName("desktop"));
    expect(t(uiModeName("mobile"))).not.toBe(uiModeName("mobile"));
  });

  it("every about string exists in both dictionaries", () => {
    const keys = dictKeys();
    const about = keys.zh.filter((k) => k.startsWith("about."));
    expect(about.sort()).toEqual([
      "about.desc",
      "about.legend",
      "about.platform",
      "about.uiMode",
      "about.uiMode.desktop",
      "about.uiMode.mobile",
      "about.version",
    ]);
    expect(keys.en.filter((k) => k.startsWith("about."))).toHaveLength(about.length);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 样式：关于不新增数字                                             */
/* ------------------------------------------------------------------ */

describe("关于页的样式不新增常量", () => {
  it("排版跟随字号，不引入没有文档出处的 --set-* 或裸高度", () => {
    // 《02》 画板 4 gives 关于 no metrics of its own, so a new constant here would be a
    // number the design documents never stated (ruling 19 keeps those out).
    for (const cls of ["about", "about__brand", "about__desc", "about__rows", "about__row", "about__k", "about__v"]) {
      expect(blocksFor(APP_CSS, cls), `.${cls} is unstyled`).not.toEqual([]);
    }
    const aboutCss = blocksFor(APP_CSS, "about")
      .concat(blocksFor(APP_CSS, "about__brand"))
      .concat(blocksFor(APP_CSS, "about__desc"))
      .concat(blocksFor(APP_CSS, "about__row"))
      .concat(blocksFor(APP_CSS, "about__k"))
      .concat(blocksFor(APP_CSS, "about__v"))
      .join("\n");
    expect(aboutCss).not.toMatch(/--set-[a-z-]+/);
    expect(aboutCss).not.toMatch(/height:\s*\d+px/);
    // the wordmark keeps the tile: 关于 is the one desktop surface besides Welcome where the
    // mark belongs, so the CSS must not size the glyph away
    expect(blocksFor(APP_CSS, "about__brand").join("\n")).toMatch(/font-size:/);
  });

  it("关于沿用默认 760 宽：只有键位表需要更宽", () => {
    // `data-tab` width overrides are the mechanism (p1-settings-contract pins the keymap
    // one); an about override would be the same invented number with a selector on it.
    expect(APP_CSS).not.toMatch(/\.settings\[data-tab="about"\]/);
  });

  it("底部说明复用 foot-note，不新造一条底部条", () => {
    // 《02》 画板 4 has one 56px foot with 完成 at the right; the 关于 text is the note that
    // the 键位 tab also uses.
    expect(PANEL_TSX).toContain('className="settings__foot-note"');
    expect(PANEL_TSX).toContain('? "about-legend" : "keymap-legend"');
  });
});
