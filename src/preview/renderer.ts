/**
 * Preview renderer (design doc §2.4 / §6.3 / §7.4.1, FR-pv-01..05).
 *
 * markdown-it (`html:false` unless the user opts in) + DOMPurify + highlight.js
 * + KaTeX, driven *block by block* so a one-word edit re-renders exactly one
 * block (FR-pv-05). Heading anchors (`mdh-<n>`) and the outline come from the
 * same block stream (§7.4.2), which is what sync-scroll and Go-to-Heading share.
 */
import MarkdownIt, { type MarkdownIt as MarkdownItInstance } from "markdown-it";
import * as taskListsNs from "markdown-it-task-lists";
import * as footnotesNs from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";

import { splitBlocks, countFrontmatterKeys, hashSrc, type Block, type BlockType } from "./blocks.js";
import { blockCache, type CachedBlock } from "./cache.js";
import { sanitize } from "./safety.js";
import { installPluginSafe } from "./pluginInterop.js";
import { applyMath, renderMathBlock } from "./math.js";
import { headingInfo, outlineFromBlocks, type Heading } from "../editor/md/outline.js";
import { resolveLocalImage, altTextOrPlaceholder } from "./images.js";

import "katex/dist/katex.min.css";
import "../theme/hljs.css";
import "./preview.css";

/**
 * Every user-visible string the preview renders, injected from the outside.
 *
 * The preview subtree has ZERO i18n imports — the same renderer code backs the
 * standalone HTML export, and a bundle edge from `preview` to `i18n` would drag
 * the dictionary (and its store wiring) into the lazy preview chunk. So labels
 * arrive here as plain data through `PreviewOptions`, built from `t()` at each
 * call site (PreviewPane, export).
 *
 * `metaSummary` keeps the catalog's `{n}` placeholder instead of arriving
 * pre-filled: the key count is a renderer-side fact, and a string-shaped label
 * keeps `optionsKey`'s language fingerprint a cheap hash of plain values
 * (a function-typed label cannot be fingerprinted without calling it per key).
 */
export interface PreviewLabels {
  /** copy-button idle label (`preview.copyCode`) */
  copy: string;
  /** copy-button feedback label (`preview.copied`) */
  copied: string;
  /** collapsed-metadata summary, `{n}` = top-level key count (`preview.metaSummary`) */
  metaSummary: string;
  /** summary when the block has zero keys (`preview.metaEmpty`) */
  metaEmpty: string;
}

export interface PreviewOptions {
  /** FR-pv-04: raw html off by default */
  rawHtml: boolean;
  /** FR-pv-02: math on by default */
  renderMath: boolean;
  /** absolute dir of the doc, used to resolve relative images (FR-pv-03) */
  docDir?: string;
  /** UI strings for chrome the renderer itself draws (copy button, metadata summary) */
  labels?: PreviewLabels;
}

export interface RenderedBlock {
  /** identity for the DOM diff: type + content hash + occurrence index */
  key: string;
  html: string;
  type: BlockType;
  startLine: number;
  endLine: number;
  headingLevel?: number;
  anchorId?: string;
  hasTask?: boolean;
}

/** re-exported so consumers of the renderer see the *same* heading type (§7.4.2) */
export type { Heading };

export interface RenderResult {
  blocks: RenderedBlock[];
  outline: Heading[];
  /** blocks that went through markdown-it on this pass */
  renderedCount: number;
  cachedCount: number;
}

// ---------------------------------------------------------------------------
// markdown-it instances (one per option combo — construction is not free)
// ---------------------------------------------------------------------------

const instances = new Map<string, MarkdownItInstance>();

