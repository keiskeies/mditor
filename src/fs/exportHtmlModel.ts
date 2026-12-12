/**
 * FR-pv-06 导出 HTML — the pure half.
 *
 * An export is a *self-contained* file: one `.html` the user can mail to someone
 * who has no mditor, no network and no fonts installed beyond the system ones.
 * That constraint is what forces every decision below — inline CSS (not a
 * `<link>`), no external image URLs left pointing at local paths, and a charset
 * meta before any CJK text.
 *
 * Kept free of DOM and bridge access so the assembly rules are testable without
 * a browser; `fs/exportHtml.ts` does the reading and writing.
 */

import {
  BLOCK_GAP_EM,
  CJK_AUTOSPACE_VALUE,
  CJK_LINE_BREAK_VALUE,
  DOC_PADDING,
  EXPORT_TEXT_WRAP_PRETTY,
  HEADING_MARGIN_BOTTOM_EM,
  HEADING_MARGIN_TOP_EM,
  HEADING_RULE_INDENT_EM,
  HEADING_RULE_PX,
  HEADING_SCALE_EM,
  HEADING_WEIGHT,
  HR_MARGIN_EM,
  PAGE_BREAK_AFTER_AVOID_HEADINGS,
  PAGE_BREAK_INSIDE_AVOID,
  PAGE_MARGIN_MM,
  PAGE_ORPHANS,
  PAGE_SIZE_A4_MM,
  PAGE_WIDOWS,
  READING_FONT_STACK,
  READING_MEASURE_EM,
} from "../preview/readingLayout.js";
import { findFrontmatter } from "../preview/blocks.js";
import { resolveLocalImage } from "../preview/images.js";
import { LOCALE_TAG, type Lang } from "../i18n/index.js";
import { PRODUCT_LANG } from "../app/uiLang.js";

/** what an exported page needs from the app to stand alone */
export interface ExportInput {
  /** rendered body HTML (already sanitized by the preview pipeline) */
  bodyHtml: string;
  /** document title (first heading, else file basename) */
  title: string;
  /** inline stylesheet; empty string is legal (the default sheet is built in) */
  css?: string;
  /** "dark" | "light" — drives the built-in sheet's tokens */
  theme?: "dark" | "light";
  /** images to inline as data: URLs, keyed by the `src` the body references */
  images?: ReadonlyMap<string, { mime: string; base64: string }>;
  /** ISO timestamp for the footer; omitted ⇒ no footer (deterministic tests) */
  generatedAt?: string;
  /**
   * Which language the exported page declares on `<html lang>`. A standalone file has no
   * screen-reader context to fall back on, so the tag is not optional in effect — it just has
   * a default: the product language, the one every string was authored in. Passing the UI
   * language keeps the export's `<html lang>` in step with the app (《01》 §5.8).
   */
  lang?: Lang;
}

/**
 * R-04: strip a closed top-of-document YAML frontmatter block from the source
 * before it is rendered for export.
 *
 * The rule is `preview/blocks.ts#findFrontmatter` — the exact same one the
 * preview and the outline use — so 「what counts as metadata」 cannot drift
 * between the three surfaces. Unclosed fences are *not* stripped (the document
 * renders as the user sees it), mirroring the preview's never-swallow rule.
 *
 * Stripping lives in the model layer, not the adapter, so a future
 * 「include metadata in export」 setting is one flag here, not a change in the
 * render path. (The preview itself keeps showing the block collapsed; the export
 * default is different because a handed-off file is read, not edited — the
 * YAML is for the toolchain that produced the note, not for its readers.)
 */
export function stripFrontmatter(text: string): string {
  const fm = findFrontmatter(text);
  if (!fm) return text;
  const lines = text.split("\n");
  return lines.slice(fm.endLine + 1).join("\n");
}

/**
 * The filename an export gets: the document's own stem plus `.html`.
 *
 * Deliberately *not* `mditor.xxx.html`: the user is exporting their own document
 * to hand to someone else, so the file must look like their document. The
 * original spec's `mditor.xxx.html` prefix was an internal marker; keeping it
 * would leak the tool's name into every deliverable.
 */
export function exportFileName(docPath: string | null, fallbackTitle: string): string {
  const stem = docPath ? basename(docPath).replace(/\.[^.]+$/, "") : sanitizeStem(fallbackTitle);
  return `${stem || "untitled"}.html`;
}

/** the sibling path an export writes to (same directory as the document) */
export function exportPath(docPath: string, fileName: string): string {
  const dir = dirOf(docPath);
  return dir ? `${dir}/${fileName}` : fileName;
}

function basename(p: string): string {
  const s = p.replace(/\\/g, "/");
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}

