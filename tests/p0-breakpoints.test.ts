/**
 * Breakpoint / responsive-shell contract (优化设计文档 §5.5.1, F-02 / F-03).
 *
 * F-02 and F-03 were both "a legal window width leaves the app without an entry
 * point", and both came from the same shortcut: hiding chrome with a media query
 * because laying it out compactly was more work. The two findings are asserted here
 * from two directions:
 *
 *   - the model (`src/app/breakpoints.ts`) — the thresholds and the priority order
 *     the statusbar and the minimap actually consume;
 *   - the stylesheet source — that no rule hides the menubar, tabbar or statusbar
 *     unless the *bridge* said this is the mobile shell.
 *
 * The stylesheet is read as text on purpose: vitest runs with `css: false`, so an
 * imported stylesheet is the empty string here and a component test cannot see a
 * media query at all. The failure being guarded against (chrome vanishing at 580px,
 * a window size `minWidth: 560` explicitly allows) is invisible to TypeScript, to
 * the build, and to jsdom — it only ever showed up in a screenshot.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  FULL_STATUS_MIN_PX,
  STATUS_DETAIL_MAX_PX,
  STATUS_ZOOM_MAX_PX,
  SIDEBAR_DRAWER_MAX_PX,
  NARROW_SIDEBAR_MAX_PX,
  NARROW_SIDEBAR_PX,
  MINIMAP_VIEWPORT_MAX_PX,
  MINIMAP_EDITOR_MIN_PX,
  statusCells,
  statusTier,
  minimapVisible,
  sidebarDrawer,
  sidebarWidth,
  subscribeWidth,
} from "../src/app/breakpoints";
import { MINIMAP_CHROME_PX, MINIMAP_WIDTH_PX } from "../src/editor/minimapGeometry";

// The path goes through a variable, not a literal: Vite rewrites
// `new URL("<literal>", import.meta.url)` into an http asset URL, which
// `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");

/** Every selector that declares `display: none` for `target` (comments stripped). */
function hidersOf(css: string, target: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const nameOf = (sel: string): string => (sel.match(/^\.([\w-]+)/)?.[1] ?? "");
  const want = nameOf(target);
  const out: string[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = m[2] ?? "";
    if (!/display\s*:\s*none/.test(decls)) continue;
    for (const sel of (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      // Only the compound that names the target matters: `.a .b { display:none }`
      // hides `.b`, and `.a { … }` under a `.b { display:none }` block does not.
      // The class name is compared exactly, because `.statusbar__logo` *starts
      // with* `.statusbar` but is a cell inside it, not the bar itself.
      const last = sel.split(/\s+|\s*>\s*/).filter(Boolean).pop() ?? "";
      if (nameOf(last) === want) out.push(sel.replace(/\s+/g, " "));
    }
  }
  return out;
}

describe("§5.5.1 thresholds are the numbers from the table", () => {
  it("freezes the band edges", () => {
    expect(FULL_STATUS_MIN_PX).toBe(1024);
    expect(STATUS_DETAIL_MAX_PX).toBe(899);
    expect(STATUS_ZOOM_MAX_PX).toBe(759);
    expect(MINIMAP_VIEWPORT_MAX_PX).toBe(759);
    expect(MINIMAP_EDITOR_MIN_PX).toBe(480);
    expect(NARROW_SIDEBAR_MAX_PX).toBe(1023);
    expect(NARROW_SIDEBAR_PX).toBe(220);
  });

  it("keeps the drawer on the phone boundary, not on the 760 compact boundary", () => {
    // §5.5.1 puts the drawer at 「<600（移动壳）」 and 560–599（桌面）; 600–899 keeps
    // the sidebar inline, so 759 (where 缩放 goes away) must not also flip the layout.
    expect(SIDEBAR_DRAWER_MAX_PX).toBe(599);
  });
});

describe("F-03: the statusbar shrinks by priority instead of disappearing", () => {
  it.each([1440, 1280, 1024])("%s px keeps every cell", (w) => {
    const c = statusCells(w);
    expect(c).toEqual({
      save: true,
      cursor: true,
      mode: true,
      words: true,
      encoding: true,
      lang: true,
      zoom: true,
    });
    expect(statusTier(w)).toBe("full");
  });

  it.each([1023, 900])("%s px keeps 字数/编码/语言/缩放 (only the >1024 extras are tiered)", (w) => {
    const c = statusCells(w);
    expect([c.words, c.encoding, c.lang, c.zoom]).toEqual([true, true, true, true]);
    expect(statusTier(w)).toBe("compact");
  });

  it.each([899, 800, 760])("%s px drops 二级 (字数/编码/语言), keeps 缩放", (w) => {
    const c = statusCells(w);
    expect([c.words, c.encoding, c.lang]).toEqual([false, false, false]);
    expect(c.zoom).toBe(true);
  });

  it.each([759, 600, 560, 390])("%s px drops 三级 (缩放) too", (w) => {
    const c = statusCells(w);
    expect(c.zoom).toBe(false);
    expect([c.words, c.encoding, c.lang]).toEqual([false, false, false]);
  });

  it("never drops 一级: 行列 and 模式切换 survive every width", () => {
    for (const w of [320, 480, 560, 599, 600, 759, 760, 900, 1023, 1024, 2560]) {
      const c = statusCells(w);
      expect(c.cursor, "行列 must survive " + w).toBe(true);
      expect(c.mode, "模式切换 must survive " + w).toBe(true);
    }
  });

  it("only ever removes cells, so a tier can never add a cell back", () => {
    const widths = [320, 600, 760, 900, 1024, 1440];
    const full = statusCells(Math.max(...widths));
    for (const w of widths) {
      for (const [k, v] of Object.entries(statusCells(w))) {
        if (!full[k as keyof typeof full]) expect(v, k + " at " + w).toBe(false);
      }
    }
  });
});

describe("F-02: the mobile shell is a bridge fact, not a width", () => {
  it.each([560, 580, 599])("a %s px desktop window still gets the drawer, never the mobile toolbar", (w) => {
    // `sidebarDrawer(width, false)` is the desktop axis; the shell argument is what
    // makes 580px-a-phone impossible, and app.css hangs every hiding rule on it.
    expect(sidebarDrawer(w, false)).toBe(true);
  });

  it("reports the drawer for the mobile shell at any width", () => {
    expect(sidebarDrawer(1440, true)).toBe(true);
    expect(sidebarDrawer(390, true)).toBe(true);
  });

  it.each([600, 760, 1024, 1440])("keeps the sidebar inline at %s px on desktop", (w) => {
    expect(sidebarDrawer(w, false)).toBe(false);
  });

  it("clamps the inline sidebar to 220 at or below 1023 and keeps the user width above", () => {
    expect(sidebarWidth(1440, 300)).toBe(300);
    expect(sidebarWidth(1024, 300)).toBe(300);
    expect(sidebarWidth(1023, 300)).toBe(NARROW_SIDEBAR_PX);
    expect(sidebarWidth(900, 180)).toBe(180);
    expect(sidebarWidth(600, 480)).toBe(NARROW_SIDEBAR_PX);
  });
});

describe("§5.5.1: the minimap is decided in JS, from both widths", () => {
  it("follows the setting exactly when there is room", () => {
    expect(minimapVisible(true, 1440, 900)).toBe(true);
    expect(minimapVisible(false, 1440, 900)).toBe(false);
  });

  it("auto-off at or below 759 viewport px", () => {
    expect(minimapVisible(true, 760, 900)).toBe(true);
    expect(minimapVisible(true, 759, 900)).toBe(false);
    expect(minimapVisible(true, 390, 900)).toBe(false);
  });

  it("auto-off while the editor is narrower than 480", () => {
    expect(minimapVisible(true, 1440, 480)).toBe(true);
    expect(minimapVisible(true, 1440, 479)).toBe(false);
  });

  it("never rewrites the setting: it only decides whether to draw", () => {
    // The gate must be a pure render decision — a setting the app silently flips
    // would fight the 设置 toggle and the palette command for one value.
    expect(minimapVisible(true, 320, 100)).toBe(false);
    expect(minimapVisible(true, 1440, 900)).toBe(true);
  });

  it("treats an unmeasured pane as room enough", () => {
    // jsdom has no layout and the first ResizeObserver pass has not run; hiding a
    // column the user switched on because a number is still 0 is the bug class.
    expect(minimapVisible(true, 1440, 0)).toBe(true);
    expect(minimapVisible(false, 1440, 0)).toBe(false);
  });

  it("knows what the column costs the layout", () => {
    expect(MINIMAP_CHROME_PX).toBe(MINIMAP_WIDTH_PX + 1);
  });
});

describe("width listeners re-render on bands, not on pixels", () => {
  it("fires only when a threshold is crossed", () => {
    const seen: number[] = [];
    const off = subscribeWidth((w) => seen.push(w));
    const set = (w: number) => {
      window.innerWidth = w;
      window.dispatchEvent(new Event("resize"));
    };
    set(1440);
    set(1439);
    set(1438);
    expect(seen).toEqual([]);
    set(1023); // crosses 1024: full → compact
    expect(seen).toEqual([1023]);
    set(1022);
    expect(seen).toHaveLength(1);
    set(898); // crosses 899: 二级 goes away
    expect(seen).toEqual([1023, 898]);
    set(758); // crosses 759: 三级 goes away
    expect(seen).toHaveLength(3);
    set(600); // 600 is still inline: same bucket as 758
    expect(seen).toHaveLength(3);
    set(599); // crosses 599: the layout becomes a drawer
    expect(seen).toHaveLength(4);
    off();
    set(400);
    expect(seen).toHaveLength(4);
  });
});

describe("app.css: hiding chrome requires the mobile shell, never a width alone", () => {
  const CHROME = [".menubar", ".tabbar", ".statusbar", ".app__main"];
  const SHELL = '[data-ui-mode="mobile"]';

  it.each(CHROME)("every `display:none` of %s is scoped to the mobile shell", (target) => {
    const offenders = hidersOf(APP_CSS, target).filter((s) => !s.includes(SHELL));
    expect(offenders, target + " is hidden without the shell: " + offenders.join(" | ")).toEqual([]);
  });

  it("still hides them in the mobile shell (the shell replacement is intact)", () => {
    expect(hidersOf(APP_CSS, ".menubar").length).toBeGreaterThan(0);
    expect(hidersOf(APP_CSS, ".tabbar").length).toBeGreaterThan(0);
    expect(hidersOf(APP_CSS, ".statusbar").length).toBeGreaterThan(0);
  });

  it("hides the mobile toolbar by default so desktop has no 56px gap", () => {
    expect(hidersOf(APP_CSS, ".mob-toolbar")).toEqual([".mob-toolbar"]);
  });

  it("has no 600–1023 statusbar rule left over from F-03", () => {
    const body = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(body).not.toMatch(/min-width:\s*600px/);
    expect(body).not.toMatch(/max-width:\s*1023px/);
  });

  it("scopes the drawer overlay to the drawer attribute, not to a phone width", () => {
    const fixed = hidersOf(APP_CSS, ".sidebar__resizer");
    expect(fixed.every((s) => s.includes('[data-drawer="true"]'))).toBe(true);
    expect(APP_CSS).toMatch(/\.app\[data-drawer="true"\] \.app__body \.sidebar\s*\{[^}]*position:\s*fixed/);
  });

  it("lets the drawer top follow whoever owns the top of the window", () => {
    expect(APP_CSS).toMatch(/\.app\s*\{[^}]*--drawer-top:/);
    expect(APP_CSS).toMatch(/\[data-ui-mode="mobile"\]\s*\{[^}]*--drawer-top:\s*56px/);
    expect(APP_CSS).toMatch(/top:\s*var\(--drawer-top\)/);
  });

  it("trims statusbar decoration through the tier attribute the DOM already carries", () => {
    expect(APP_CSS).toMatch(/\.statusbar\[data-status="minimal"\] \.statusbar__logo\s*\{\s*display:\s*none/);
    // The tier must come from markup: a bare `.statusbar__logo { display:none }`
    // would be the same wholesale-hiding mistake as F-03, one element down.
    expect(hidersOf(APP_CSS, ".statusbar__logo").every((s) => s.includes("[data-status="))).toBe(true);
  });

  it("never hides the 保存状态 cell in any stylesheet rule", () => {
    // F-03's whole point is that 一级 cells keep a home. `statusCells()` cannot say
    // `save: true` at every width and still have a media query erase the element,
    // so the guarantee has to hold on the CSS side too: no rule may hide it at all.
    expect(hidersOf(APP_CSS, ".statusbar__save")).toEqual([]);
  });
});