function escapeText(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

function fenceHtml(code: string, lang: string): string {
  const info = lang ?? "";
  const escInfo = escapeText(info);
  if (info && hljs.getLanguage(info)) {
    try {
      const r = hljs.highlight(code, { language: info, ignoreIllegals: true });
      return `<pre class="hljs" data-lang="${escInfo}"><code class="language-${escInfo}">${r.value}</code></pre>`;
    } catch {
      /* fall through to plain */
    }
  }
  return `<pre class="hljs" data-lang="${escInfo}"><code>${escapeText(code)}</code></pre>`;
}

/**
 * Stamp for the markdown-it *instance pool*: only the options that change what
 * the parser itself must produce. Labels never reach the parser (they are folded
 * into cache keys and post-render decoration, not into markdown-it output), so
 * they must stay out of this stamp — otherwise every language switch would
 * construct a whole new parser for no reason.
 */
function poolKey(o: PreviewOptions): string {
  return `~o${o.rawHtml ? 1 : 0}${o.renderMath ? 1 : 0}`;
}

/**
 * Render-option stamp for the block cache (§7.4.1). Same source + different
 * options = different markup, so the stamp must be part of every cache key.
 *
 * When `labels` is present its content is folded in as well, and this is the
 * mechanism that repaints language-dependent chrome on a live language switch:
 * the labels change -> every block key changes -> the DOM patch treats every
 * block as new -> the post-render decorations (copy buttons) re-run and the
 * metadata summaries re-render with the new dictionary. Blocks rendered without
 * labels (tests, callers that pass partial option objects) keep the pre-R-17
 * stamp, so their cache identities are unchanged.
 */
export function optionsKey(o: PreviewOptions): string {
  const base = poolKey(o);
  if (!o.labels) return base;
  // hashSrc is the same content hash the blocks use for identity — deterministic,
  // cheap, and it accepts the label bag as one concatenated string.
  const L = o.labels;
  return `${base}|L${hashSrc(`${L.copy}|${L.copied}|${L.metaSummary}|${L.metaEmpty}`)}`;
}

/**
 * Build (and pool) a markdown-it instance for these options.
 *
 * Plugins are CJS and the release bundler keeps the namespace object, so they
 * go through `installPluginSafe` rather than `md.use(ns)` (see pluginInterop.ts):
 * a missing plugin costs one feature, never the whole pane.
 */
export function getMarkdownIt(o: PreviewOptions): MarkdownItInstance {
  const key = poolKey(o);
  const hit = instances.get(key);
  if (hit) return hit;

  const md = new MarkdownIt({
    html: o.rawHtml, // false => raw HTML is escaped (FR-pv-04)
    linkify: true,
    typographer: false,
    breaks: false,
    highlight: (code, lang) => fenceHtml(code, lang),
  });
  installPluginSafe(md, "task-lists", taskListsNs, { enabled: true, label: false, labelAfter: false }); // FR-pv-01
  installPluginSafe(md, "footnotes", footnotesNs); // FR-pv-01
  if (o.renderMath) applyMath(md); // FR-pv-02: math is a setting, off-instance stays cheap
  // heading anchors: within a single heading block there is exactly one
  // heading, so the per-render ordinal is always 0; the cursor maps it to the
  // doc-wide ordinal, which is the single source of truth for outline/sync (§7.4.2)
  md.core.ruler.push("mditor_heading_ids", (state) => {
    let ordinal = 0;
    for (const t of state.tokens) {
      if (t.type === "heading_open") {
        t.attrSet("id", `mdh-${ordinal++}`);
        t.attrSet("class", "mditor-h");
      }
    }
    return true;
  });
  instances.set(key, md);
  return md;
}

export function clearPreviewCache(): void {
  blockCache.clear();
  instances.clear();
}

/** how many rendered blocks the block cache currently holds (bench + tests) */
export function previewCacheSize(): number {
  return blockCache.size();
}

// ---------------------------------------------------------------------------
// footnotes across block boundaries (FR-pv-01)
//
// markdown-it-footnote keeps definition/reference state in `env`, which a
// *per-block* render throws away — a reference and its definition normally live
// in different blocks. So the cursor builds a doc-level plan first: label ->
// definition source, plus the doc-wide ordinal in first-reference order. Each
// block is rendered with only the definitions it references appended, the
// plugin's per-render tail is dropped, and its block-local `#fnN` ids are
// rewritten to the doc-wide ordinals. One doc-level footnote section is emitted
// at the end. Blocks without footnote syntax keep their plain content-keyed
// cache entry, so FR-pv-05 (one-word edit) is unaffected.
// ---------------------------------------------------------------------------

const FDEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:/;
const FREF_RE = /\[\^([^\]\s]+)\]/g;
const FN_TAIL_RE = /<hr class="footnotes-sep"\s*\/?>[\s\S]*?<\/section>/g;

