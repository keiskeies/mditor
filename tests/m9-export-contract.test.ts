/**
 * M9 slice 3 contract — design doc §7.4.10 vs the export code.
 *
 * Every assertion here exists because the doc and the code could drift without
 * any other test noticing: a rule that stops being implemented still passes its
 * own unit tests, and an implementation that stops matching the rule still passes
 * too. This file is the only place the two are compared.
 */
import { describe, expect, it } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import modelSrc from "../src/fs/exportHtmlModel.ts?raw";
import adapterSrc from "../src/fs/exportHtml.ts?raw";
import appSrc from "../src/App.tsx?raw";
import i18nSrc from "../src/i18n/index.ts?raw";
import rendererSrc from "../src/preview/renderer.ts?raw";
import modelSuite from "./m9-export.test.ts?raw";
import appSuite from "./m9-export-app.test.ts?raw";
import selfSrc from "./m9-export-contract.test.ts?raw";

/** count `it(` / `test(` declarations the way vitest does */
function countTests(src: string): number {
  return (src.match(/^\s*(?:it|test)\(/gm) ?? []).length;
}

/** the §7.4.10 body, bounded by the next heading */
function section(): string {
  const start = doc.indexOf("#### 7.4.10 导出 HTML 规则");
  expect(start, "§7.4.10 must exist").toBeGreaterThan(-1);
  // bound by the next #### heading (7.4.11) or the next ### heading (7.5)
  const nextSection = doc.indexOf("#### 7.4.11", start);
  const nextMajor = doc.indexOf("\n### 7.5 ", start);
  const end =
    nextSection > start ? nextSection
    : nextMajor > start ? nextMajor
    : doc.length;
  return doc.slice(start, end);
}

describe("M9 slice 3 contract: the doc is at v1.0.22 or later and carries §7.4.10", () => {
  it("the header is at v1.0.22 or later, and the earlier rows survived", () => {
    const header = doc.split(/\r?\n/).find((l) => l.startsWith("| 文档版本 |"))!;
    const minor = Number(header.match(/v1\.0\.(\d+)/)?.[1] ?? 0);
    expect(minor).toBeGreaterThanOrEqual(22);
    // a bump must never rewrite history: the three preceding slices stay
    expect(doc).toContain("| 2026-10-26 | v1.0.19 |");
    expect(doc).toContain("| 2026-10-26 | v1.0.20 |");
    expect(doc).toContain("| 2026-10-26 | v1.0.21 |");
  });

  it("there is exactly one v1.0.22 changelog row and it names this slice", () => {
    const rows = doc.split(/\r?\n/).filter((l) => l.startsWith("| 2026-10-26 | v1.0.22 |"));
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain("（M9 切片 3）");
    expect(rows[0]).toContain("§7.4.10");
    expect(rows[0]).toContain("PLACEHOLDERS");
  });

  it("§7.4.10 has exactly eight numbered rules", () => {
    const rules = (section().match(/^\d+\. \*\*/gm) ?? []).length;
    expect(rules).toBe(8);
  });

  it("the FR-pv-06 row records the implementation and its seams", () => {
    const row = doc.split(/\r?\n/).find((l) => l.startsWith("| FR-pv-06 |"))!;
    expect(row).toContain("**已实装（v1.0.22，M9 切片 3）**");
    expect(row).toContain("fs/exportHtml.ts");
    expect(row).toContain("fs/exportHtmlModel.ts");
    expect(row).toContain("renderFullHtml");
    expect(row).toContain("§7.4.10");
    // the priority column is frozen (§11 ruling: FR tables are not rewritten)
    expect(row).toContain("| P1 |");
    // the retired prefix must not still be the *specification*
    expect(row).not.toContain("`mditor.xxx.html`；");
  });
});

describe("M9 slice 3 contract: the rules are really implemented", () => {
  it("rule 1: the filename is the document's own stem, written beside it", () => {
    expect(section()).toContain("文档自己的主名");
    expect(modelSrc).toContain("export function exportFileName");
    expect(modelSrc).toContain("export function exportPath");
    // the retired prefix may be *named in a comment* (rule 1 has to explain why
    // it was dropped) but must not survive as the produced name
    const fn = modelSrc.slice(modelSrc.indexOf("export function exportFileName"));
    expect(fn.slice(0, fn.indexOf("\n}"))).not.toContain("mditor.xxx");
    // untitled documents are refused, not renamed
    expect(adapterSrc).toContain('reason: "untitled"');
  });

  it("rule 2: the sheet is inline — no <link>, no @import, no remote url()", () => {
    expect(section()).toContain("禁止 `<link>`");
    expect(modelSrc).toContain("<style>");
    // the *code* must not emit a <link>; the doc comment explaining that is fine
    const codeOnly = modelSrc
      .split("\n")
      .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//"))
      .join("\n");
    expect(codeOnly).not.toMatch(/<link\b/i);
    // the built sheet must contain no network reference
    const cssFn = modelSrc.slice(modelSrc.indexOf("export function builtinCss"));
    expect(cssFn).not.toMatch(/@import/);
    expect(cssFn).not.toMatch(/url\(\s*https?:/i);
  });

  it("rule 3: charset precedes the body and the style follows it", () => {
    expect(section()).toContain("必须排在 `<body>` 之前");
    const buildFn = modelSrc.slice(modelSrc.indexOf("export function buildHtmlDocument"));
    const charsetAt = buildFn.indexOf('<meta charset="utf-8">');
    const styleAt = buildFn.indexOf("<style>");
    const bodyAt = buildFn.indexOf("<body>");
    expect(charsetAt).toBeGreaterThan(-1);
    expect(charsetAt).toBeLessThan(bodyAt);
    expect(styleAt).toBeLessThan(bodyAt);
  });

  it("rule 4: the export reuses the preview pipeline instead of a second renderer", () => {
    expect(section()).toContain("不得另写渲染器");
    expect(adapterSrc).toContain("renderFullHtml");
    expect(adapterSrc).toContain("previewOptionsFor");
    // and the renderer really does expose the full-document entry the adapter uses
    expect(rendererSrc).toContain("export function renderFullHtml");
    // the adapter must not construct its own markdown-it instance
    expect(adapterSrc).not.toContain("MarkdownIt");
    expect(adapterSrc).not.toContain("markdown-it");
  });

  it("rule 5: the export reads the live buffer, not the disk", () => {
    expect(section()).toContain("实时缓冲区");
    expect(adapterSrc).toContain("editorSessions.getText");
    // reading the file back would silently drop unsaved edits
    expect(adapterSrc).not.toContain("readFile(");
  });

  it("rule 6: the title is escaped before it enters <title>", () => {
    expect(section()).toContain("进 `<title>` 前必须转义");
    expect(modelSrc).toContain("export function escapeHtml");
    const buildFn = modelSrc.slice(modelSrc.indexOf("export function buildHtmlDocument"));
    expect(buildFn).toContain("escapeHtml(inp.title)");
    expect(adapterSrc).toContain("extractOutline");
  });

  it("rule 7: local images are inlined, and a miss is reported, never faked", () => {
    // rewritten by F-18: the bridge grew `readBinary`, so the rule flipped from
    // 「不内联」 to 「内联 + 如实上报」. Both halves are still asserted — a rule that
    // quietly stops being implemented is exactly what this file exists to catch.
    expect(section()).toContain("本地图片内联，读不到的如实上报");
    expect(section()).toContain("readBinary");
    expect(adapterSrc).toContain("missedImages");
    expect(adapterSrc).toContain("countRelativeImages");
    expect(adapterSrc).toContain("readBinary(");
    expect(modelSrc).toContain("export function collectLocalImages");
    // the closed-set mime table: a wrong data: type is a silently broken <img>
    expect(section()).toContain("闭集");
    expect(modelSrc).toContain("export function imageMimeForPath");
  });

  it("rule 8: the print rules ship inside the file", () => {
    expect(section()).toContain("@media print");
    const cssFn = modelSrc.slice(modelSrc.indexOf("export function builtinCss"));
    expect(cssFn).toContain("@media print");
    expect(cssFn).toContain("@page");
    // Modern break control, not the CSS 2.1 alias — see the `page-break-inside`
    // ruling in readingLayout.ts's PAGE_BREAK_INSIDE_AVOID (kept in one surface).
    expect(cssFn).toContain("break-inside:avoid");
    expect(cssFn).toContain("break-after:avoid");
    expect(cssFn).toContain("orphans:");
    expect(cssFn).toContain("widows:");
  });
});

describe("M9 slice 3 contract: the command wiring", () => {
  it("view.exportHtml is a real command now, and the placeholder table is empty", () => {
    expect(adapterSrc).toContain('id: "view.exportHtml"');
    expect(adapterSrc).toContain("enabled:");
    // the guard mechanism survives, but with no rows left to declare
    expect(appSrc).toContain("const PLACEHOLDERS: [string, string][] = []");
    expect(appSrc).not.toContain('["view.exportHtml", "cmd.exportHtml"]');
    // and App really registers the export commands
    expect(appSrc).toContain("registerExportCommands");
  });

  it("the command's enabled gate is false without a path, so the menu is never dead", () => {
    const reg = adapterSrc.slice(adapterSrc.indexOf("export function registerExportCommands"));
    expect(reg).toContain("enabled:");
    expect(reg).toContain("tab?.path");
    expect(reg).toContain("!!");
  });

  it("every toast key the adapter uses exists in both languages", () => {
    const zh = i18nSrc.slice(0, i18nSrc.indexOf("const en"));
    const en = i18nSrc.slice(i18nSrc.indexOf("const en"));
    for (const key of ["toast.exported", "toast.exportNeedsSave", "toast.exportFailed", "toast.exportImagesMissed"]) {
      expect(zh, `${key} must exist in zh`).toContain(`"${key}"`);
      expect(en, `${key} must exist in en`).toContain(`"${key}"`);
    }
  });
});

describe("M9 slice 3 contract: the doc's quoted counts are true", () => {
  it("the quoted suite sizes match the suites", () => {
    const model = countTests(modelSuite);
    const app = countTests(appSuite);
    expect(model, "the model suite must stay substantial").toBeGreaterThanOrEqual(15);
    expect(app, "the adapter suite must stay substantial").toBeGreaterThanOrEqual(12);
    // the changelog quotes both numbers verbatim, so a stale quote fails here
    expect(doc, `doc must quote the model count ${model}`).toContain(`\`tests/m9-export.test.ts\` ${model}`);
    expect(doc, `doc must quote the adapter count ${app}`).toContain(`\`tests/m9-export-app.test.ts\` ${app}`);
  });

  it("this suite is itself substantial enough to be a real contract", () => {
    expect(countTests(selfSrc)).toBeGreaterThanOrEqual(12);
  });
});
