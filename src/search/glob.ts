/**
 * Glob matching for workspace search include/exclude filters (FR-search-04).
 * Mirrors the Rust `globset` usage in src-tauri/src/commands/search.rs:
 *  - patterns are separated by spaces, commas, tabs or newlines;
 *  - a pattern matches either the workspace-relative path or the basename, so
 *    `*.md` and `docs/*.md` both behave the way users expect;
 *  - `**` crosses directories, `*` and `?` do not cross `/`;
 *  - invalid patterns are skipped rather than failing the whole search.
 *
 * Also exposes the Unicode whole-word boundary rule used by the in-doc engine
 * so both engines stay provably in sync (tests assert identical decisions).
 */
import { boundaryOk, escapeRegExp, isWordChar } from "./matchAll.js";

export { boundaryOk, isWordChar };

export function splitGlobs(raw: string): string[] {
  // split on whitespace/commas, but NOT inside braces: `*.{md,txt}` is one
  // pattern (parity with Rust `split_globs`)
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (const c of raw) {
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s,]/.test(c)) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

export interface CompiledGlob {
  re: RegExp;
  source: string;
}

/** Compile one glob; null when the pattern is unusable. */
export function compileGlob(pattern: string): CompiledGlob | null {
  const p = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p) return null;
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "*") {
      if (p[i + 1] === "*") {
        // `**` — cross directories
        if (p[i + 2] === "/") {
          out += "(?:[^/]*/)*"; // `**/` matches zero, one or many dirs
          i += 2; // land on the '/'; the for-loop advances past it
        } else {
          out += ".*";
          i++; // consume the second star
        }
        continue;
      }
      out += "[^/]*";
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      continue;
    }
    if (c === "{") {
      // `{a,b}` alternation — one level, non-nested (globset supports more,
      // this covers every pattern the UI produces)
      const close = p.indexOf("}", i + 1);
      if (close > i) {
        const alts = p.slice(i + 1, close).split(",");
        if (alts.length > 1 && alts.every((a) => a.length > 0)) {
          out += `(?:${alts.map((a) => globPieceToRe(a)).join("|")})`;
          i = close;
          continue;
        }
      }
      return null; // unterminated / degenerate brace = invalid (globset parity)
    }
    if (c === "[") {
      const close = p.indexOf("]", i + 1);
      if (close > i + 1) {
        let cls = p.slice(i + 1, close);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        out += `[${cls.replace(/\\/g, "\\\\")}]`;
        i = close;
        continue;
      }
      // an unterminated class is *invalid* (globset errors on it) — the set
      // builder must skip the pattern, not treat `[` as literal
      return null;
    }
    out += escapeRegExp(c);
  }
  const anchored = `^${out}$`;
  try {
    return { re: new RegExp(anchored, "i"), source: anchored };
  } catch {
    return null;
  }
}

function globPieceToRe(s: string): string {
  let out = "";
  for (const c of s) out += c === "*" ? "[^/]*" : c === "?" ? "[^/]" : escapeRegExp(c);
  return out;
}

export function buildGlobSet(raw: string): CompiledGlob[] {
  const out: CompiledGlob[] = [];
  for (const pat of splitGlobs(raw)) {
    const c = compileGlob(pat);
    if (c) out.push(c); // invalid patterns are skipped (Rust parity)
  }
  return out;
}

export function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

/**
 * Decide whether a workspace-relative path survives the include/exclude sets.
 * Include: empty set = everything; match rel OR basename.
 * Exclude: any match (rel OR basename) removes it.
 */
export function globAllows(include: CompiledGlob[], exclude: CompiledGlob[], rel: string): boolean {
  const base = basename(rel);
  if (include.length && !include.some((g) => g.re.test(rel) || g.re.test(base))) return false;
  if (exclude.some((g) => g.re.test(rel) || g.re.test(base))) return false;
  return true;
}
