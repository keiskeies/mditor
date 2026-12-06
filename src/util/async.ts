export interface Debounced<A extends unknown[]> {
  (...a: A): void;
  cancel(): void;
  flush(): void;
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;
  const wrapped = (...a: A) => {
    lastArgs = a;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const args = lastArgs!;
      lastArgs = null;
      fn(...args);
    }, ms);
  };
  return Object.assign(wrapped, {
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      lastArgs = null;
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        if (lastArgs) fn(...lastArgs);
        lastArgs = null;
      }
    },
  });
}

export function clamp(n: number, min: number, max: number): number {
  return n < min ? min : n > max ? max : n;
}

export function lruCache<V>(capacity: number): {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  has(key: string): boolean;
  clear(): void;
  size(): number;
} {
  const map = new Map<string, V>();
  return {
    get(key) {
      const v = map.get(key);
      if (v !== undefined) {
        map.delete(key);
        map.set(key, v);
      }
      return v;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > capacity) {
        const first = map.keys().next().value as string;
        map.delete(first);
      }
    },
    has: (key) => map.has(key),
    clear: () => map.clear(),
    size: () => map.size,
  };
}
