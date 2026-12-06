/**
 * UTF-16 ↔ Unicode-char column helpers.
 *
 * Two coordinate systems meet in search: the Rust scanner counts *chars*
 * (Unicode scalar values — Appendix C pins `col` as a char column) while
 * CodeMirror positions and JS string indices are UTF-16 code units. For BMP
 * text they are identical; for emoji/astral pairs they differ. These helpers
 * are the single translation point, pinned by tests.
 */

/** Number of code points in `s`, optionally limited to a UTF-16 range. */
export function charLength(s: string, utf16End = s.length): number {
  let n = 0;
  for (let i = 0; i < utf16End; ) {
    const c = s.codePointAt(i)!;
    i += c > 0xffff ? 2 : 1;
    n++;
  }
  return n;
}

/** UTF-16 index of the `charIdx`-th code point (clamped to s.length). */
export function charToUtf16(s: string, charIdx: number): number {
  if (charIdx <= 0) return 0;
  let n = 0;
  for (let i = 0; i < s.length; ) {
    if (n === charIdx) return i;
    const c = s.codePointAt(i)!;
    i += c > 0xffff ? 2 : 1;
    n++;
  }
  return s.length;
}

/** Char index of the `utf16Idx`-th code unit (clamped). */
export function utf16ToChar(s: string, utf16Idx: number): number {
  const end = Math.min(utf16Idx, s.length);
  return charLength(s, end);
}

/** `s.slice(a, b)` in *char* space (used for preview windows). */
export function sliceChars(s: string, a: number, b: number): string {
  return s.slice(charToUtf16(s, a), charToUtf16(s, b));
}