function dirOf(p: string): string {
  const s = p.replace(/\\/g, "/");
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(0, i) : "";
}

/**
 * A title is user text, but it becomes a *filename*: strip the characters that
 * are illegal on Windows (and awkward everywhere), collapse whitespace, and cap
 * the length so the result still fits a path.
 */
export function sanitizeStem(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "");
  return cleaned.slice(0, 80).trim();
}

/** escape text for an HTML text node or attribute value */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Replace every `<img src="…">` that we have bytes for with an inline data: URL.
 *
 * Only the images the caller supplies are touched: a remote `https:` image is
 * left alone (inlining it would mean a network fetch at export time, and a
 * silently-broken image is worse than a hotlink the reader can still see).
 * Returns the rewritten HTML and how many were inlined, so the caller can warn
 * when an image could not be embedded.
 */
export function inlineImages(html: string, images: ReadonlyMap<string, { mime: string; base64: string }>): { html: string; inlined: number; missed: number } {
  let inlined = 0;
  let missed = 0;
  const out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const m = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    if (!m) return tag;
    const src = decodeAttr(m[2] ?? m[3] ?? "");
    if (/^(https?:|data:)/i.test(src)) return tag; // remote or already inline
    const bytes = images.get(src);
    if (!bytes) {
      missed++;
      return tag;
    }
    inlined++;
    const dataUrl = `data:${bytes.mime};base64,${bytes.base64}`;
    return tag.replace(/\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i, `src="${dataUrl}"`);
  });
  return { html: out, inlined, missed };
}

function decodeAttr(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/**
 * The data-URL MIME type for a file the export is about to embed.
 *
 * A data URL with the wrong type is not a warning, it is a broken `<img>`: the
 * browser refuses to decode a PNG announced as `image/gif` instead of sniffing.
 * So the type is a closed table (the same formats FR-ed-10 accepts on paste), and
 * an unknown extension yields `null` — the caller then leaves the relative `src`
 * alone and the export reports the image as missed. Guessing `application/
 * octet-stream` would produce exactly the silent breakage the report exists to avoid.
 */
const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  avif: "image/avif",
};

