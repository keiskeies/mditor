/**
 * F-16 test harness: a controllable OS appearance.
 *
 * jsdom has no `matchMedia` at all, so every mode below installs its own fake — including
 * "no support", which is what an unshimmed jsdom would otherwise model by accident while the
 * test claims to check something else. Shared by `p2-theme-system-contract.test.ts` (the pure
 * resolver) and `p2-theme-system-dom.test.tsx` (the mounted shell), which must exercise the
 * same three host shapes.
 */

type Listener = (e: MediaQueryListEvent) => void;

export interface FakeOs {
  /** flip the OS and notify, the way the platform does */
  set(dark: boolean): void;
  /** how many `change` listeners are still attached */
  listeners(): number;
  restore(): void;
}

export interface FakeOsMode {
  dark?: boolean;
  unsupported?: "none" | "unknown-query" | "no-addEventListener";
}

export function installFakeOs(opts: FakeOsMode): FakeOs {
  const original = window.matchMedia;
  const listeners = new Set<Listener>();
  let dark = opts.dark ?? true;
  const media = opts.unsupported === "unknown-query" ? "(max-width: 1px)" : "(prefers-color-scheme: dark)";
  const fake = ((q: string) => {
    const mq = {
      matches: media === "(prefers-color-scheme: dark)" ? dark : false,
      media,
      onchange: null,
      addEventListener: (_t: string, cb: Listener) => listeners.add(cb),
      removeEventListener: (_t: string, cb: Listener) => listeners.delete(cb),
      addListener: (cb: Listener) => listeners.add(cb),
      removeListener: (cb: Listener) => listeners.delete(cb),
      dispatchEvent: () => true,
    };
    if (opts.unsupported === "no-addEventListener") {
      delete (mq as Partial<MediaQueryList>).addEventListener;
      delete (mq as Partial<MediaQueryList>).removeEventListener;
    }
    return mq as MediaQueryList;
  }) as (q: string) => MediaQueryList;
  if (opts.unsupported === "none") delete (window as { matchMedia?: unknown }).matchMedia;
  else window.matchMedia = fake as unknown as Window["matchMedia"];
  return {
    set(next: boolean) {
      if (opts.unsupported) throw new Error("installFakeOs: cannot flip an unsupported host");
      dark = next;
      const e = { matches: next, media } as MediaQueryListEvent;
      for (const cb of Array.from(listeners)) cb(e);
    },
    listeners: () => listeners.size,
    restore() {
      if (original) window.matchMedia = original;
      else delete (window as { matchMedia?: unknown }).matchMedia;
    },
  };
}
