/**
 * Outline (design doc §7.4.2): the heading list is derived from the *same* block
 * stream the preview renders, and heading anchors `mdh-<n>` are assigned here —
 * so the outline, Go-to-Heading (M7) and sync-scroll all agree on identity.
 */
import { findFrontmatter, splitBlocks } from "../../preview/blocks.js";

export interface Heading {
  level: number;
  /** plain text, markdown markers removed */
  text: string;
  /** 1-based source line */
  line: number;
  /** preview anchor id, shared with the renderer */
  anchorId: string;
}

const ATX = /^( {0,3})(#{1,6})\s+(.*?)\s*#*\s*$/;

/** strip inline markdown so the outline / palette shows readable labels */
export function stripMd(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // reference-style: [text][label], the shortcut form [label][] and the
    // collapsed form all read as their text
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/[*_](?=\S)([^*_]*?)(?<=\S)[*_]/g, "$1")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** heading info for a heading block's source (atx or setext) */
export function headingInfo(src: string): { level: number; text: string } | null {
  const lines = src.split("\n");
  const first = lines[0] ?? "";
  const m = ATX.exec(first);
  if (m) return { level: m[2]!.length, text: stripMd(m[3]!) };
  const underline = lines[1] ?? "";
  if (first.trim() && /^ {0,3}=+\s*$/.test(underline)) return { level: 1, text: stripMd(first.trim()) };
  if (first.trim() && /^ {0,3}-+\s*$/.test(underline)) return { level: 2, text: stripMd(first.trim()) };
  return null;
}

/** outline + anchors for a document, in document order */
export function extractOutline(text: string): Heading[] {
  // Double insurance (R-04): splitBlocks already classifies a closed top
  // frontmatter block as `frontmatter`, which the heading filter below drops.
  // This line-range skip covers any stream where those lines still look like
  // headings — e.g. a `title: x` + `---` pair misread as setext — so metadata
  // can never leak into the outline, the source of truth for anchors (§7.4.2).
  const fm = findFrontmatter(text);
  const heads = outlineFromBlocks(splitBlocks(text));
  return fm ? heads.filter((h) => h.line > fm.endLine + 1) : heads;
}

/**
 * Outline from an already-split block stream — the renderer and the outline
 * panel consume the *same* stream, so anchor ids always agree (§7.4.2).
 */
export function outlineFromBlocks(
  blocks: readonly { type: string; src: string; startLine: number }[],
): Heading[] {
  const out: Heading[] = [];
  let ordinal = 0;
  for (const b of blocks) {
    if (b.type !== "heading") continue;
    const info = headingInfo(b.src) ?? { level: 1, text: stripMd(b.src) };
    out.push({ level: info.level, text: info.text || "(untitled)", line: b.startLine, anchorId: `mdh-${ordinal++}` });
  }
  return out;
}

export interface OutlineNode extends Heading {
  children: OutlineNode[];
}

/**
 * nest a flat heading list into a tree (level skips are tolerated)
 *
 * `readonly` because the nesting never mutates the list — each heading is copied
 * into a fresh node — and the readers that already hold a readonly list (the
 * status-bar breadcrumb, FR-nav-02) must not have to copy it to ask a question.
 * The sibling `headingAtLine` has taken a readonly list for the same reason.
 */
export function buildOutlineTree(list: readonly Heading[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const h of list) {
    const node: OutlineNode = { ...h, children: [] };
    while (stack.length && stack[stack.length - 1]!.level >= h.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

/** find the heading at or before a source line — highlights the active item */
export function headingAtLine(list: readonly Heading[], line: number): Heading | null {
  let best: Heading | null = null;
  for (const h of list) {
    if (h.line <= line) best = h;
    else break;
  }
  return best;
}