interface FootnotePlan {
  /** label -> definition source (first definition wins) */
  defs: Map<string, string>;
  /** label -> 1-based ordinal in first-reference order */
  ordinals: Map<string, number>;
  /** labels in ordinal order */
  order: string[];
  /** source lines of the last definition, for the appendix block's line range */
  lastDefLine: number;
}

const EMPTY_PLAN: FootnotePlan = { defs: new Map(), ordinals: new Map(), order: [], lastDefLine: 0 };

/** blank out backtick spans so `[^x]` inside inline code is not a reference */
function blankCodeSpans(s: string): string {
  return s.replace(/(`+)[\s\S]*?\1/g, (all) => " ".repeat(all.length));
}

/** every reference label appearing in a block's source (code-aware) */
function refLabelsIn(b: Block): string[] {
  if (b.type === "code") return [];
  const src = b.type === "fndef" ? b.src.replace(FDEF_RE, "") : blankCodeSpans(b.src);
  const out: string[] = [];
  FREF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FREF_RE.exec(src)) !== null) {
    const label = m[1];
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

function planFootnotes(blocks: readonly Block[]): FootnotePlan {
  const defs = new Map<string, string>();
  let lastDefLine = 0;
  for (const b of blocks) {
    if (b.type !== "fndef") continue;
    const m = FDEF_RE.exec(b.src);
    if (m && m[1] && !defs.has(m[1])) defs.set(m[1], b.src);
    lastDefLine = b.endLine;
  }
  if (defs.size === 0) return EMPTY_PLAN;

  const ordinals = new Map<string, number>();
  const order: string[] = [];
  for (const b of blocks) {
    for (const label of refLabelsIn(b)) {
      if (!defs.has(label) || ordinals.has(label)) continue;
      ordinals.set(label, ordinals.size + 1);
      order.push(label);
    }
  }
  return { defs, ordinals, order, lastDefLine };
}

/** defined labels this block references, in appearance order */
function usedLabels(b: Block, plan: FootnotePlan): string[] {
  return refLabelsIn(b).filter((l) => plan.defs.has(l));
}

/**
 * cache-key suffix: a block's rendered footnote ids depend on the doc-wide
 * ordinals, so those ordinals become part of its identity.
 */
function footnoteKeySuffix(labels: string[], plan: FootnotePlan): string {
  if (labels.length === 0) return "";
  return "|fn" + labels.map((l) => plan.ordinals.get(l) ?? 0).join("_");
}

/** the plugin appends a footnote section per render; the cursor emits one doc-level section */
function stripFootnoteTail(html: string): string {
  return html.replace(FN_TAIL_RE, "").replace(/\s+$/, "");
}

/** the shape markdown-it-footnote publishes onto the shared render env */
function footnoteList(env: unknown): { label: string }[] | undefined {
  return (env as { footnotes?: { list?: { label: string }[] } } | undefined)?.footnotes?.list;
}

/** rewrite this render's local `#fnK` / `fnrefK` ids to the doc-wide ordinals */
function remapFootnoteIds(html: string, plan: FootnotePlan, env: unknown): string {
  const list = footnoteList(env);
  if (!list || list.length === 0) return html;
  return html.replace(/(href="#fn|id="fnref)(\d+)/g, (all: string, pre: string, n: string) => {
    const entry = list[Number(n) - 1];
    if (!entry) return all;
    const ord = plan.ordinals.get(entry.label);
    return ord === undefined ? all : `${pre}${ord}`;
  });
}

/**
 * The end-of-document footnote section (FR-pv-01). The plugin only materialises
 * its list from references, so the synthetic doc is: one paragraph holding the
 * refs in doc order, then every definition — and the refs paragraph is stripped.
 */
function footnoteSection(plan: FootnotePlan, o: PreviewOptions): string {
  if (plan.order.length === 0) return "";
  const refs = plan.order.map((l) => `[^${l}]`).join(" ");
  const defs = plan.order.map((l) => plan.defs.get(l) ?? "").join("\n\n");
  const raw = getMarkdownIt(o).render(`${refs}\n\n${defs}`, {});
  // the refs paragraph comes first, the plugin's section last — keep only the section.
  // ordinals in that synthetic doc are already the doc-wide ones (refs in plan order).
  const m = /<hr class="footnotes-sep"\s*\/?>[\s\S]*<\/section>/.exec(raw);
  return m ? m[0].trim() : "";
}

// ---------------------------------------------------------------------------
// block -> html, through the LRU cache
// ---------------------------------------------------------------------------

/**
 * Fallback metadata labels, EN. The catalog (src/i18n) owns the real strings;
 * this exists for the one caller shape that has no dictionary at hand — a
 * consumer that passes `labels` for the copy button only, or a future standalone
 * export bundle. EN is the deliberate choice: it is the i18n fallback language
 * itself, and unlabeled chrome must never render raw i18n *keys*.
 */
const FALLBACK_META_SUMMARY = "Metadata · {n} entries";
const FALLBACK_META_EMPTY = "Empty metadata";

/**
 * R-04: the frontmatter block as a collapsed metadata box.
 *
 * - native `<details>`/`<summary>`: keyboard-operable for free (the fallback
 *   focus-visible ring from tokens.css applies), needs no script, and survives
 *   DOMPurify (only `script`/`button`/`form`-class tags are on the FORBID list).
 *   A `<button>` there is both forbidden by the sanitizer and the wrong element
 *   semantically — `<summary>` *is* the disclosure control.
 * - The body is the escaped YAML verbatim in a `<pre>`: metadata is data the
 *   user authored; the preview must not interpret it, and `escapeText` keeps the
 *   whole path inert before DOMPurify runs.
 * - `{n}` is substituted here (not at the call site) because the top-level key
 *   count is a renderer-side fact — see `countFrontmatterKeys` for the rule.
 */
function frontmatterHtml(b: Block, o: PreviewOptions): string {
  const lines = b.src.split("\n");
  // fences are stripped; a one-line block cannot be frontmatter (findFrontmatter
  // guarantees open < close whenever this runs), so slice bounds are safe.
  const body = lines.slice(1, -1).join("\n");
  const n = countFrontmatterKeys(body);
  const L = o.labels;
  const template = L ? L.metaSummary : FALLBACK_META_SUMMARY;
  const summary = n > 0 ? template.replace("{n}", String(n)) : (L ? L.metaEmpty : FALLBACK_META_EMPTY);
  return (
    `<details class="mditor-meta"><summary>${escapeText(summary)}</summary>` +
    `<pre>${escapeText(b.src)}</pre></details>`
  );
}

function renderBlock(b: Block, o: PreviewOptions, plan: FootnotePlan, labels: string[]): CachedBlock {
  let html: string;
  if (b.type === "frontmatter") {
    html = frontmatterHtml(b, o);
  } else if (b.type === "math" && o.renderMath) {
    html = renderMathBlock(b.src);
  } else if (b.type === "math") {
    // math disabled by setting: show the source verbatim (never a broken render)
    html = `<pre class="hljs"><code>${escapeText(b.src)}</code></pre>`;
  } else if (labels.length > 0) {
    const env: Record<string, unknown> = {};
    const src = `${b.src}\n\n${labels.map((l) => plan.defs.get(l) ?? "").join("\n\n")}`;
    const raw = getMarkdownIt(o).render(src, env);
    html = remapFootnoteIds(stripFootnoteTail(raw), plan, env);
  } else {
    html = getMarkdownIt(o).render(b.src, {});
  }

  return {
    html: sanitize(html.trim(), { rawHtml: o.rawHtml }),
    type: b.type,
    headingLevel: b.type === "heading" ? (headingInfo(b.src)?.level ?? 1) : undefined,
    hasTask: /^ {0,3}([-*+]|\d{1,9}[.)])\s+\[[ xX]\]/m.test(b.src),
  };
}

/** map the per-block `mdh-0` anchor to the doc-wide ordinal (§7.4.2) */
function injectHeadingId(html: string, id: string): string {
  // the core rule already stamped `id="mdh-0" class="mditor-h"` in the cache;
  // rewrite the id in place so the cache stays content-keyed
  if (html.includes(`id="mdh-0"`)) return html.replace(`id="mdh-0"`, `id="${id}"`);
  // raw-html heading (only reachable with enableRawHtml): inject before attrs
  return html.replace(/<(h[1-6])(?=[\s>])/i, `<$1 id="${id}"`);
}

export interface VisibleWindow {
  /** 1-based inclusive source line range to render (already padded ±2 screens) */
  fromLine: number;
  toLine: number;
  /** px per skipped source line, used to keep total scroll height sane */
  lineHeightPx: number;
}

/**
 * Streaming block cursor: the pane pulls blocks in frame-budget slices (§6.3
 * "8ms/块批次") instead of building the whole list at once. The outline is
 * always complete, because it comes from the *same* block stream (§7.4.2).
 */
export class RenderCursor {
  private readonly blocks: Block[];
  private readonly plan: FootnotePlan;
  private i = 0;
  private readonly seen = new Map<string, number>();
  /**
   * Doc-wide heading anchors, taken straight from the outline (§7.4.2): the
   * outline is computed from the same block stream, so a virtual window that
   * hides earlier headings cannot shift the ids of the visible ones.
   */
  private readonly anchorByLine = new Map<number, string>();
  private appendix: RenderedBlock | null | undefined;
  /** outline of the document (doc-wide heading anchors, §7.4.2) */
  readonly outline: Heading[];
  /** true when the last emitted block came from the cache */
  lastCached = false;
  /** how many source blocks the cursor visited (for the bench) */
  visited = 0;
  /** source lines hidden by the virtual window */
  hiddenLines = 0;

  constructor(
    private readonly text: string,
    private readonly o: PreviewOptions,
    private readonly win?: VisibleWindow,
  ) {
    this.blocks = splitBlocks(text);
    this.outline = outlineFromBlocks(this.blocks);
    for (const h of this.outline) this.anchorByLine.set(h.line, h.anchorId);
    this.plan = planFootnotes(this.blocks);
    // FR-pv-05: a large doc must be able to hold *its own* blocks in the cache,
    // otherwise the pass that renders it evicts them and the next keystroke
    // re-renders thousands of blocks instead of one (§7.4.1 adaptive capacity).
    blockCache.ensureCapacity(this.blocks.length);
  }

  /** number of source blocks in the doc (virtual window included or not) */
  get total(): number {
    return this.blocks.length;
  }

  /** doc-wide footnote labels, in reference order (for tests + the bench) */
  get footnoteOrder(): string[] {
    return this.plan.order;
  }

  /** pull the next block; null = exhausted (hidden source becomes a spacer block) */
  next(): RenderedBlock | null {
    for (;;) {
      if (this.i >= this.blocks.length) return this.tail();
      const b = this.blocks[this.i]!;
      this.i++;
      this.visited++;

      if (b.type === "blank") continue;

      if (this.win && (b.endLine < this.win.fromLine || b.startLine > this.win.toLine)) {
        // collapse consecutive hidden blocks into one spacer so the diff stays
        // small and the preview keeps roughly the right scroll height
        let hiddenLines = b.endLine - b.startLine + 1;
        while (
          this.i < this.blocks.length &&
          (this.blocks[this.i]!.endLine < this.win.fromLine || this.blocks[this.i]!.startLine > this.win.toLine)
        ) {
          const nb = this.blocks[this.i]!;
          hiddenLines += nb.endLine - nb.startLine + 1;
          this.i++;
          this.visited++;
        }
        this.hiddenLines += hiddenLines;
        this.lastCached = false;
        const h = Math.max(0, hiddenLines * this.win.lineHeightPx);
        return {
          key: `spacer:${b.startLine}:${hiddenLines}`,
          html: `<div class="preview-spacer" style="height:${h}px" data-hidden-lines="${hiddenLines}"></div>`,
          // a spacer carries no content: reporting the hidden block's own type
          // here would make spacers look like real (e.g. heading) blocks
          type: "blank",
          startLine: b.startLine,
          endLine: b.endLine,
        };
      }

      // definitions are rendered into the doc-level footnote section instead
      if (b.type === "fndef") continue;

      const labels = this.plan.defs.size > 0 ? usedLabels(b, this.plan) : [];
      // the options stamp is part of the key: the same source renders to
      // different markup under rawHtml / renderMath (FR-pv-04 / FR-pv-02), so a
      // settings toggle must not be served stale html out of the cache. It also
      // makes the DOM key change, which is what forces the patch to rebuild those
      // blocks and re-run their post-processing (§7.4.1).
      const cacheKey = `${b.type}:${b.hash}${optionsKey(this.o)}${footnoteKeySuffix(labels, this.plan)}`;
      this.lastCached = blockCache.has(cacheKey);
      const cached = blockCache.get(cacheKey);
      const e = cached ?? renderBlock(b, this.o, this.plan, labels);
      if (!cached) blockCache.set(cacheKey, e);

      const occ = this.seen.get(cacheKey) ?? 0;
      this.seen.set(cacheKey, occ + 1);

      let anchorId: string | undefined;
      let html = e.html;
      if (b.type === "heading") {
        // the outline already assigned this id from the same stream, so a
        // windowed render cannot renumber the visible headings (§7.4.2)
        anchorId = this.anchorByLine.get(b.startLine) ?? "mdh-0";
        html = injectHeadingId(e.html, anchorId);
      }
      return {
        key: `${cacheKey}:${occ}`,
        html,
        type: e.type,
        startLine: b.startLine,
        endLine: b.endLine,
        headingLevel: e.headingLevel,
        hasTask: e.hasTask,
        anchorId,
      };
    }
  }

  /** the footnote section, emitted exactly once after the last source block */
  private tail(): RenderedBlock | null {
    if (this.appendix === undefined) {
      const html = sanitize(footnoteSection(this.plan, this.o), { rawHtml: this.o.rawHtml });
      this.appendix = html
        ? {
            key: `footnotes:${this.plan.order.join(",")}`,
            html,
            type: "fndef",
            startLine: this.plan.lastDefLine,
            endLine: this.plan.lastDefLine,
          }
        : null;
    }
    if (this.appendix === null) return null;
    const out = this.appendix;
    this.appendix = null; // emitted once
    this.lastCached = false;
    return out;
  }
}

export function renderDoc(text: string, o: PreviewOptions, win?: VisibleWindow): RenderResult {
  const cur = new RenderCursor(text, o, win);
  const blocks: RenderedBlock[] = [];
  let renderedCount = 0;
  let cachedCount = 0;
  for (;;) {
    const b = cur.next();
    if (b === null) break;
    blocks.push(b);
    if (cur.lastCached) cachedCount++;
    else renderedCount++;
  }
  return { blocks, outline: cur.outline, renderedCount, cachedCount };
}

/** full document html — reused by the export-HTML path (M9, FR-pv-06) */
export function renderFullHtml(text: string, o: PreviewOptions): string {
  return renderDoc(text, o)
    .blocks
    .map((b) => b.html)
    .join("\n");
}

// ---------------------------------------------------------------------------
// post-render DOM decoration (FR-pv-01 images, §7.4.3 code copy button)
// ---------------------------------------------------------------------------

/** FR-pv-03: relative images -> bridge asset uri + alt placeholder */
export function localizeImages(root: Element, o: PreviewOptions, assetUrl: (p: string) => string): number {
  let n = 0;
  for (const img of root.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    const abs = resolveLocalImage(src, o.docDir ?? "");
    img.classList.add("mditor-img");
    if (!img.getAttribute("alt")) img.setAttribute("alt", "");
    if (abs) {
      img.setAttribute("data-src-path", abs);
      img.setAttribute("src", assetUrl(abs));
    }
    // placeholder text for missing/broken images (FR-pv-01)
    img.setAttribute("data-placeholder", altTextOrPlaceholder(img.getAttribute("alt") ?? "", src));
    n++;
  }
  return n;
}

/**
 * §7.4.3: hover copy button on code blocks.
 *
 * R-17: the button text comes from injected `labels` (`preview.copyCode` /
 * `preview.copied`), never from a hard-coded string — the preview subtree cannot
 * import i18n (bundle rule, see PreviewLabels). The labels are read per call,
 * and the pipeline calls this once per *touched* block; combined with the label
 * fingerprint in `optionsKey`, a runtime language switch changes every block
 * key, the patch rebuilds the blocks, and the buttons are re-created with the
 * new dictionary without a page reload.
 *
 * The EN fallback strings match the i18n catalog's EN entries and cover the
 * same label-less caller shape as the metadata fallbacks above.
 */
const FALLBACK_COPY = "Copy";
const FALLBACK_COPIED = "Copied";
/**
 * How long the button shows its feedback label before reverting. 1200ms is the
 * value this file has shipped since §7.4.3 introduced the button: long enough
 * to read as confirmation, short enough to never look stuck. Exported so the
 * 复原 timing is asserted against this number rather than a second copy of it.
 */
export const COPY_FEEDBACK_MS = 1200;

export function decorateCodeBlocks(
  root: Element,
  copyText: (text: string) => Promise<void> | void,
  labels?: Pick<PreviewLabels, "copy" | "copied">,
): number {
  const copy = labels?.copy ?? FALLBACK_COPY;
  const copied = labels?.copied ?? FALLBACK_COPIED;
  let n = 0;
  for (const pre of root.querySelectorAll("pre.hljs")) {
    if (pre.querySelector(":scope > .mditor-copy")) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mditor-copy";
    btn.textContent = copy;
    btn.setAttribute("data-copy", "");
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const code = (pre.querySelector("code") ?? pre).textContent ?? "";
      void copyText(code);
      btn.textContent = copied;
      window.setTimeout(() => (btn.textContent = copy), COPY_FEEDBACK_MS);
    });
    pre.appendChild(btn);
    n++;
  }
  return n;
}

