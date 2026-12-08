/**
 * Split-mode render pipeline (design doc §6.3 / §7.4.1, FR-pv-05).
 *
 * doc change -> 120 ms debounce -> streaming render (8 ms frame budget per
 * batch) -> block-keyed DOM patch -> outline publish.
 *
 * One pipeline instance drives both the preview DOM and the outline store, so
 * they can never disagree (§7.4.2 "single source of truth"). The preview pane
 * may be unmounted (source mode); the pipeline then keeps the outline fresh and
 * skips the DOM work.
 */
import {
  RenderCursor,
  localizeImages,
  decorateCodeBlocks,
  decorateTables,
  type PreviewLabels,
  type PreviewOptions,
  type RenderedBlock,
} from "./renderer.js";
import { patchBlocks, type PatchStats } from "./dompatch.js";
import { useOutline } from "../app/stores.js";
import { bridge } from "../bridge/index.js";

export type { PreviewLabels, PreviewOptions };

export const DEBOUNCE_MS = 120;
export const FRAME_BUDGET_MS = 8;
/** §6.3: docs above 2 MB render only the visible window ±2 screens */
export const VIRTUAL_THRESHOLD_CHARS = 2_000_000;

export interface PipelineStats {
  /** wall time of the whole pass (render + patch) */
  ms: number;
  rendered: number;
  cached: number;
  blocks: number;
  /** raf slices the pass needed (>1 = the 8 ms budget kicked in) */
  slices: number;
  patch?: PatchStats;
}

export interface PipelineHooks {
  onPatch?(stats: PipelineStats): void;
}

/** px per hidden source line for the virtual spacer height */
export interface VirtualWindow {
  fromLine: number;
  toLine: number;
  lineHeightPx?: number;
}

interface Pending {
  opts: PreviewOptions;
  cursor: RenderCursor;
  collected: RenderedBlock[];
  rendered: number;
  cached: number;
  t0: number;
  slices: number;
}

export class PreviewPipeline {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private raf = 0;
  private pending: Pending | null = null;
  private root: HTMLElement | null = null;
  private hooks: PipelineHooks = {};
  private docDir = "";
  private window: VirtualWindow | null = null;
  private _stats: PipelineStats = { ms: 0, rendered: 0, cached: 0, blocks: 0, slices: 0 };

  /** install hooks; returns an unsubscribe for the *previous* hooks */
  setHooks(h: PipelineHooks): () => void {
    const prev = this.hooks;
    this.hooks = h;
    return () => {
      if (this.hooks === h) this.hooks = prev;
    };
  }

  /** container the preview blocks are patched into (null = pane not mounted) */
  attachRoot(el: HTMLElement | null, docDir = ""): void {
    this.root = el;
    this.docDir = docDir;
    if (el && this.pending) this.patch(this.pending.collected, this.pending.opts);
  }

  detachRoot(): void {
    this.root = null;
  }

  get stats(): PipelineStats {
    return this._stats;
  }

  get mounted(): boolean {
    return this.root !== null;
  }

  /** limit rendering to a line window (virtual blocks, §6.3) */
  setVisibleWindow(w: VirtualWindow | null): void {
    this.window = w;
  }

  /** the installed window, or null = every block is rendered (§6.3, §7.5) */
  get visibleWindow(): VirtualWindow | null {
    return this.window;
  }

  /** immediate full render — active doc / options changed */
  render(text: string, opts: PreviewOptions): void {
    this.cancel();
    this.begin(text, opts);
    this.drainSync();
  }

