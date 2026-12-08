/**
 * M9 slice 2 — FR-ed-10 粘贴图片自动落盘.
 *
 * The pure half: given a clipboard image's MIME type, the document's path, the
 * configured paste directory, and the clock, produce (a) the absolute directory
 * the file must be written into, (b) the file name, (c) the workspace-relative
 * or absolute path that goes inside `![](…)`.
 *
 * Everything that is a *rule* lives here so it can be enumerated in tests; the
 * adapter (`src/editor/imagePaste.ts`) only touches the clipboard, the bridge
 * and the editor view.
 *
 * Design constraints this file encodes (design doc §7.4.9):
 *  - The name is a *timestamp*, so two pastes in the same second must not collide
 *    (`dedupeName` walks `-2`, `-3`, …). Overwriting an earlier paste is data loss.
 *  - The link is relative to the *document*, not the workspace root: a document
 *    inside `docs/` pasting into `docs/images/` must link `images/x.png`, because
 *    the preview renderer resolves against the document's own directory.
 *  - A document with no path (untitled) has no directory to write beside, so the
 *    caller must save-as first — the model says so instead of inventing a folder.
 *  - Only formats we can actually name are accepted; anything else is reported
 *    rather than written with a lying extension.
 */

/** MIME type → file extension. Only formats a markdown image can render. */
export const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

/**
 * 《03》 R-07: the image kinds the 插入图片 picker may offer. This is the
 * extension-side mirror of `IMAGE_MIME_EXT` above — the two must stay equal,
 * because an offer the paste pipeline then refuses is a UX bug:
 *  - avif is OUT even though browsers render it: `IMAGE_MIME_EXT` has no
 *    `image/avif`, so a picked avif would die at `planImagePaste` with
 *    `unsupported-type` after the user already committed to the file.
 *  - bmp is IN for the same coherence reason: the table accepts it and
 *    `toast.imageUnsupported` names 「PNG/JPEG/GIF/WebP/BMP/SVG」, so the
 *    accepted set is exactly these seven, in both spellings.
 * `jpg` and `jpeg` both appear because the two spellings are the same format
 * on disk and the picker filters by suffix, not MIME.
 * The Harmony SAF.ets mirrors this list dot-prefixed, by hand, exactly the way
 * it mirrors MD_EXTENSIONS from the Tauri MD_FILTERS.
 */
export const IMAGE_EXTENSIONS: readonly string[] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

/** Extension (lower-case, no dot) → MIME, the inverse of `IMAGE_MIME_EXT`. */
export const IMAGE_EXT_MIME: Record<string, string> = {
  ...Object.fromEntries(Object.entries(IMAGE_MIME_EXT).map(([mime, ext]) => [ext, mime])),
  // `jpeg` is the same format as `jpg` — the MIME table spells the canonical
  // extension `jpg`, but the picker filter (IMAGE_EXTENSIONS above) offers
  // both spellings, so the picker must not refuse a `.jpeg` the pipeline
  // accepts in every other entry point.
  jpeg: "image/jpeg",
};

