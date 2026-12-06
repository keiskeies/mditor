/**
 * Block segmentation + render cache keys (design doc §7.4.1).
 *
 * The doc is split into *block-level units* by a cheap line scanner (no parse
 * tree needed): heading / paragraph / list (whole list = one block) / fenced
 * code / table / blockquote / html block / hr / math block / footnote def.
 * Each block carries its line range + source hash so the renderer can reuse
 * cached HTML (FR-pv-05: change one word in a 50k-word doc -> one block dirty).
 */

export type BlockType =
  | "heading"
  | "paragraph"
  | "list"
  | "code"
  | "table"
  | "quote"
  | "html"
  | "hr"
  | "math"
  | "fndef"
  | "blank";

export interface Block {
  /** 1-based, inclusive */
  startLine: number;
  /** 1-based, inclusive */
  endLine: number;
  type: BlockType;
  src: string;
  hash: string;
}

const RE_HEADING = /^ {0,3}#{1,6}(\s|$)/;
const RE_SETCHE_HEAD = /^ {0,3}(=+|-+)\s*$/; // setext underline (checked with prev line)
const RE_FENCE = /^ {0,3}(```+|~~~+)/;
const RE_HR = /^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const RE_LIST = /^ {0,3}([-*+]|\d{1,9}[.)])(\s+|$)/;
const RE_QUOTE = /^ {0,3}>/;
const RE_TABLE_SEP = /^ {0,3}\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/;
const RE_HTML_OPEN = /^ {0,3}<(?:[/!?a-zA-Z])/;
const RE_MATH_BLOCK = /^ {0,3}\$\$/;
// `$$x$$` opens *and* closes on the same line. `$$` alone does not match (it
// needs two `$$` markers on one line), so multi-line blocks still take the
// line-scanning path below.
const RE_MATH_ONE_LINE = /^ {0,3}\$\$.*\$\$/;
const RE_FDEF = /^ {0,3}\[\^[^\]]+\]:/;
const RE_TASK = /^ {0,3}([-*+]|\d{1,9}[.)])\s+\[[ xX]\]/;

/** fnv-1a 32bit, base36 — stable enough for content-addressed block caching */
export function hashSrc(src: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ":" + src.length.toString(36);
}

function isBlank(l: string): boolean {
  return l.trim() === "";
}

/** split doc (LF-normalized) into blocks; every char belongs to exactly one block */
export function splitBlocks(text: string): Block[] {
  if (text === "") return [];
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let i = 0;

  const push = (start: number, end: number, type: BlockType): void => {
    const src = lines.slice(start, end + 1).join("\n");
    blocks.push({ startLine: start + 1, endLine: end + 1, type, src, hash: hashSrc(src) });
  };

  while (i < lines.length) {
    const line = lines[i]!;

    if (isBlank(line)) {
      let j = i;
      while (j < lines.length && isBlank(lines[j]!)) j++;
      push(i, j - 1, "blank");
      i = j;
      continue;
    }

    // fenced code: consume until matching closing fence
    const fence = RE_FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const ch = marker[0];
      const minLen = marker.length;
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const m = RE_FENCE.exec(lines[j]!);
        if (m && m[1]![0] === ch && m[1]!.length >= minLen && lines[j]!.slice(m[0].length).trim() === "") {
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (!closed) j = Math.min(j, lines.length);
      push(i, Math.max(i, j - 1), "code");
      i = j;
      continue;
    }

    if (RE_MATH_BLOCK.test(line)) {
      // `$$x$$` on one line: the closing marker sits on the *opening* line. The
      // scan below starts at i+1 and never looks at line i again, so an
      // apparently unclosed block ran to end-of-document and swallowed every
      // block after it (footnotes, the tail paragraph, images). Found in the
      // packaged exe at §4.9's own smoke fixture; the jsdom suite missed it.
      // An genuinely *unclosed* `$$` still runs to EOF, like an unclosed fence.
      if (RE_MATH_ONE_LINE.test(line)) {
        push(i, i, "math");
        i++;
        continue;
      }
      let j = i + 1;
      while (j < lines.length && !RE_MATH_BLOCK.test(lines[j]!)) j++;
      if (j < lines.length) j++;
      push(i, Math.min(j, lines.length) - 1, "math");
      i = j;
      continue;
    }

    if (RE_FDEF.test(line)) {
      // footnote definition + its continuation lines (indented)
      let j = i + 1;
      while (j < lines.length && !isBlank(lines[j]!) && /^ {4}/.test(lines[j]!)) j++;
      push(i, j - 1, "fndef");
      i = j;
      continue;
    }

    if (RE_HR.test(line)) {
      push(i, i, "hr");
      i++;
      continue;
    }

    if (RE_HEADING.test(line)) {
      push(i, i, "heading");
      i++;
      continue;
    }

    if (RE_QUOTE.test(line)) {
      let j = i + 1;
      while (j < lines.length && (RE_QUOTE.test(lines[j]!) || (!isBlank(lines[j]!) && RE_QUOTE.test(lines[j - 1]!)))) j++;
      push(i, j - 1, "quote");
      i = j;
      continue;
    }

    if (RE_LIST.test(line)) {
      let j = i + 1;
      let blankRun = 0;
      while (j < lines.length) {
        const l = lines[j]!;
        if (isBlank(l)) {
          // loose list: keep going only when the next line continues the list
          if (j + 1 < lines.length && (RE_LIST.test(lines[j + 1]!) || /^ {2,}\S/.test(lines[j + 1]!))) {
            blankRun = 0;
            j++;
            continue;
          }
          break;
        }
        if (RE_LIST.test(l) || /^ {2,}\S/.test(l) || RE_TASK.test(l)) {
          blankRun = 0;
          j++;
          continue;
        }
        // lazy continuation of a list paragraph
        if (blankRun === 0 && !RE_HEADING.test(l) && !RE_FENCE.test(l) && !RE_HR.test(l)) {
          j++;
          continue;
        }
        break;
      }
      push(i, j - 1, "list");
      i = j;
      continue;
    }

    // table: header line containing | followed by a separator line
    if (line.includes("|") && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1]!)) {
      let j = i + 1;
      while (j < lines.length && lines[j]!.includes("|") && !isBlank(lines[j]!)) j++;
      push(i, j - 1, "table");
      i = j;
      continue;
    }

    if (RE_HTML_OPEN.test(line)) {
      let j = i + 1;
      while (j < lines.length && !isBlank(lines[j]!)) j++;
      push(i, j - 1, "html");
      i = j;
      continue;
    }

    // paragraph: until blank line or a line that starts a new block. A line
    // that is a setext underline promotes the whole paragraph to a heading.
    {
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j]!;
        if (isBlank(l)) break;
        if (RE_SETCHE_HEAD.test(l)) {
          push(i, j, "heading");
          i = j + 1;
          j = -1;
          break;
        }
        if (
          RE_HEADING.test(l) ||
          RE_FENCE.test(l) ||
          RE_HR.test(l) ||
          RE_QUOTE.test(l) ||
          RE_LIST.test(l) ||
          RE_MATH_BLOCK.test(l) ||
          RE_FDEF.test(l) ||
          (l.includes("|") && j + 1 < lines.length && RE_TABLE_SEP.test(lines[j + 1]!))
        )
          break;
        j++;
      }
      if (j === -1) continue;
      push(i, j - 1, "paragraph");
      i = j;
      continue;
    }
  }

  return blocks;
}

/** true when a block's rendering could be reused for the same source */
export function sameBlockContent(a: Block, b: Block): boolean {
  return a.type === b.type && a.hash === b.hash;
}
