/**
 * FR-nav-02 面包屑 (B62) — the design doc is the source of truth (ruling 19, applied
 * to every M7 slice since B58).
 *
 * What this suite pins is the *promise*, so code and document cannot drift apart:
 *   - §13's FR-nav-02 row names the real module (`src/panels/breadcrumbModel.ts`),
 *     the real jump entry (`gotoHeadingItem`) and the real cap (`BREADCRUMB_MAX_CRUMBS = 5`);
 *   - §7.4.2's 「大纲 / 面包屑 / 同步滚动三方共用，单一真相」 sentence is not prose:
 *     the breadcrumb must literally reuse `buildOutlineTree` + `outlineAncestors`;
 *   - §4.2's 状态栏 row describes what the component renders (chain position, the
 *     `--current` mark, trimming at the outer end, no row at all when there is nothing
 *     to say). Styling itself is asserted through published values / component class
 *     names, never by reading `app.css`: vitest runs with `css:false`, so a `?raw`
 *     import of a stylesheet resolves to an empty string (same reason the outline-follow
 *     contract asserts geometry through custom properties).
 *   - the numbers the doc quotes are the numbers in the code, and vice versa;
 *   - §12's M7 progress row records slice 5 with its gate section and smoke range, and
 *     面包屑 is no longer in the *remaining* list.
 *
 * Reading these files with `?raw` (same convention as every other `*-contract` suite)
 * means no DOM and no App mount: a contract failure is a documentation failure.
 */
import { describe, it, expect } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import modelSrc from "../src/panels/breadcrumbModel.ts?raw";
import statusbarSrc from "../src/panels/statusbar.tsx?raw";
import outlineSrc from "../src/editor/md/outline.ts?raw";
import followSrc from "../src/editor/md/outlineFollow.ts?raw";
import gotoSrc from "../src/app/goto.ts?raw";
import i18nSrc from "../src/i18n/index.ts?raw";
// the two sibling suites are read as text so the doc's *case counts* can be checked
// against the sources rather than restated from memory (`?raw` never evaluates them)
import modelSuiteSrc from "./m7-breadcrumb.test.ts?raw";
import appSuiteSrc from "./m7-breadcrumb-app.test.tsx?raw";
import selfSrc from "./m7-breadcrumb-contract.test.ts?raw";
import { BREADCRUMB_MAX_CRUMBS, headingCrumb, trimCrumb } from "../src/panels/breadcrumbModel.js";
import { extractOutline, buildOutlineTree } from "../src/editor/md/outline.js";
import { outlineAncestors } from "../src/editor/md/outlineFollow.js";

const lines = (s: string): string[] => s.split(/\r\n|\n/);
const row = (id: string): string => {
  const r = lines(doc).find((l) => l.startsWith(`| ${id} |`));
  if (!r) throw new Error(`design doc has no ${id} row`);
  return r;
};

const frRow = row("FR-nav-02");
const statusRow = row("状态栏");
const m7Row = row("M7");

