/**
 * Sync scroll between editor and preview (design doc §6.3 / §7.4.2).
 *
 * Strategy: the rendered blocks give us *anchor pairs* — a source line maps to
 * a preview element offset, and CodeMirror gives us the exact document height
 * of that line (`heightAtLine`). Between two anchors we interpolate piecewise
 * linearly, which stays accurate for documents with wildly varying block
 * heights. With no usable anchors we degrade to a plain ratio mapping.
 *
 * A tiny timestamp mutex (`lockOwner`, 120 ms) breaks the feedback loop between
 * the two scroll containers; the driving side wins, the other side is a no-op.
 */
import { clamp } from "../util/async.js";

export interface Pair {
  x: number;
  y: number;
}

/** pure piecewise-linear mapping; clamps outside the anchor range */
export function interpolate(x: number, pairs: Pair[]): number | null {
  if (pairs.length === 0) return null;
  if (pairs.length === 1) return pairs[0]!.y;
  if (x <= pairs[0]!.x) return pairs[0]!.y;
  const last = pairs[pairs.length - 1]!;
  if (x >= last.x) return last.y;
  // binary search for the segment containing x
  let lo = 0;
  let hi = pairs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pairs[mid]!.x <= x) lo = mid;
    else hi = mid;
  }
  const a = pairs[lo]!;
  const b = pairs[hi]!;
  const dx = b.x - a.x;
  if (dx <= 0) return a.y;
  const t = (x - a.x) / dx;
  return a.y + t * (b.y - a.y);
}

/** ratio fallback (no anchors available / all zero-height) */
export function ratioMap(x: number, srcMax: number, dstMax: number): number {
  if (srcMax <= 0) return 0;
  return clamp(x, 0, srcMax) / srcMax * dstMax;
}

