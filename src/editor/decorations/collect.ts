/**
 * The single pass that turns a markdown syntax tree into §6.4's decoration
 * descriptors for one range. Kept free of CodeMirror view types so it can be
 * unit-tested per element kind (§9 M5 gate: 「每元素类型装饰单测」).
 *
 * Perf contract (§6.4 红线): only the walked range is visited, and the caller
 * grows the viewport by ±50 lines (`VIEWPORT_BUFFER_LINES`).
 */
import { syntaxTree } from "@codemirror/language";
import type { Tree } from "@lezer/common";
import type { EditorState } from "@codemirror/state";
import type { LiveContext, DecoSpec } from "./spec.js";
import { HEADING_NODES, decorateHeading } from "./heading.js";
import { INLINE_MARK_NODES, decorateInline } from "./marks.js";
import { decorateLink } from "./links.js";
import { decorateImage } from "./images.js";
import { decorateTask } from "./tasks.js";
import { decorateTable, decorateTableDelimiter } from "./tables.js";
import { decorateQuote, decorateListItem, decorateFence, decorateRule, decorateHtml, decorateFrontmatter, frontmatterRange } from "./blocks.js";
import { markerSpec } from "./spec.js";

export const VIEWPORT_BUFFER_LINES = 50;

/** grow a viewport range to whole lines plus a ± line buffer (§6.4) */
export function liveRange(state: EditorState, from: number, to: number, bufferLines = VIEWPORT_BUFFER_LINES) {
  const doc = state.doc;
  const first = doc.lineAt(Math.min(from, doc.length)).number;
  const last = doc.lineAt(Math.min(to, doc.length)).number;
  const startLine = Math.max(1, first - bufferLines);
  const endLine = Math.min(doc.lines, last + bufferLines);
  return { from: doc.line(startLine).from, to: doc.line(endLine).to };
}

export function collectLiveDecorations(ctx: LiveContext, tree: Tree = syntaxTree(ctx.state)): DecoSpec[] {
  const out: DecoSpec[] = [];
  // R-04 pre-pass: frontmatter is not a lezer node (the parser reads the opener
  // as HorizontalRule and the body as markup-bearing paragraphs), so it is found
  // by document scan — the same `findFrontmatter` rule the preview uses, so the
  // two views can never disagree about where the block is. Cost: the scan stops
  // at the closing fence; docs whose first line is not `---` exit immediately,
  // and a frontmatter-less doc starting with a bare `---` pays one anchored
  // regex per line — the same order the preview's block split already pays.
  const fm = frontmatterRange(ctx);
  if (fm) decorateFrontmatter(ctx, fm, out);
  const fmFrom = fm ? ctx.state.doc.line(fm.startLine + 1).from : -1;
  const fmTo = fm ? ctx.state.doc.line(fm.endLine + 1).to : -1;
  tree.iterate({
    from: ctx.from,
    to: ctx.to,
    enter: (node) => {
      const n = node.node;
      // Inside the frontmatter range the tree is fiction: no `hr` fade (which
      // would *hide* the opening fence), no setext promotion, no emphasis marks
      // in YAML values. The pre-pass owns those lines; skip any node fully
      // contained in the range without descending.
      if (fm && n.from >= fmFrom && n.to <= fmTo) return false;
      switch (node.name) {
        // fenced code and raw HTML are not markdown inside: decorate the block and
        // stop descending (bounds the work and keeps code text untouched).
        // NOTE: this parser calls the fence node `FencedCode` (probed); the
        // `*CodeBlock` spellings are kept as defensive aliases.
        case "FencedCode":
        case "FencedCodeBlock":
        case "IndentedCode":
        case "IndentedCodeBlock":
          decorateFence(n, ctx, out);
          return false;
        case "HTMLBlock":
        case "HTMLTag":
          decorateHtml(n, ctx, out);
          return false;
        // leaf marks whose parent does not directly contain them (probe: the
        // second `>` of a quote lives inside the lazy-continuation Paragraph;
        // pipes live inside TableHeader/TableRow)
        case "QuoteMark":
          markerSpec(ctx, n.from, n.to, "md-live-mark", out);
          return true;
        case "TableDelimiter":
          decorateTableDelimiter(n, ctx, out);
          return true;
        default:
          break;
      }
      if (HEADING_NODES.has(node.name)) decorateHeading(n, ctx, out);
      else if (INLINE_MARK_NODES.has(node.name)) decorateInline(n, ctx, out);
      else
        switch (node.name) {
          case "Link":
            decorateLink(n, ctx, out);
            break;
          case "Image":
            decorateImage(n, ctx, out);
            break;
          case "Task":
            decorateTask(n, ctx, out);
            break;
          case "Table":
            decorateTable(n, ctx, out);
            break;
          case "Blockquote":
            decorateQuote(n, ctx, out);
            break;
          case "ListItem":
            decorateListItem(n, ctx, out);
            break;
          case "HorizontalRule":
            decorateRule(n, ctx, out);
            break;
          default:
            break;
        }
      return undefined;
    },
  });
  return out;
}
