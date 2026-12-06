/**
 * F-08 契约 — 「当前文件」在文件树里必须看得见（《01》§3.2 F-08 / §5.3.6 / §5.4 / §6.4 技术债 3）。
 *
 * F-08 不是一个样式偏好，而是一个**只有类名没有规则**的死代码：`sidebar.tsx` 一直在给当前
 * 文件挂 `tree__row--active`，`app.css` 里却没有任何对应声明；同时 `--selected` 与 `:hover`
 * 共用同一个 `--bg-hover`。结果三种状态塌成一种颜色，用户只能靠标签栏认「我在改哪个文件」。
 *
 * 《01》§5.3.6 的处方是「状态不能只靠颜色」，所以本文件断言的是**通道数量**：当前文件同时拿到
 * 左缘条（形状）+ 轻背景（色）+ 名称加粗（字重）+ accent 图标，DOM 侧还有 `aria-current`；
 * 选中用描边而不是又一次背景变化，才能和 hover 区分。
 *
 * §5.4 的 TreeRow 行还列了 `drop` 态。拖拽移动文件在本项目里尚未实现（`sidebar.tsx` 没有
 * drag 处理器），那是 F-08 之外的功能，因此这里不断言 drop —— 断言一个不存在的交互和断言
 * 一个不存在的样式一样，是假绿灯。
 *
 * 样式用文本读取（`css:false`），数字从《01》解析（ruling 19：文档是唯一来源）。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const SIDEBAR_TSX = read("../src/panels/sidebar.tsx");
const DOC = read("../docs/design/01-体验优化设计文档.md");
const DOC02 = read("../docs/design/02-页面设计稿.md");

/* ------------------------------------------------------------------ */
/* the document's own numbers                                          */
/* ------------------------------------------------------------------ */

function specRow(label: string): string {
  const row = DOC.split(/\r\n|\n/).find((l) => l.startsWith(`| ${label} |`));
  if (!row) throw new Error(`§5.4 has no 「${label}」 row any more`);
  return row;
}

const TREE_ROW = specRow("TreeRow");

/** §5.4 「TreeRow | 24px；图标 14；缩进 12」. */
const docRowPx = Number(TREE_ROW.match(/\|\s*(\d+)px/)![1]!);
const docIconPx = Number(TREE_ROW.match(/图标\s*(\d+)/)![1]!);
const docIndentPx = Number(TREE_ROW.match(/缩进\s*(\d+)/)![1]!);

/** The §5.3.6 bullet for the current file, verbatim. */
const f08 = (): string => {
  const line = DOC.split(/\r\n|\n/).find((l) => l.startsWith("- 当前文件："));
  if (!line) throw new Error("§5.3.6 no longer has a 「当前文件」 bullet");
  return line;
};

/* ------------------------------------------------------------------ */
/* a small CSS reader                                                  */
/* ------------------------------------------------------------------ */

