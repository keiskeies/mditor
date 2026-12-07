/**
 * WCAG 2.2 relative-luminance contrast (§5.3, 附录 A, §6.1 "对比度").
 *
 * The audit in §3.2 (F-04) was done by measuring the running app, which is the only
 * way to catch a *composition* problem — but every one of those failures was already
 * predictable from the token table alone. This module makes the token table itself the
 * thing under test so a palette change fails CI instead of shipping.
 *
 * Pure and dependency-free on purpose: vitest asserts the thresholds from this single
 * source of truth (`tests/p0-contrast.test.ts` for the token table, and
 * `tests/p1-focus-paint.e2e.test.ts` re-uses `contrastOf` / `AA_LARGE` for the ring
 * against its real backdrop). The header used to name `scripts/contrast-check.mjs` as a
 * second CI runner; that file has never existed in any commit — the claim predated the
 * script it described, which is the same defect class this repo keeps having to catch.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** `#rgb` / `#rrggbb`, with or without surrounding space. `null` for anything else
 *  (rgba(), color-mix(), var() …) so callers can skip non-flat colours explicitly. */
export function parseHex(value: string | null | undefined): Rgb | null {
  if (!value) return null;
  const v = value.trim();
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v);
  if (!m) return null;
  const hex = m[1]!;
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

/** WCAG's linearisation: sRGB channel (0..1) → light contribution. */
export function linearize(channel8bit: number): number {
  const c = channel8bit / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(color: Rgb): number {
  return (
    0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b)
  );
}

/** 1 (identical) .. 21 (black on white). Order-insensitive, as WCAG defines it. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Same, but returns `null` when either side is not a flat hex. */
export function contrastOf(a: string | null | undefined, b: string | null | undefined): number | null {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return ca && cb ? contrastRatio(ca, cb) : null;
}

/** WCAG 2.2 SC 1.4.3 thresholds. "Large" is ≥18pt, or ≥14pt bold. */
export function passesAA(ratio: number, large = false): boolean {
  return ratio >= (large ? 3 : 4.5);
}

export const AA_NORMAL = 4.5;
export const AA_LARGE = 3;

/** Round for stable assertion messages without hiding a real failure. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Pull `--token: value;` pairs out of a stylesheet. Comments go first so a token
 * named in prose cannot be read as a value, and only flat declarations survive.
 */
export function tokensFromCss(css: string): Map<string, string> {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[a-z][a-z0-9-]*)\s*:\s*([^;]+);/g)) {
    out.set(m[1]!, m[2]!.trim());
  }
  return out;
}

/** `tokens.getPair()` style helper: contrast between two named tokens. */
export function contrastBetween(tokens: Map<string, string>, fg: string, bg: string): number | null {
  return contrastOf(tokens.get(fg), tokens.get(bg));
}
