/**
 * F-09/F-19 platform chord spelling.
 *
 * The welcome page, the sidebar 开始 card and (from F-19) the menus print shortcuts, and
 * §5.6 asks for 「数字/快捷键按平台格式化」. This is the cache-first half of that rule:
 * `bridge().appInfo()` is the only honest source of the platform, but it is async, and a
 * hook that resolved it into state would schedule a re-render inside React 18's concurrent
 * render pass whenever a test rendered two surfaces in one act() — the same reason
 * `mobileMode.ts` caches before it subscribes.
 *
 * So the value is read synchronously out of a module cache that the shell primes once at
 * boot (`primeChordPlatform`), with the compile host as the pre-boot guess: `navigator`
 * platform strings are unreliable under jsdom (it reports `Win32` on every CI box), while
 * `process.platform` is exactly the OS the tests and the dev server run on.
 */
import { useEffect, useState } from "react";
import { bridge } from "../bridge/index.js";
import type { ChordPlatform } from "./welcomeLayout.js";

let _cached: ChordPlatform | null = null;

function guessFromHost(): ChordPlatform {
  // Vite strips `process` from the browser bundle, hence the guarded lookup.
  const proc = (globalThis as { process?: { platform?: string } }).process;
  return proc?.platform === "darwin" ? "macos" : "windows";
}

export function getCachedChordPlatform(): ChordPlatform {
  return _cached ?? guessFromHost();
}

/** Ask the bridge once; safe to call repeatedly (the answer is stable for the process). */
export async function resolveChordPlatform(): Promise<ChordPlatform> {
  if (_cached) return _cached;
  try {
    const info = await bridge().appInfo();
    _cached = info.platform === "darwin" || info.platform === "macos" ? "macos" : "windows";
  } catch {
    _cached = guessFromHost();
  }
  return _cached;
}

/** Test seam: pin the spelling without a bridge round-trip. `null` restores auto-detect. */
export function primeChordPlatform(p: ChordPlatform | null): void {
  _cached = p;
}

export function useChordPlatform(): ChordPlatform {
  const [platform, setPlatform] = useState<ChordPlatform>(getCachedChordPlatform);
  useEffect(() => {
    let alive = true;
    void resolveChordPlatform().then((p) => {
      if (alive) setPlatform(p);
    });
    return () => {
      alive = false;
    };
  }, []);
  return platform;
}