describe("FR-nav-02 contract: design doc ↔ implementation", () => {
  it("the FR-nav-02 row is closed as implemented and names the real modules", () => {
    expect(frRow, "FR-nav-02 must no longer be a bare promise").toContain("**已实装（v1.0.18，B62）**");
    expect(frRow, "the doc must name the pure layer").toContain("src/panels/breadcrumbModel.ts");
    expect(frRow, "the doc must name the Outline store as the only source").toContain("Outline store");
    expect(frRow, "the doc must name the jump entry a crumb click uses").toContain("gotoHeadingItem");
    expect(frRow, "the doc must name the cap constant").toContain("BREADCRUMB_MAX_CRUMBS = 5");
    expect(frRow, "the doc must name the contract test").toContain("tests/m7-breadcrumb-contract.test.ts");
    // the row may not silently drop the priority it always had
    expect(frRow.trim().endsWith("| P2 |"), "priority column must stay P2").toBe(true);
  });

  it("§7.4.2 keeps one truth for 大纲 / 面包屑 / 同步滚动, and the code honours it literally", () => {
    // the sentence predates this slice; the breadcrumb is what finally makes it true
    const anchor = lines(doc).find((l) => l.includes("大纲/面包屑/同步滚动三方共用，单一真相"));
    expect(anchor, "§7.4.2 must still state the three-way single truth").toBeTruthy();

    // ruling 34: the breadcrumb is a *read-only consumer* of that store. Nothing in the
    // model may re-derive the current heading from the caret.
    expect(modelSrc, "the model must reuse the outline's own tree builder").toContain("buildOutlineTree");
    expect(modelSrc, "the model must reuse the outline's own ancestor map").toContain("outlineAncestors");
    expect(modelSrc, "the model must not consult the caret").not.toContain("headingAtLine");
    expect(statusbarSrc, "the panel must read the store, not measure").toContain("useOutline");
    expect(statusbarSrc, "the panel must not measure either").not.toMatch(/getBoundingClientRect|scrollTop/);

    // and the two functions really are shared, not copies
    expect(outlineSrc).toContain("export function buildOutlineTree");
    expect(followSrc).toContain("export function outlineAncestors");
  });

  it("the chain the doc describes is the chain the code produces", () => {
    // §7.4.2 item 1: root -> inner, from the same pair of functions
    const items = extractOutline("# A\n\ntext\n\n## B\n\ntext\n\n### C\n");
    const chain = headingCrumb(items, "mdh-2").map((c) => c.label);
    expect(chain).toEqual(["A", "B", "C"]);
    // the ancestor map agrees, item by item — same tree builder, same answer as the
    // outline panel, which is the whole point of ruling 34
    const map = outlineAncestors(buildOutlineTree(items));
    for (const h of items) {
      expect(headingCrumb(items, h.anchorId).map((c) => c.anchorId)).toEqual([...(map.get(h.anchorId) ?? []), h.anchorId]);
    }
  });

  it("the cap and the trim direction in the doc are the cap and direction in the code", () => {
    // §7.4.2 says the trim happens at the outer end (markdown-bolded), and names the
    // survivor rule: the innermost section is what the reader is in
    expect(statusRow, "§4.2 must state the cap").toContain("最多 5 条");
    expect(statusRow, "§4.2 must state the trim end").toContain("**在外端**裁剪");
    expect(frRow, "the FR row must state the trim end").toContain("外端");

    // the number quoted by the doc is the number the code exports
    const capMatch = frRow.match(/BREADCRUMB_MAX_CRUMBS = (\d+)/);
    if (!capMatch) throw new Error("FR-nav-02 row must quote BREADCRUMB_MAX_CRUMBS = <number>");
    expect(Number(capMatch[1]), "the doc's cap must equal the exported constant").toBe(BREADCRUMB_MAX_CRUMBS);

    // deep chain: the *outer* entries are what disappear
    const deep = extractOutline("# H1\n\n## H2\n\n### H3\n\n#### H4\n\n##### H5\n\n###### H6\n");
    const all = headingCrumb(deep, "mdh-5");
    expect(all.map((c) => c.label)).toEqual(["H1", "H2", "H3", "H4", "H5", "H6"]);
    const shown = trimCrumb(all);
    expect(shown.map((c) => c.label)).toEqual(["H2", "H3", "H4", "H5", "H6"]);
    // and the innermost one survives — that is the section the reader is in
    const last = shown[shown.length - 1];
    if (!last) throw new Error("trim must keep at least one crumb");
    expect(last.anchorId).toBe("mdh-5");
    // a cap below 1 still shows one crumb (the doc states this explicitly)
    expect(frRow, "the doc must state the floor").toContain("max < 1");
    expect(trimCrumb(all, 0)).toHaveLength(1);
  });

  it("a crumb click is a real jump, so it must go through the suppression window (ruling 34)", () => {
    expect(frRow, "the doc must require the jump window for crumb clicks").toContain("抑制窗");
    expect(statusbarSrc, "the panel must jump through gotoHeadingItem").toContain("gotoHeadingItem(");
    // the panel may *talk about* the wrong way in a comment; it may never *call* it
    expect(statusbarSrc, "the panel must not mark by hand").not.toMatch(/\.setActiveAnchor\(/);
    // the window itself lives in goto.ts, shared with palette / TOC / sidebar
    expect(gotoSrc, "gotoHeadingItem must open the suppression window").toContain("setActiveAnchor");
    expect(gotoSrc).toContain("OUTLINE_FOLLOW_JUMP_SUPPRESS_MS");
  });

  it("the current section's identity is a DOM fact, not a CSS structural selector (ruling 35)", () => {
    expect(statusRow, "§4.2 must describe the mark").toContain("加粗");
    // the class is written by the component into the DOM, which is what the DOM suite
    // (`m7-breadcrumb-app.test.tsx`) can then assert. The stylesheet itself is *not*
    // readable here: vitest runs with `css:false`, so a `?raw` import of a `.css` file
    // resolves to an empty string — same reason the outline-follow contract asserts
    // geometry through published values instead of through `app.css`.
    expect(statusbarSrc, "the component must write the exact class").toContain("breadcrumb__crumb--current");
    // :last-child would match every crumb (each sits in its own .breadcrumb__part)
    expect(statusbarSrc, "the component must not fall back on a structural selector").not.toContain(":last-child");
    expect(statusbarSrc, "every crumb needs its own wrapper for the ellipsis to work").toContain("breadcrumb__part");
  });

  it("nothing to say means nothing rendered, and the doc says so too", () => {
    expect(frRow, "the doc must forbid an empty nav").toContain("整个 `<nav>` 不渲染");
    expect(statusbarSrc, "the panel must render no nav when the chain is empty").toContain("shown.length > 0");
    // and the landmark really is labelled in both languages
    expect(statusbarSrc).toContain('aria-label={t("nav.breadcrumb")}');
    const zh = i18nSrc.match(/"nav\.breadcrumb": "([^"]+)"/);
    expect(zh, "the Chinese label must exist").toBeTruthy();
    const pairs = i18nSrc.match(/"nav\.breadcrumb": "[^"]+"/g) ?? [];
    expect(pairs, "both dictionaries must carry the key").toHaveLength(2);
  });

  it("§4.2 keeps the old status-bar promises while adding the chain", () => {
    // the chain goes into the left group *after* logo + path; nothing may be rewritten
    expect(statusRow).toContain("左：logo+路径面包屑");
    // The right-hand order gained 编码 in 《03》 R-14 / 裁决 53 (a tier-2 cell between 字数
    // and 语言). The point of this assertion is unchanged: adding the breadcrumb chain must
    // not have cost the row anything it already promised, and it still promises every cell
    // the component renders — check the list against `statusbar.tsx`, not against memory.
    expect(statusRow).toContain("右：行列/字数/编码/语言/模式按钮/缩放");
    expect(statusRow).toContain("面包屑（v1.0.18，B62，FR-nav-02）");
    expect(statusRow).toContain("整条链不渲染");
    // DOM order is part of the contract: logo, path, chain
    expect(statusbarSrc.indexOf("statusbar__logo")).toBeLessThan(statusbarSrc.indexOf("statusbar__path"));
    expect(statusbarSrc.indexOf("statusbar__path")).toBeLessThan(statusbarSrc.indexOf('className="breadcrumb"'));
  });

  it("the doc's progress row records slice 5 and no longer lists 面包屑 as remaining", () => {
    expect(m7Row, "the M7 row must record slice 5").toContain("slice 5「FR-nav-02 面包屑」完成并 exe 复验（B62，§1e + §2 #163–#168）");
    const tail = m7Row.slice(m7Row.lastIndexOf("；"));
    expect(tail, "面包屑 must not stay in the remaining list").not.toContain("FR-nav-02");
    // The "next slice" pointer used to live here (「；余行尾空格（FR-ed-11）」). It is
    // gone because that slice is done — the legibility invariant this assertion served
    // is now 「every slice is recorded, and the newest one is named」, which the newest
    // slice's own contract (m7-ed11-contract) pins. Pinned here only that the note is
    // still a progress note and that the row kept its acceptance column.
    expect(m7Row, "the progress note must still be a progress note").toMatch(/\*\*进度（v1\.0\.\d+）\*\*/);
    expect(m7Row).toContain("slice 6");
  });

  it("the changelog records the slice with its rulings and its own test counts", () => {
    const cl = lines(doc).filter((l) => /^\| 2026-10-26 \| v1\.0\.18 \|/.test(l));
    expect(cl, "exactly one v1.0.18 changelog row").toHaveLength(1);
    const clRow = cl[0];
    if (!clRow) throw new Error("no v1.0.18 changelog row");
    expect(clRow).toContain("**FR-nav-02 面包屑落地（B62）**");
    expect(clRow, "the new rulings must be recorded").toContain("新裁决 34–35");
    expect(clRow, "the model bug found by its own test must be recorded").toContain("trimCrumb");

    // Per-file case counts are the part of the gate claim that *can* be checked here,
    // so the doc cannot drift from reality: count the `it(` blocks in each suite source
    // and demand the doc quotes exactly those numbers.
    const counted: Array<[string, string]> = [
      ["m7-breadcrumb.test.ts", modelSuiteSrc],
      ["m7-breadcrumb-app.test.tsx", appSuiteSrc],
      ["m7-breadcrumb-contract.test.ts", selfSrc],
    ];
    const total = counted.reduce((n, [name, src]) => {
      const real = (src.match(/^\s*(?:it|test)\(/gm) ?? []).length;
      const claimed = Number(clRow.match(new RegExp(name.replace(/\./g, "\\.") + "`? (\\d+)"))?.[1]);
      expect(claimed, `doc must quote a case count for ${name}`).toBe(real);
      return n + real;
    }, 0);
    expect(cl[0], `the changelog must claim ${total} cases across 3 files`).toContain(
      `测试 3 文件 / ${total} 例`,
    );
    // The header must agree with the changelog. Asserted as an invariant now (the
    // header equals the *newest* changelog row) instead of a pinned version string,
    // because every later slice bumps the header and a pinned value here only ever
    // produced a false alarm about a slice that had nothing to do with 面包屑.
    const ver = lines(doc).find((l) => l.startsWith("| 文档版本 |"));
    if (!ver) throw new Error("no 文档版本 row");
    const rows = lines(doc).filter((l) => /^\| 2026-\d\d-\d\d \| v1\.0\.\d+ \|/.test(l));
    const newest = rows[rows.length - 1];
    if (!newest) throw new Error("changelog has no rows");
    const newestVer = newest.match(/v1\.0\.\d+/)?.[0];
    if (!newestVer) throw new Error("newest changelog row has no version");
    expect(ver, "the header must carry the same version as the newest changelog row").toContain(newestVer);
  });
});