/** drop non-monotonic anchors so the piecewise map stays a function */
export function monotonePairs(pairs: Pair[]): Pair[] {
  const out: Pair[] = [];
  for (const p of pairs) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (out.length && (p.x <= out[out.length - 1]!.x || p.y < out[out.length - 1]!.y)) continue;
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// scroll mutex
// ---------------------------------------------------------------------------

export const LOCK_MS = 120;

export class ScrollLock {
  private owner: "editor" | "preview" | null = null;
  private at = 0;

  /** can `who` drive the other side right now? */
  acquire(who: "editor" | "preview", now: number): boolean {
    if (this.owner && this.owner !== who && now - this.at < LOCK_MS) return false;
    this.owner = who;
    this.at = now;
    return true;
  }

  heldBy(who: "editor" | "preview", now: number): boolean {
    return this.owner === who && now - this.at < LOCK_MS;
  }

  release(): void {
    this.owner = null;
    this.at = 0;
  }

  /** test hook */
  simulate(who: "editor" | "preview", at: number): void {
    this.owner = who;
    this.at = at;
  }
}

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------

export interface SyncTargets {
  /** editor scroller element (CodeMirror's `.cm-scroller`) */
  editor: HTMLElement;
  /** preview scroll container */
  preview: HTMLElement;
  /** document-space y of a 1-based line in the editor */
  heightAtLine: (line: number) => number;
  /** editor scrollable height (scrollHeight - clientHeight) */
  editorMax: () => number;
}

export interface SyncOptions {
  follow: boolean;
  now?: () => number;
}

export interface AnchorSource {
  /** 1-based start line of every rendered block, in doc order */
  startLines: number[];
  /** preview element for a start line (null when not mounted) */
  elementFor: (startLine: number) => HTMLElement | null;
}

/**
 * Compute the anchor pairs for the current layout. Kept as a free function so
 * the geometry rules are unit-testable with a stubbed editor.
 */
export function buildPairs(t: SyncTargets, src: AnchorSource): Pair[] {
  const pairs: Pair[] = [];
  for (const line of src.startLines) {
    const el = src.elementFor(line);
    if (!el) continue;
    const y = offsetInScroll(t.preview, el);
    if (!Number.isFinite(y)) continue;
    pairs.push({ x: t.heightAtLine(line), y });
  }
  return monotonePairs(pairs);
}

/**
 * Offset of `el` inside the scroll container's *content* space (0 == the very
 * top of the scrollable content, independent of the current scrollTop).
 */
export function offsetInScroll(container: HTMLElement, el: HTMLElement): number {
  const c = container.getBoundingClientRect();
  const e = el.getBoundingClientRect();
  return e.top - c.top + container.scrollTop;
}

export class SyncScroll {
  private pairs: Pair[] = [];
  private lock = new ScrollLock();
  private raf = 0;
  private targets: SyncTargets | null = null;
  private anchors: AnchorSource | null = null;
  private follow: boolean;
  private now: () => number;
  private lastAppliedPreview = -1;
  private lastAppliedEditor = -1;

  constructor(o: SyncOptions) {
    this.follow = o.follow;
    this.now = o.now ?? (() => performance.now());
  }

  setFollow(v: boolean): void {
    this.follow = v;
  }

  bind(targets: SyncTargets, anchors: AnchorSource): void {
    this.unbind();
    this.targets = targets;
    this.anchors = anchors;
    targets.editor.addEventListener("scroll", this.onEditorScroll, { passive: true });
    targets.preview.addEventListener("scroll", this.onPreviewScroll, { passive: true });
    this.refresh();
  }

  unbind(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.targets) {
      this.targets.editor.removeEventListener("scroll", this.onEditorScroll);
      this.targets.preview.removeEventListener("scroll", this.onPreviewScroll);
      this.targets = null;
    }
    this.anchors = null;
    this.pairs = []; // stale anchors must not be reported after teardown
    this.lock.release();
  }

  /** recompute anchor geometry after a render pass or a layout change */
  refresh(): void {
    if (!this.targets || !this.anchors) return;
    this.pairs = buildPairs(this.targets, this.anchors);
  }

  /** after a patch pass: feed the block start lines, then recompute */
  refreshWith(startLines: number[]): void {
    if (!this.anchors) return;
    this.anchors.startLines = startLines;
    this.refresh();
  }

  /** current anchor count (diagnostics / tests) */
  get anchorCount(): number {
    return this.pairs.length;
  }

  /** editor -> preview (FR-pv-01 "预览跟随") */
  private onEditorScroll = (): void => {
    const t = this.targets;
    if (!t || !this.follow) return;
    if (!this.lock.acquire("editor", this.now())) return;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const tt = this.targets;
      if (!tt) return;
      const src = tt.editor.scrollTop;
      const mapped = interpolate(src, this.pairs);
      const dst =
        mapped !== null
          ? mapped
          : ratioMap(src, tt.editorMax(), tt.preview.scrollHeight - tt.preview.clientHeight);
      const next = Math.round(dst);
      if (Math.abs(next - tt.preview.scrollTop) < 1) return; // <1px no-op
      this.lastAppliedPreview = next;
      tt.preview.scrollTop = next;
    });
  };

  /** preview -> editor (mirrored; active even when "follow" is off, because it
   *  keeps the caret context in view when the user scrolls the preview) */
  private onPreviewScroll = (): void => {
    const t = this.targets;
    if (!t) return;
    if (!this.lock.acquire("preview", this.now())) return;
    const src = t.preview.scrollTop;
    const flipped: Pair[] = this.pairs.map((p) => ({ x: p.y, y: p.x }));
    const mapped = interpolate(src, flipped);
    const dst =
      mapped !== null
        ? mapped
        : ratioMap(src, t.preview.scrollHeight - t.preview.clientHeight, t.editorMax());
    const next = Math.round(dst);
    if (Math.abs(next - t.editor.scrollTop) < 1) return;
    this.lastAppliedEditor = next;
    t.editor.scrollTop = next;
  };

  /** used by Go-to-Heading / outline click (§7.4.2) */
  scrollToAnchor(previewTop: number, editorTop: number): void {
    if (!this.targets) return;
    this.lock.acquire("preview", this.now());
    this.lastAppliedPreview = Math.round(previewTop);
    this.targets.preview.scrollTop = this.lastAppliedPreview;
    this.lock.acquire("editor", this.now());
    this.lastAppliedEditor = Math.round(editorTop);
    this.targets.editor.scrollTop = this.lastAppliedEditor;
  }

  debugLast(): { preview: number; editor: number } {
    return { preview: this.lastAppliedPreview, editor: this.lastAppliedEditor };
  }
}

// ---------------------------------------------------------------------------
// anchor jump requests (§7.4.2) — outline click / Go-to-Heading (M7) tell the
// mounted preview pane which `mdh-<n>` anchor to bring into view. A window
// event keeps the seam free of cross-module imports (the pane may be unmounted,
// in which case the request is simply dropped).
// ---------------------------------------------------------------------------

export const GOTO_ANCHOR_EVENT = "mditor:goto-anchor";

export interface GotoAnchorDetail {
  anchorId: string;
  /** editor-space top, when the caller knows it */
  editorTop?: number;
}

export function requestGotoAnchor(anchorId: string, editorTop?: number): void {
  window.dispatchEvent(new CustomEvent<GotoAnchorDetail>(GOTO_ANCHOR_EVENT, { detail: { anchorId, editorTop } }));
}

export function onGotoAnchor(handler: (d: GotoAnchorDetail) => void): () => void {
  const wrapped = (ev: Event) => handler((ev as CustomEvent<GotoAnchorDetail>).detail);
  window.addEventListener(GOTO_ANCHOR_EVENT, wrapped);
  return () => window.removeEventListener(GOTO_ANCHOR_EVENT, wrapped);
}
