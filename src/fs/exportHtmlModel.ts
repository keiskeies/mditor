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
  HEADING_RULE_INDENT_EM,
  HEADING_RULE_PX,
  HEADING_SCALE_EM,
  HEADING_WEIGHT,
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
 * one. The exported page has no `.table-scroll` wrapper (that is a preview-DOM
 * decoration), so the table keeps scrolling via `display:block` and escapes F-06's
 * 逐字换行 through `white-space:nowrap` on the cells instead: a nowrap cell cannot be
 * squeezed to two CJK glyphs, it just makes the box scroll.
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
body{margin:0;background:${bg};color:${fg};font:16px/1.7 ${READING_FONT_STACK}}
main{max-width:${READING_MEASURE_EM}em;margin:0 auto;padding:3rem 1.5rem 6rem}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:2em 0 .6em;font-weight:${HEADING_WEIGHT};color:${fg}}
h1{font-size:${HEADING_SCALE_EM.h1}em;margin-top:0;border-left:${HEADING_RULE_PX}px solid ${accent};padding-left:${HEADING_RULE_INDENT_EM}em}
h2{font-size:${HEADING_SCALE_EM.h2}em;border-left:${HEADING_RULE_PX}px solid ${accent};padding-left:${HEADING_RULE_INDENT_EM}em}
h3{font-size:${HEADING_SCALE_EM.h3}em}h4{font-size:${HEADING_SCALE_EM.h4}em}h5{font-size:${HEADING_SCALE_EM.h5}em}h6{font-size:${HEADING_SCALE_EM.h6}em;color:${muted}}
p,ul,ol,table,pre,blockquote{margin:0 0 1em}
a{color:${accent};text-decoration:underline;text-underline-offset:2px}
code{font:0.9em/1.5 ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;background:${codeBg};padding:.15em .35em;border-radius:4px}
pre{background:${codeBg};padding:1em;border-radius:6px;overflow:auto}
pre code{background:none;padding:0;font-size:.9em}
blockquote{margin-left:0;padding:.2em 1em;border-left:3px solid ${border};color:${muted}}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}
th,td{border:1px solid ${border};padding:.4em .8em;white-space:nowrap}
th{background:${codeBg};font-weight:600}
img{max-width:100%;height:auto}
hr{border:0;border-top:1px solid ${border};margin:2em 0}
input[type=checkbox]{margin-right:.4em}
footer{margin-top:4em;padding-top:1em;border-top:1px solid ${border};color:${muted};font-size:.85em}
@media print{body{background:#fff;color:#000}main{max-width:none;padding:0}a{color:#000;text-decoration:underline}pre,blockquote,table{page-break-inside:avoid}}`;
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
  reason?: "untitled" | "write-failed" | "cancel";
}
