/** Path helpers — pure, unit-tested (design doc §7.1 src/fs/pathUtil.ts). */

export function pathSep(p: string): string {
  return p.includes("\\") && !p.includes("/") ? "\\" : "/";
}

export function splitPath(p: string): string[] {
  return p.split(/[\\/]+/).filter(Boolean);
}

export function basename(p: string): string {
  const parts = splitPath(p);
  return parts.length ? parts[parts.length - 1]! : p;
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i < 0) return p;
  if (i === 0) return p.slice(0, 1);
  return p.slice(0, i);
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
}

export function joinPath(parent: string, child: string): string {
  const sep = pathSep(parent) === "\\" ? "\\" : "/";
  const trimmed = parent.replace(/[\\/]+$/, "");
  const c = child.replace(/^[\\/]+/, "");
  return trimmed + sep + c;
}

/**
 * Whether a *document* is treated as Markdown. Differs from `isMarkdownPath`
 * for the untitled case: a new buffer is Markdown (FR-file-04), so the §4.2
 * 语言 status cell has one rule for both cases and never renders blank.
 */
export function isMarkdownDoc(path: string | null | undefined, extensions: string[]): boolean {
  if (!path) return true;
  return isMarkdownPath(path, extensions);
}

export function isMarkdownPath(p: string, extensions: string[]): boolean {
  return extensions.includes(extname(p));
}

/** Display a path compactly with the head truncated with ellipsis (Sublime style). */
export function displayPath(p: string, max = 60): string {
  if (p.length <= max) return p;
  const parts = splitPath(p);
  const tail: string[] = [];
  let len = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const add = (i === parts.length - 1 ? 0 : 1) + parts[i]!.length;
    if (len + add > max) break;
    tail.unshift(parts[i]!);
    len += add;
  }
  if (!tail.length) tail.push(parts[parts.length - 1]!);
  return "…" + (tail.length < parts.length ? "/" : "") + tail.join("/");
}

/** Normalize separators to "/" for logical comparison (case-insensitive on win). */
export function normKey(p: string, platform: string): string {
  const k = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "windows" ? k.toLowerCase() : k;
}

export function prettyName(p: string): string {
  const b = basename(p);
  if (b.toLowerCase().startsWith("untitled")) {
    const m = /^untitled(\d+)?/i.exec(b);
    return m ? `untitled${m[1] ?? ""}` : b;
  }
  return b;
}