  /** doc edit: coalesce keystrokes, then render in frame-budget slices */
  schedule(text: string, opts: PreviewOptions): void {
    this.cancelTimer();
    this.cancelRaf();
    this.pending = null;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.begin(text, opts);
      if (typeof requestAnimationFrame === "function") this.raf = requestAnimationFrame(this.slice);
      else this.drainSync();
    }, DEBOUNCE_MS);
  }

  /** deterministic path (tests + environments without raf) */
  drainSync(): void {
    if (!this.pending) return;
    for (;;) {
      const done = this.consume(Number.POSITIVE_INFINITY);
      if (done) break;
    }
    this.finish();
  }

  /** true when a debounced/sliced pass is in flight (used by tests + bench) */
  get busy(): boolean {
    return this.timer !== null || this.raf !== 0 || this.pending !== null;
  }

  private begin(text: string, opts: PreviewOptions): void {
    const win =
      this.window && text.length > VIRTUAL_THRESHOLD_CHARS
        ? { fromLine: this.window.fromLine, toLine: this.window.toLine, lineHeightPx: this.window.lineHeightPx ?? 22 }
        : undefined;
    this.pending = {
      opts,
      cursor: new RenderCursor(text, opts, win),
      collected: [],
      rendered: 0,
      cached: 0,
      t0: nowMs(),
      slices: 0,
    };
  }

  /** consume blocks for up to `budgetMs`; true = stream exhausted */
  private consume(budgetMs: number): boolean {
    const p = this.pending;
    if (!p) return true;
    const t0 = nowMs();
    for (;;) {
      const b = p.cursor.next();
      if (b === null) return true;
      p.collected.push(b);
      if (p.cursor.lastCached) p.cached++;
      else p.rendered++;
      if (nowMs() - t0 >= budgetMs) return false;
    }
  }

  private slice = (): void => {
    this.raf = 0;
    const p = this.pending;
    if (!p) return;
    p.slices++;
    const done = this.consume(FRAME_BUDGET_MS);
    // progressive patch so long docs stay responsive mid-pass
    if (this.root && p.collected.length) this.patch(p.collected, p.opts);
    if (done) this.finish();
    else this.raf = requestAnimationFrame(this.slice);
  };

  private patch(blocks: RenderedBlock[], opts: PreviewOptions): PatchStats | undefined {
    if (!this.root) return undefined;
    const stats = patchBlocks(this.root, blocks);
    // Post-processing runs per *touched* block only. These functions query
    // within their argument, so handing them the block wrapper scopes the work
    // to exactly the nodes this pass created or rewrote — a 4000-block document
    // with one dirty block must not walk 4000 blocks (§7.4.1 / FR-pv-05).
    const o = { ...opts, docDir: this.docDir || opts.docDir };
    for (const el of stats.touched) {
      localizeImages(el, o, (p) => bridge().assetUrl(p));
      // R-17: labels ride the options object so the copy button is painted in the
      // UI language; a label change re-keys every block, so "touched" covers the
      // whole document exactly on a language switch.
      decorateCodeBlocks(el, (text) => void bridge().copyText(text), opts.labels);
      decorateTables(el);
    }
    return stats;
  }

  private finish(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const patchStats = this.patch(p.collected, p.opts);
    useOutline.getState().setOutline(p.cursor.outline);
    const stats: PipelineStats = {
      ms: nowMs() - p.t0,
      rendered: p.rendered,
      cached: p.cached,
      blocks: p.collected.length,
      slices: p.slices,
      patch: patchStats,
    };
    this._stats = stats;
    this.hooks.onPatch?.(stats);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private cancelRaf(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  cancel(): void {
    this.cancelTimer();
    this.cancelRaf();
    this.pending = null;
  }

  /** clear outline + DOM (tab closed / no active doc) */
  reset(): void {
    this.cancel();
    useOutline.getState().clear();
    if (this.root) this.root.replaceChildren();
  }
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** module-level singleton — exactly one doc is "active" at a time */
export const previewPipeline = new PreviewPipeline();

/** timing helper for the perf bench (§7.5) */
export function measure<T>(fn: () => T): { value: T; ms: number } {
  const t0 = nowMs();
  const value = fn();
  return { value, ms: nowMs() - t0 };
}