/** base64 (standard alphabet, no data-URL prefix — the MBridge wire shape) → bytes; null if malformed */
export function base64Bytes(b64: string): Uint8Array | null {
  let bin: string;
  try {
    bin = atob(b64.replace(/\s+/g, ""));
  } catch {
    return null;
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Image kinds we refuse, with the reason the UI shows (FR-ed-10 is P1, not "any blob"). */
export type ImageReject = "no-image" | "untitled" | "unsupported-type";

export interface ImagePasteInput {
  /** the first image entry's MIME type, or null when the clipboard had no image */
  mime: string | null;
  /** the document's path; null for an untitled buffer */
  docPath: string | null;
  /** `settings.imagePasteDir`: relative to the document's folder, or absolute */
  pasteDir: string;
}

export interface ImagePastePlan {
  ok: true;
  /** absolute directory (forward slashes) the PNG is written into */
  dir: string;
  /** base name without extension, e.g. `2026-10-26-19-30-05` */
  stem: string;
  ext: string;
  /** path that goes into the markdown link, relative to the document when possible */
  linkPath: string;
}

export type ImagePasteResult = ImagePastePlan | { ok: false; reason: ImageReject };

/** forward-slash a path without touching its shape */
function slashes(p: string): string {
  return p.replace(/\\/g, "/");
}

/** directory part of a path (forward slashes), or "" when there is none */
export function dirOf(p: string): string {
  const s = slashes(p);
  const i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : "";
}

/** join a base directory and a possibly-relative child path */
export function joinPath(base: string, child: string): string {
  // a trailing slash is a *separator*, not part of the name: `"images/"` and
  // `"images"` must produce the same path or the same setting would write to
  // `images//x.png` on one code path and `images/x.png` on another
  const c = slashes(child).replace(/^\.\//, "").replace(/\/+$/, "");
  if (/^([A-Za-z]:\/|\/)/.test(c)) return c; // absolute wins
  const b = slashes(base).replace(/\/+$/, "");
  if (!c) return b;
  return b ? `${b}/${c}` : c;
}

/**
 * `yyyy-mm-dd-HH-mm-ss` in **local** time (the user's clock is what a screenshot
 * name should reflect; UTC would put an evening paste on tomorrow's date).
 */
export function timestampStem(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * Pick a non-colliding file name. `exists` is asked about the *full* candidate
 * path so the caller can pass the bridge's `exists`; the walk is bounded (a
 * pathological directory must not spin forever) and falls back to a numeric
 * suffix after the timestamp.
 */
export function dedupeName(stem: string, ext: string, exists: (path: string) => boolean, dir: string): { stem: string; name: string } {
  const first = `${stem}.${ext}`;
  if (!exists(joinPath(dir, first))) return { stem, name: first };
  for (let i = 2; i <= 99; i++) {
    const s = `${stem}-${i}`;
    if (!exists(joinPath(dir, `${s}.${ext}`))) return { stem: s, name: `${s}.${ext}` };
  }
  // 99 pastes in one second: give up on the second and use a wider suffix
  const s = `${stem}-${Date.now() % 1000}`;
  return { stem: s, name: `${s}.${ext}` };
}

/**
 * Build the plan. Pure: `exists` and `now` are injected, so a test can pin both.
 */
export function planImagePaste(inp: ImagePasteInput, now: Date, exists: (path: string) => boolean): ImagePasteResult {
  if (!inp.mime) return { ok: false, reason: "no-image" };
  const ext = IMAGE_MIME_EXT[inp.mime.toLowerCase()];
  if (!ext) return { ok: false, reason: "unsupported-type" };
  if (!inp.docPath) return { ok: false, reason: "untitled" };

  const docDir = dirOf(inp.docPath);
  const dir = joinPath(docDir, inp.pasteDir || "images");
  const stem = timestampStem(now);
  const { name } = dedupeName(stem, ext, exists, dir);
  // The link is relative to the document's directory. `dir` was built from it, so
  // the relative form is the paste dir + the name — never an absolute path, which
  // would break as soon as the folder moves and would leak the user's home layout
  // into the document.
  const relDir = slashes(inp.pasteDir || "images").replace(/^\.\//, "").replace(/\/+$/, "");
  const linkPath = /^([A-Za-z]:\/|\/)/.test(relDir) ? `${dir}/${name}` : `${relDir}/${name}`;
  return { ok: true, dir, stem, ext, linkPath };
}

/**
 * The markdown to insert. Alt text is the file stem: an empty `![]()` is legal
 * markdown but gives the renderer nothing to show when the image is missing, and
 * the stem is the only honest label available (we never saw the picture's content).
 */
export function imageMarkdown(linkPath: string, stem: string): string {
  return `![${stem}](${encodeURI(linkPath)})`;
}

/** `data:image/png;base64,…` → bytes; null when the payload is not a data URL */
export function dataUrlBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const mime = m[1]!.toLowerCase();
  const b64 = m[2]!.replace(/\s+/g, "");
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime, bytes };
}

/** bytes → base64 (the bridge carries binary as base64, JSON is the only IPC shape) */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  // chunked: String.fromCharCode(...bytes) overflows the argument limit on big images
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * Accept only images we can name. A clipboard can carry `text/html` *and* an
 * image (copying from a browser); the adapter asks for the first image item, so
 * a text paste with an incidental bitmap must still be a text paste — that is the
 * caller's `hasImage` decision, and this function only validates the MIME.
 */
export function imageMimeOf(types: string[]): string | null {
  for (const t of types) {
    if (t.toLowerCase().startsWith("image/")) return t.toLowerCase();
  }
  return null;
}
