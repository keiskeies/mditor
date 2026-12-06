/**
 * Block render cache (design doc §7.4.1): hash -> rendered html.
 * LRU(400) so scrolling through a large doc keeps the hot blocks and the
 * one-word-edit path (FR-pv-05) hits the cache for every other block.
 */
import type { BlockType } from "./blocks.js";

export interface CachedBlock {
  html: string;
  type: BlockType;
  headingLevel?: number;
  hasTask?: boolean;
}

export const CACHE_LIMIT = 400;
/**
 * Upper bound for the adaptive capacity (§7.4.1): an entry holds the rendered
 * html of one block, so the *whole* document's markup can be held — that is
 * what makes FR-pv-05 (one-word edit re-renders one block) true for large docs.
 * 400 is only the floor; without growth a 4000-block doc would evict its own
 * blocks during the very pass that renders them and re-render thousands of them
 * on the next keystroke.
 */
export const CACHE_MAX = 4000;

export class BlockCache<V = CachedBlock> {
  private map = new Map<string, V>();

  constructor(private capacity: number = CACHE_LIMIT) {}

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const first = this.map.keys().next().value as string;
      this.map.delete(first);
    }
  }

  /**
   * grow (never shrink) the capacity so a document's own blocks all fit, up to
   * CACHE_MAX. Called at the start of a render pass with the block count.
   */
  ensureCapacity(want: number): void {
    if (want <= this.capacity) return;
    this.capacity = Math.min(Math.max(want, this.capacity), CACHE_MAX);
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }

  capacityValue(): number {
    return this.capacity;
  }
}

/** module-level instance used by the live preview pipeline */
export const blockCache = new BlockCache();
