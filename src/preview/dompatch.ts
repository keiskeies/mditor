/**
 * Block-keyed DOM patching (design doc §7.4.1).
 *
 * The render pass produces a list of `{key, html}` blocks. Applying it never
 * rebuilds the whole document: we key-match against the existing children,
 * move/reuse nodes and only rewrite `innerHTML` for blocks whose key changed.
 * That keeps scroll position, image loads, KaTeX nodes and selection intact and
 * bounds the work to the dirty blocks (FR-pv-05 / Split ≤300ms P95).
 */
import type { RenderedBlock } from "./renderer.js";

export interface PatchStats {
  created: number;
  updated: number;
  reused: number;
  removed: number;
  moved: number;
  ms: number;
  /**
   * Block nodes this pass actually created or rewrote. Post-processing (image
   * url localization, code copy buttons) runs on *these* only — walking the whole
   * preview document after every keystroke would make the pass O(DOM) instead of
   * O(dirty), which is the whole point of §7.4.1 / FR-pv-05.
   */
  touched: HTMLElement[];
}

interface BlockEl extends HTMLElement {
  dataset: DOMStringMap;
}

function isBlockNode(n: Node): n is BlockEl {
  return n instanceof HTMLElement && n.dataset.blockKey !== undefined;
}

export function patchBlocks(root: HTMLElement, blocks: RenderedBlock[]): PatchStats {
  const t0 = performance.now();
  const stats: PatchStats = {
    created: 0,
    updated: 0,
    reused: 0,
    removed: 0,
    moved: 0,
    ms: 0,
    touched: [],
  };

  const want = blocks.filter((b) => b.html !== "");
  const wanted = new Set(want.map((b) => b.key));

  const old = new Map<string, BlockEl>();
  for (const child of [...root.childNodes]) {
    if (isBlockNode(child)) {
      const k = child.dataset.blockKey!;
      // a key that this pass does not want is stale — drop it here, so the
      // walk below never has to re-insert around a dying node (fewer moves)
      if (!wanted.has(k) || old.has(k)) {
        child.remove();
        stats.removed++;
      } else {
        old.set(k, child);
      }
    } else {
      root.removeChild(child); // stray node (text/comment) — drop it
    }
  }

  let cursor: Node | null = null; // node currently in position

  const advance = (): Node | null => (cursor ? cursor.nextSibling : root.firstChild);

  for (const b of want) {
    // Two cheap written signatures, so re-use costs no markup work:
    //
    //   data-sig  = DOM key (content hash + render options + occurrence) + the
    //               doc-wide heading anchor, which is injected *inside* the html.
    //               A change here is the only way the markup can differ, so it is
    //               the only reason to rewrite innerHTML (and the only reason to
    //               re-run image/copy-button post-processing).
    //   data-asig = data-sig + the block's own line range, i.e. everything the
    //               derived data-* attributes encode. Inserting a block above this
    //               one shifts its line numbers without touching its markup, so
    //               the attributes refresh while the node's children stay put.
    //
    // Result: a one-word edit in a 4000-block document rewrites one node, and the
    // remaining 3999 need a single attribute read each (§7.4.1 / FR-pv-05).
    const contentSig = b.key + "|" + (b.anchorId ?? "");
    const attrSig = contentSig + "|" + b.startLine + ":" + b.endLine;
    let el = old.get(b.key);
    const fresh = !el;
    // did this pass have to rewrite the derived attributes? (always for a new node)
    let attrsMoved = true;
    if (!el) {
      el = document.createElement("div");
      el.className = "preview-block";
      el.dataset.blockKey = b.key;
      el.dataset.sig = contentSig;
      el.dataset.asig = attrSig;
      el.innerHTML = b.html;
      stats.created++;
      stats.touched.push(el);
    } else {
      old.delete(b.key);
      const contentDirty = (el.dataset.sig ?? "") !== contentSig;
      attrsMoved = (el.dataset.asig ?? "") !== attrSig;
      if (contentDirty) {
        el.dataset.sig = contentSig;
        el.dataset.asig = attrSig;
        el.innerHTML = b.html;
        stats.updated++;
        stats.touched.push(el);
      } else if (attrsMoved) {
        el.dataset.asig = attrSig;
      }
      // the node kept its markup: identity, scroll anchoring, image loads and the
      // user's text selection all survive untouched
      if (!contentDirty) stats.reused++;
    }
    // derived attributes follow the (possibly new) line range; they are written
    // only when something they encode actually moved (always for a new node), so
    // a clean document costs zero attribute writes per node
    if (attrsMoved) {
      if (b.anchorId) el.dataset.anchor = b.anchorId;
      el.dataset.startLine = String(b.startLine);
      el.dataset.endLine = String(b.endLine);
      el.dataset.type = b.type;
      if (b.headingLevel) el.dataset.level = String(b.headingLevel);
      if (b.hasTask) el.dataset.task = "1";
    }

    const next = advance();
    if (next === el) {
      cursor = el; // already in position
    } else {
      if (next === null) root.appendChild(el);
      else root.insertBefore(el, next);
      if (!fresh) stats.moved++;
      cursor = el;
    }
  }

  // keys the pass wanted but did not reach cannot exist (every wanted key is
  // visited above), so `old` is empty here; kept as a safety net.
  for (const leftover of old.values()) {
    leftover.remove();
    stats.removed++;
  }

  stats.ms = performance.now() - t0;
  return stats;
}

/** find the block element that contains a source line (1-based) */
export function blockAtLine(root: HTMLElement, line: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const child of root.children) {
    if (!isBlockNode(child)) continue;
    const s = Number(child.dataset.startLine);
    const e = Number(child.dataset.endLine);
    if (!Number.isFinite(s)) continue;
    if (s <= line && line <= (Number.isFinite(e) ? e : s)) return child;
    if (s > line) break;
    best = child; // last block before the line — keeps the anchor monotonic
  }
  return best;
}