interface Rule {
  selector: string;
  props: Map<string, string>;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

function rules(css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  let i = 0;
  let preludeStart = 0;
  while (i < src.length) {
    if (src[i] !== "{") {
      i++;
      continue;
    }
    const prelude = norm(src.slice(preludeStart, i));
    let j = i + 1;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      j++;
    }
    const body = src.slice(i + 1, Math.max(i + 1, j - 1));
    if (!prelude.startsWith("@") && prelude) {
      const props = new Map<string, string>();
      for (const raw of body.split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const p = norm(raw.slice(0, k));
        const v = norm(raw.slice(k + 1));
        if (p && v) props.set(p, v);
      }
      for (const selector of prelude.split(",").map(norm).filter(Boolean)) out.push({ selector, props });
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

const ALL = rules(APP_CSS);

/** The last winning declaration for `selector`/`prop`, or undefined. */
function decl(selector: string, prop: string): string | undefined {
  let found: string | undefined;
  for (const r of ALL) {
    if (r.selector !== norm(selector)) continue;
    const v = r.props.get(prop);
    if (v !== undefined) found = v;
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* 1. the F-08 bug itself: the class must have rules                   */
/* ------------------------------------------------------------------ */

describe("F-08 tree__row--active is no longer a dead class name", () => {
  it("app.css declares the modifier the component emits", () => {
    expect(SIDEBAR_TSX).toContain('" tree__row--active"');
    const declared = ALL.filter((r) => r.selector.includes(".tree__row--active"));
    expect(declared.length, ".tree__row--active has no rule in app.css (技术债 3)").toBeGreaterThan(0);
  });

  it("carries the left bar, not a border", () => {
    const shadow = decl(".tree__row--active", "box-shadow") ?? "";
    // `inset 2px 0 0` — 《01》§3.2 F-08 「accent 左缘 2px」. Inset rather than `border`
    // because a border on a stacked 24px row shifts every row's text by a pixel.
    expect(shadow).toContain("inset 2px 0 0 var(--accent)");
    expect(decl(".tree__row--active", "border-left")).toBeUndefined();
    expect(decl(".tree__row--active", "outline")).toBeUndefined();
  });

  it("tints with the accent, at the document's own weight", () => {
    // F-08 建议 names 10%; 《02》's artboard uses the same order of magnitude.
    expect(decl(".tree__row--active", "background")).toBe("color-mix(in srgb, var(--accent) 10%, transparent)");
    expect(f08()).toContain("轻背景");
  });

  it("bolds the name", () => {
    expect(decl(".tree__row--active .tree__name", "font-weight")).toBe("600");
    expect(decl(".tree__row--active .tree__name", "color")).toBe("var(--fg)");
  });
});

/* ------------------------------------------------------------------ */
/* 2. §5.3.6 — the state must not be colour alone                      */
/* ------------------------------------------------------------------ */

describe("F-08 the current file is told by shape, colour and weight", () => {
  it("gives the active row at least three channels", () => {
    // One declaration would still be readable in a screenshot; the reason §5.3.6 exists
    // is that *one channel* (a slightly different grey) was the whole previous design.
    const channels = [
      decl(".tree__row--active", "box-shadow") !== undefined, // shape (left bar)
      decl(".tree__row--active", "background") !== undefined, // colour
      decl(".tree__row--active .tree__name", "font-weight") !== undefined, // weight
      decl(".tree__row--active .tree__icon", "color") !== undefined, // icon hue
    ].filter(Boolean).length;
    expect(channels).toBeGreaterThanOrEqual(3);
    expect(f08()).toMatch(/左缘条 \+ 轻背景 \+ `aria-current`/);
  });

  it("separates selected from hover by shape, not by a second grey", () => {
    // F-08 现象:「`--selected` 又与 `:hover` 使用同一背景」. The document's cure is not a
    // new background (there is no 4th surface token to use) but a ring: 「选中：1px accent
    // 轮廓；hover 仅轻微背景」. So the contract is that hover stays background-only and
    // selected gains an edge — otherwise the two collapse back into one look.
    expect(decl(".tree__row:hover", "box-shadow"), "hover gained an edge; it must stay the quiet state").toBeUndefined();
    expect(decl(".tree__row--selected", "box-shadow")).toContain("var(--accent)");
  });

  it("keeps the two states composable", () => {
    // The common case is both at once (clicking the active file selects it), so the
    // combined rule has to paint the bar *and* the ring, not drop one.
    const both = decl(".tree__row--active.tree__row--selected", "box-shadow") ?? "";
    const layers = both.split(",").map((s) => s.trim());
    expect(layers.length, `both states should stack: ${both}`).toBeGreaterThanOrEqual(2);
    expect(layers.filter((l) => l.includes("var(--accent)")).length).toBe(layers.length);
    expect(both).toContain("inset 2px 0 0 var(--accent)");
  });

  it("uses the accent for the dot, same as the tab strip", () => {
    // 《02》 artboard 1: 「README.md 的脏点只表示未保存，不与当前文件混淆」 — one
    // vocabulary for "unsaved" (the tab dot and the row dot), and the active row says
    // something else entirely (bar + tint + weight).
    expect(decl(".tree__dirty", "background")).toBe("var(--accent)");
    expect(decl(".tab__dot--dirty", "background")).toBe("var(--accent)");
    expect(decl(".tree__dirty", "margin-left")).toBe("auto");
    expect(decl(".tree__dirty", "border-radius")).toBe("50%");
  });
});

/* ------------------------------------------------------------------ */
/* 3. §5.4 sizes                                                        */
/* ------------------------------------------------------------------ */

describe("F-08 TreeRow keeps its §5.4 measurements", () => {
  it("row height comes from the document", () => {
    expect(docRowPx).toBe(24);
    expect(decl(".tree__row", "height")).toBe(`${docRowPx}px`);
  });

  it("icon is 14 and drawn as a stroke so it inherits the row ink", () => {
    expect(docIconPx).toBe(14);
    expect(decl(".tree__icon", "width")).toBe(`${docIconPx}px`);
    expect(decl(".tree__icon", "height")).toBe(`${docIconPx}px`);
    expect(decl(".tree__icon", "fill")).toBe("none");
    expect(decl(".tree__icon", "stroke")).toBe("currentColor");
    // …which is what lets `.tree__row--active .tree__icon` recolour it with one rule.
    expect(decl(".tree__row--active .tree__icon", "color")).toBe("var(--accent)");
  });

  it("indent per level is the document's 12px", () => {
    expect(docIndentPx).toBe(12);
    // The indent is inline on the row (`style={{ paddingLeft: 6 + depth * 12 }}`), so
    // the shipped value is read from the component source rather than the stylesheet.
    expect(SIDEBAR_TSX).toMatch(new RegExp(`paddingLeft: 6 \\+ depth \\* ${docIndentPx}`));
  });

  it("icon size matches the gutter it sits in", () => {
    // The twist column is 14px too; a 16px icon would push the name out of alignment
    // with the outline panel, which uses the same 14px gutter.
    expect(decl(".tree__twist", "width")).toBe(`${docIconPx}px`);
  });
});

/* ------------------------------------------------------------------ */
/* 4. ARIA semantics required by §5.4                                  */
/* ------------------------------------------------------------------ */

describe("F-08 the tree publishes the roles §5.4 asks for", () => {
  const emits = (re: RegExp, what: string): void => {
    expect(re.test(SIDEBAR_TSX), `sidebar.tsx does not emit ${what}`).toBe(true);
  };

  it("emits tree / treeitem and the three row properties", () => {
    for (const token of ['role="tree"', 'role="treeitem"', "aria-level=", "aria-expanded=", "aria-selected=", "aria-current="]) {
      emits(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), token);
    }
    expect(TREE_ROW).toContain("aria-level/expanded/current");
  });

  it("marks the current file the way §5.3.6 names it", () => {
    expect(SIDEBAR_TSX).toContain('aria-current={active ? "page" : undefined}');
  });

  it("keeps the decorative glyph out of the accessible name", () => {
    // The row's name is the filename. An icon that reads "file" aloud before every
    // entry makes the list unusable to scan, so the SVG is aria-hidden.
    expect(SIDEBAR_TSX).toMatch(/className="tree__icon"[^>]*aria-hidden/);
    // …and the dirty dot, which carries no text, is the one exception: it needs a name.
    expect(SIDEBAR_TSX).toMatch(/className="tree__dirty"[^\n]*aria-label=\{t\("tree\.dirty"\)\}/);
  });
});

/* ------------------------------------------------------------------ */
/* 5. the design稿 agrees with the implementation                      */
/* ------------------------------------------------------------------ */

describe("F-08 the two documents describe the same indicator", () => {
  it("《02》's F-08 note matches the shipped channels", () => {
    const note = DOC02.split(/\r\n|\n/).find((l) => l.startsWith("- **F-08**"));
    if (!note) throw new Error("《02》 no longer carries its 「F-08」 note");
    expect(note).toContain("accent 左缘 2px");
    expect(note).toContain("轻背景");
    expect(note).toContain("加粗");
    // The artboard's own numbers (25px row) are a mockup rounding, not a second spec:
    // §5.1.3/§5.4 say 24 and the CSS follows §5.4, asserted above.
    expect(note).not.toMatch(/下划线|删除线/);
  });
});