export function imageMimeForPath(path: string): string | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(path.split(/[?#]/)[0] ?? "");
  return m ? MIME_BY_EXT[m[1]!.toLowerCase()] ?? null : null;
}

/**
 * Every local image the exported body references, keyed by the `src` the body
 * literally carries (the same decoded key `inlineImages` looks up) and resolved
 * through `preview/images.ts` — the *same* resolver the preview uses, so the
 * bytes the export embeds are the bytes the user was shown.
 *
 * An image with no resolvable path or no known MIME type is absent rather than
 * guessed: the caller then reports it as missed.
 */
export function collectLocalImages(html: string, docDir: string, docPath = ""): Map<string, { abs: string; mime: string }> {
  const out = new Map<string, { abs: string; mime: string }>();
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const m = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    if (!m) continue;
    const src = decodeAttr(m[2] ?? m[3] ?? "");
    if (!src || /^(https?:|data:)/i.test(src)) continue;
    const abs = resolveLocalImage(src, docDir, docPath);
    if (!abs) continue;
    const mime = imageMimeForPath(abs);
    if (!mime) continue;
    out.set(src, { abs, mime });
  }
  return out;
}

/**
 * The built-in stylesheet.
 *
 * Everything is inline because the file must open on a machine with no network.
 * It mirrors the app's reading experience (same measure, same heading scale)
 * without copying the app shell: no menus, no tabs, no scrollbars — the exported
 * page is a document, not a screenshot of the editor.
 *
 * The numbers and the reading font come from `preview/readingLayout.ts` (ruling 19), so
 * a document reads the same inside and outside mditor — F-07's complaint was that the
 * *same* text had a different voice in each reading surface, and an export is the third
 * one. Since C-01（《04》§5.1）the vertical rhythm is part of that contract too: the
 * page padding, heading margins, block gap and `hr` margins are interpolated from the
 * same constants the preview stylesheet mirrors, and
 * `tests/p1-preview-reading-contract.test.ts` cross-checks the two texts so neither
 * copy can drift alone.
 *
 * The exported page has no `.table-scroll` wrapper (that is a preview-DOM
 * decoration), so the table keeps scrolling via `display:block` and escapes F-06's
 * 逐字换行 through `white-space:nowrap` on the cells instead: a nowrap cell cannot be
 * squeezed to two CJK glyphs, it just makes the box scroll.
 *
 * Heading colour grading（C-03，《04》§3/§5.1）: the preview splits the weakest levels
 * into h5 → `--fg-dim` and h6 → `--fg-faint` (the app's own dim/faint token pair). The
 * export has no theme layer to inherit tokens from, so it carries a single muted ink —
 * and it applies that muted ink to h6 only, the single weakest step, rather than
 * inventing a second export-local ink: the size scale already distinguishes h1..h5,
 * and a dimmed h6 keeps 6-level hierarchy readable in the handed-off file while every
 * exported colour stays one of the two flat theme palettes (dark `muted = #8b949e`
 * 5.37:1 on `#1c1f24`, light `muted = #6e7781` 4.55:1 on `#ffffff`, both ≥ AA 4.5:1;
 * ratio re-measured while gating — the original hand-figure of 7.19:1 was wrong).
 *
 * Print/PDF (C-04, 《04》§5.2 / 裁决 54): the sheet carries an `@page` block (A4 +
 * 20mm/18mm margins) and an `@media print` block (de-colour, de-padding, heading
 * break-after, orphans/widows, block break-inside) — all interpolated from the
 * `PAGE_*` constants in `preview/readingLayout.ts` (ruling 19). Page numbers are
 * deliberately **off**: §5.2 requires a two-page probe (`scripts/print-probe.mjs`)
 * to confirm the counter name and position before defaulting on, because the
 * `@page` margin box is an engine-unsettled feature (P-4: spec-available ≠
 * feature-available) — see the probe's VERDICT/未收口 note in
 * `tests/p9-print-probe.test.ts`. The `padding: 0` on `main` inside `@media print`
 * strips DOC_PADDING — that visible-behaviour change is §5.2「权衡」 and 裁决 54
 * accepts it (the printed page owns its geometry via `@page` margins, not via
 * screen padding).
 *
 * C-05 CJK 排版三项（《04》§5.3 / 裁决 55）都经 `preview/readingLayout.ts` 的
 * `CJK_*` / `EXPORT_*` 常量插值（裁决 19）：
 *   - `line-break: strict` — 必做无代价的避头尾收紧，不改变字宽/字号/行高/栅格，
 *     只影响断行；预览侧 `.preview-doc` 以字面镜像声明（契约 p10 互钉）。
 *   - `text-autospace: normal` — 中西文自动间距，「探针通过才做」：本机 Chromium
 *     158 由 scripts/autospace-probe.mjs 实测通过（+2/+4px、负控 none 归零、
 *     源码未动），故随导出交付；若未来引擎实现在别处缺位，见该探针与
 *     tests/p10-cjk-autospace.probe.e2e.test.ts 的诚实披露口径。
 *   - `text-wrap: pretty` — **仅导出**：官方明说 favors better layout over speed，
 *     预览（实时渲染）与编辑器直出都不承担它的一次性重排成本，只有导出这个一次性
 *     路径用。可由 scripts/pretty-probe.mjs 实证（600px 处末行孤儿词被再平衡）；
 *     预览侧**不得**出现 text-wrap —— tests/p10 断言 preview.css 不含该属性。
 *     三条都是阅读面声明，编辑器直出（CodeMirror 自己的渲染）不吃。
 */
export function builtinCss(theme: "dark" | "light"): string {
  const dark = theme === "dark";
  const bg = dark ? "#1c1f24" : "#ffffff";
  const fg = dark ? "#d8dee4" : "#24292f";
  const muted = dark ? "#8b949e" : "#6e7781";
  const border = dark ? "#3b4148" : "#d0d7de";
  const codeBg = dark ? "#161b22" : "#f6f8fa";
  const accent = dark ? "#61afef" : "#0969da";
  return `:root{color-scheme:${dark ? "dark" : "light"}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:${bg};color:${fg};font:16px/1.7 ${READING_FONT_STACK};line-break:${CJK_LINE_BREAK_VALUE};text-autospace:${CJK_AUTOSPACE_VALUE};text-wrap:${EXPORT_TEXT_WRAP_PRETTY}}
main{max-width:${READING_MEASURE_EM}em;margin:0 auto;padding:${DOC_PADDING.top}px ${DOC_PADDING.x}px ${DOC_PADDING.bottom}px}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:${HEADING_MARGIN_TOP_EM}em 0 ${HEADING_MARGIN_BOTTOM_EM}em;font-weight:${HEADING_WEIGHT};color:${fg}}
h1{font-size:${HEADING_SCALE_EM.h1}em;margin-top:0;border-left:${HEADING_RULE_PX}px solid ${accent};padding-left:${HEADING_RULE_INDENT_EM}em}
h2{font-size:${HEADING_SCALE_EM.h2}em;border-left:${HEADING_RULE_PX}px solid ${accent};padding-left:${HEADING_RULE_INDENT_EM}em}
h3{font-size:${HEADING_SCALE_EM.h3}em}h4{font-size:${HEADING_SCALE_EM.h4}em}h5{font-size:${HEADING_SCALE_EM.h5}em}h6{font-size:${HEADING_SCALE_EM.h6}em;color:${muted}}
p,ul,ol,table,pre,blockquote{margin:0 0 ${BLOCK_GAP_EM}em}
a{color:${accent};text-decoration:underline;text-underline-offset:2px}
code{font:0.9em/1.5 ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;background:${codeBg};padding:.15em .35em;border-radius:4px}
pre{background:${codeBg};padding:1em;border-radius:6px;overflow:auto}
pre code{background:none;padding:0;font-size:.9em}
blockquote{margin-left:0;padding:.2em 1em;border-left:3px solid ${border};color:${muted}}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}
th,td{border:1px solid ${border};padding:.4em .8em;white-space:nowrap}
th{background:${codeBg};font-weight:600}
img{max-width:100%;height:auto}
hr{border:0;border-top:1px solid ${border};margin:${HR_MARGIN_EM}em 0}
input[type=checkbox]{margin-right:.4em}
footer{margin-top:4em;padding-top:1em;border-top:1px solid ${border};color:${muted};font-size:.85em}
/* C-04 打印/PDF（《04》§5.2 / 裁决 54）：页尺寸/边距/断页规则全部内联 — 导出 HTML
   是自包含单文件，宿主（printActiveDoc 的隐藏 iframe、或用户在任意浏览器打开 .html）
   打印时没有任何参数缝可传，一切必须活在这份样式表里。数字与出处见
   preview/readingLayout.ts 的 PAGE_* 常量（裁决 19）。页码**默认关闭**（裁决：保持关闭）：
   §5.2 规定先跑两页探针（scripts/print-probe.mjs）确认计数器名与位置再决定默认开关 — 该探针
   已测量本机 Chromium（158 系，即桌面宿主 WebView2 所在引擎）**确实渲染** @page 边距盒：
   @bottom-center 位置在底边距正中、content:counter(page) 逐页递增（VERDICT 与逐项断言见
   tests/p9-print-probe.test.ts）。机制已证实，但 §9.3 #1 的 Tauri 打印管线（宿主真机）本机
   不可验证，因此发货样式表维持不加页码；宿主确认后默认开 = 仅在 @page 内增补一行
   @bottom-center{content:counter(page)}，属文档化的一行改动。故当前代码里**不声明**
   任何 margin-box 规则。 */
@page{size:${PAGE_SIZE_A4_MM.width}mm ${PAGE_SIZE_A4_MM.height}mm;margin:${PAGE_MARGIN_MM.top}mm ${PAGE_MARGIN_MM.right}mm ${PAGE_MARGIN_MM.bottom}mm ${PAGE_MARGIN_MM.left}mm}
@media print{body{background:#fff;color:#000}main{max-width:none;padding:0}a{color:#000;text-decoration:underline}${PAGE_BREAK_AFTER_AVOID_HEADINGS.join(",")}{break-after:avoid}p,li{orphans:${PAGE_ORPHANS};widows:${PAGE_WIDOWS}}${PAGE_BREAK_INSIDE_AVOID.join(",")}{break-inside:avoid}}`;
}

/**
 * Assemble the whole file.
 *
 * Order matters for a self-contained page: charset first (so CJK decodes before
 * layout), then viewport, then the title, then the style — a stylesheet after the
 * body would flash unstyled text.
 */
export function buildHtmlDocument(inp: ExportInput): string {
  const theme = inp.theme ?? "light";
  const langTag = LOCALE_TAG[inp.lang ?? PRODUCT_LANG];
  const css = inp.css && inp.css.trim() ? `${builtinCss(theme)}\n${inp.css}` : builtinCss(theme);
  const inlined = inp.images && inp.images.size ? inlineImages(inp.bodyHtml, inp.images) : { html: inp.bodyHtml, inlined: 0, missed: 0 };
  const footer = inp.generatedAt ? `<footer>${escapeHtml(inp.generatedAt)}</footer>` : "";
  return `<!DOCTYPE html>
<html lang="${langTag}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(inp.title)}</title>
<style>
${css}
</style>
</head>
<body>
<main>
${inlined.html}
</main>
${footer}
</body>
</html>
`;
}

/** the export's own report, so the caller can toast something truthful */
export interface ExportResult {
  ok: boolean;
  path?: string;
  bytes?: number;
  inlinedImages?: number;
  missedImages?: number;
  reason?: "untitled" | "write-failed" | "cancel" | "not-markdown";
}
