/**
 * FR-pv-03: relative image paths are resolved against the document directory
 * and turned into a native asset URI by the bridge. Pure helpers only, so the
 * resolution rules are unit-testable without a Tauri runtime.
 */
import { dirname, joinPath, splitPath } from "../fs/pathUtil.js";

/** everything in the app speaks `/`-separated paths (design doc §7.1 补充) */
export function toSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

/** collapse `.` / `..` segments on a `/`-separated path (keeps leading `/`) */
export function relNormalize(p: string): string {
  const s = toSlashes(p);
  const abs = s.startsWith("/");
  const out: string[] = [];
  for (const part of s.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!abs) out.push("..");
      continue;
    }
    out.push(part);
  }
  return (abs ? "/" : "") + out.join("/");
}

export function isAbsolute(p: string): boolean {
  const s = toSlashes(p);
  return /^[A-Za-z]:\//.test(s) || s.startsWith("/");
}

/** normalize a markdown image/link target (percent-decoded, backslashes) */
export function decodeTarget(raw: string): string {
  let s = raw.trim().replace(/\\/g, "/");
  if (s.startsWith("<") && s.endsWith(">")) s = s.slice(1, -1);
  // strip an optional "title" suffix: `path "Title"`
  const m = /^(\S+)\s+["'(].*["')]\s*$/.exec(s);
  if (m) s = m[1]!;
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as-is */
  }
  return s;
}

export function isExternalUrl(src: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//");
}

/** drive / UNC root of a path, "/" when there is none */
function rootOf(p: string): string {
  const n = toSlashes(p);
  const m = /^([A-Za-z]:\/)/.exec(n);
  if (m) return m[1]!;
  if (n.startsWith("//")) {
    const parts = n.replace(/^\/+/, "").split("/");
    return "//" + (parts[0] ?? "") + "/" + (parts[1] ?? "") + "/";
  }
  return "/";
}

/**
 * Resolve a relative image target to an absolute path, or null when the target
 * is external / an anchor / a data URI (nothing to resolve).
 */
export function resolveLocalImage(src: string, docDir: string, docPath = ""): string | null {
  if (!src) return null;
  if (src.startsWith("#") || src.startsWith("data:")) return null;
  if (isExternalUrl(src)) return null;
  const target = decodeTarget(src);
  if (!target) return null;
  const dir = docDir || (docPath ? dirname(docPath) : "");
  if (target.startsWith("/")) {
    // document-root-relative: anchor at the doc's drive/UNC root
    return relNormalize(joinPath(rootOf(docPath || dir).replace(/\/$/, ""), target.replace(/^\/+/, "")));
  }
  if (!dir) return null;
  return relNormalize(joinPath(dir, target));
}

/** alt placeholder used while an image is missing / failed (FR-pv-01) */
export function altTextOrPlaceholder(alt: string, src: string): string {
  const a = alt.trim();
  if (a) return a;
  const parts = splitPath(decodeTarget(src));
  return parts[parts.length - 1] ?? src;
}