/**
 * F-06: wrap every table in `.table-scroll` and give each body cell its column name.
 *
 * Two DOM-only fixes, deliberately *not* done in `renderBlock()`:
 *
 * - The block cache is keyed by content, and `patchBlocks()` reuses a node while its
 *   `data-sig` matches. Markup baked into `b.html` would have to change that key (and
 *   re-render every table on the page) for a change that has nothing to do with the
 *   document text. `renderFullHtml()` and the export also stay untouched.
 * - `sanitize()` strips `style` (FR-pv-04), and `tests/m4-render.test.ts` pins that no
 *   table markup carries one — so the scroll box can only be styled from CSS.
 *
 * The scroll box replaces what the stylesheet used to do to the `<table>` itself;
 * `data-md-col` is what the <480px stacked rows print as the per-line label. A table
 * inside a table cell is left alone: its own cell already scrolls.
 */
export function decorateTables(root: Element): number {
  let n = 0;
  for (const table of root.querySelectorAll("table")) {
    const parent = table.parentElement;
    if (!parent) continue;
    if (parent.closest(".table-scroll")) continue; // nested table
    const wrap = document.createElement("div");
    wrap.className = "table-scroll";
    parent.insertBefore(wrap, table);
    wrap.appendChild(table);
    labelCells(table);
    n++;
  }
  return n;
}

/** Copy each header cell's text onto the body cells of the same column. */
function labelCells(table: Element): void {
  const head = table.querySelector("thead > tr");
  if (!head) return;
  const names = [...head.children].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim());
  if (!names.some((s) => s)) return;
  const body = table.querySelector("tbody") ?? table;
  for (const row of body.querySelectorAll(":scope > tr")) {
    if (row === head) continue;
    const cells = [...row.querySelectorAll(":scope > td")];
    cells.forEach((td, i) => {
      const name = names[i] ?? "";
      if (name) td.setAttribute("data-md-col", name);
    });
  }
}
