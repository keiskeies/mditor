/**
 * FR-pv-06 导出 HTML — the impure half.
 *
 * Reads the active buffer, renders it through the *same* pipeline the preview
 * uses (so the export cannot disagree with what the user sees), inlines the
 * images it can, and writes one file next to the document.
 *
 * Ruling: the export never invents a filename prompt. A document with a path
 * exports to its own sibling `stem.html`; an untitled buffer is refused, because
 * "export" on an unsaved document would mean silently choosing a name the user
 * never saw (same reasoning as FR-ed-10's untitled rule).
 */
import { bridge, isBridgeError } from "../bridge/index.js";
import { commands } from "../app/commands.js";
import { useSettings } from "../app/settings.js";
import { resolveTheme } from "../app/themeMode.js";
import { useTabs, useUi } from "../app/stores.js";
import { isActiveMdDoc } from "../app/mdDocGate.js";
import { t, getLang } from "../i18n/index.js";
import { renderFullHtml, type PreviewLabels } from "../preview/renderer.js";
import { previewOptionsFor } from "../preview/options.js";
import { editorSessions } from "../editor/sessions.js";
import { extractOutline } from "../editor/md/outline.js";
import { buildHtmlDocument, collectLocalImages, exportFileName, exportPath, stripFrontmatter, type ExportResult } from "./exportHtmlModel.js";

/**
 * Cap per embedded image (F-18). Base64 grows a file by ~4/3 and the whole export
 * is one string in memory, so an unbounded read would turn one 200 MB "photo" into
 * a frozen app. Generous enough for any screenshot anyone has ever pasted into a
 * note, small enough that an absurd file is reported as missed instead of hung on.
 */
export const MAX_INLINE_IMAGE_BYTES = 32 * 1024 * 1024;

/** the document's title: first heading, else the filename stem */
export function titleOf(text: string, docPath: string): string {
  const first = extractOutline(text)[0];
  if (first) return first.text;
  return docPath.replace(/\\/g, "/").replace(/^.*\//, "").replace(/\.[^.]+$/, "");
}

/**
 * Register the two commands that turn the buffer into self-contained HTML.
 *
 * `export.enabled` is false for an untitled buffer: the menu entry must be
 * visibly unavailable rather than failing after a click (FR-nav-06 — no dead
 * affordances). `print` is gated on an *open document* instead, never on a path:
 * printing writes nothing, so an unsaved buffer is exactly what the user means
 * by 「打印一下」. Neither gets an accelerator — 裁决 41 freezes 附录 A and
 * assigns no chord to a new command (precedent `view.toggleMinimap`).
 */
export function registerExportCommands(): void {
  commands.register({
    id: "view.exportHtml",
    titleKey: "cmd.exportHtml",
    run: () => void runExportCommand(),
    enabled: () => {
      // 「纯文本编辑」: exporting renders Markdown→HTML, so a plain-text doc has
      // no export surface — grey the row rather than let it fail (FR-nav-06).
      if (!isActiveMdDoc()) return false;
      const st = useTabs.getState();
      const tab = st.activeId ? st.byId(st.activeId) : null;
      return !!tab?.path;
    },
  });
  commands.register({
    id: "view.printDoc",
    titleKey: "cmd.print",
    run: () => void runPrintCommand(),
    enabled: () => isActiveMdDoc() && !!useTabs.getState().activeId,
  });
}

async function runExportCommand(): Promise<void> {
  const r = await exportActiveHtml();
  const ui = useUi.getState();
  if (r.ok) {
    ui.toast({ kind: "success", msg: t("toast.exported", { name: r.path ?? "" }) });
    if (r.missedImages) ui.toast({ kind: "warn", msg: t("toast.exportImagesMissed", { n: r.missedImages }) });
    return;
  }
  ui.toast({ kind: "warn", msg: t(r.reason === "untitled" ? "toast.exportNeedsSave" : "toast.exportFailed") });
}

/**
 * The self-contained document for the buffer on screen — the single place the
 * whole HTML is assembled (《00》 §7.4.10 rule 8: 「打印成 PDF」不需要任何额外工作,
 * because 打印 and 导出 are the same bytes with a different sink).
 *
 * `null` means there is nothing on screen to render, not that the document is
 * untitled: only the *export* refuses an untitled buffer, because writing a file
 * would silently invent a name the user never saw. 打印 has no destination to
 * name, so it prints unsaved work exactly as the preview shows it.
 */
async function buildActiveExport(): Promise<{ html: string; missed: number; written: number; fileName: string } | null> {
  const st = useTabs.getState();
  const id = st.activeId;
  if (!id) return null;
  const tab = st.byId(id);

  const text = editorSessions.getText(id);
  const settings = useSettings.getState().settings;
  // R-17 label injection at the export call site: the preview core is i18n-free,
  // so the export builds its own label bag. Language choice: the *persisted UI
  // language* (`getLang()`/`t()`), not the document's — the same decision `<html
  // lang>` already makes below (F-19): the file is generated on this machine, for
  // this user, right now. A reader of another language can still open it; only
  // the optional copy-button chrome (absent from a static export anyway unless
  // the reader executes scripts) would ever show these strings.
  const labels: PreviewLabels = {
    copy: t("preview.copyCode"),
    copied: t("preview.copied"),
    metaSummary: t("preview.metaSummary"),
    metaEmpty: t("preview.metaEmpty"),
  };
  const opts = previewOptionsFor(settings, tab?.path ?? null, labels);
  // R-04: an exported page is read, not edited — the YAML frontmatter is tool
  // metadata, so it is stripped by default (model-layer rule, flip-ready).
  const bodyHtml = renderFullHtml(stripFrontmatter(text), opts);

  const title = titleOf(text, tab?.path ?? "");
  const fileName = exportFileName(tab?.path ?? null, title);
  const images = await readLocalImages(bodyHtml, opts.docDir ?? "", tab?.path ?? "");
  const written = countRelativeImages(bodyHtml);

  const html = buildHtmlDocument({
    bodyHtml,
    title: title || fileName,
    // F-16: 「跟随系统」 has no sheet of its own — the file is written for the machine
    // reading it now, so the preference resolves against this OS at export time.
    theme: resolveTheme(settings.theme),
    // F-19: the exported page declares its own `<html lang>`, so it carries the language the
    // user is actually working in, not a hardcoded product default.
    lang: getLang(),
    images,
    generatedAt: new Date().toISOString(),
  });
  // Counted from the finished file rather than from the map: two `<img>` tags
  // sharing one src inline twice but are one map entry, and `missedImages` is a
  // promise to the user about *their document*, not about our bookkeeping.
  return { html, missed: countRelativeImages(html), written, fileName };
}

/**
 * Export the active document. Returns a report instead of toasting, so tests can
 * assert the outcome without scraping the toast list.
 *
 * Local images are embedded as data URLs (F-18, 《01》 §6.3): the bridge gained
 * `readBinary` precisely because `readFile` UTF-8-decodes and would corrupt them.
 * A remote `https:` image is left as a hotlink — fetching it here would make the
 * export depend on the network and hang on a dead host. Anything that cannot be
 * read (missing file, no permission, over the cap, unknown MIME) stays a relative
 * `src` and is counted in `missedImages`, which the caller warns about: a silently
 * dropped image would look like a successful export.
 */
export async function exportActiveHtml(): Promise<ExportResult> {
  const st = useTabs.getState();
  const id = st.activeId;
  if (!id) return { ok: false, reason: "untitled" };
  const tab = st.byId(id);
  if (!tab?.path) return { ok: false, reason: "untitled" };
  // 「纯文本编辑」: the export pipeline renders Markdown, so a plain-text doc is
  // refused at the pipeline entry too (belt behind the command-gate braces).
  if (!isActiveMdDoc()) return { ok: false, reason: "not-markdown" };

  const built = await buildActiveExport();
  if (!built) return { ok: false, reason: "untitled" };
  const outPath = exportPath(tab.path, built.fileName);

  try {
    await bridge().writeFile(outPath, built.html, "lf", false);
    return { ok: true, path: outPath, bytes: built.html.length, inlinedImages: built.written - built.missed, missedImages: built.missed };
  } catch (e) {
    if (isBridgeError(e)) return { ok: false, reason: "write-failed" };
    return { ok: false, reason: "write-failed" };
  }
}

/**
 * Read every referenced local image as base64. A failure on one image is that
 * image's problem: it is skipped, and `missedImages` (referenced minus inlined)
 * still counts it — 「the chart in §3 was moved」 must not fail an export whose
 * other nine images embedded fine, and it must not pass silently either.
 */
async function readLocalImages(
  bodyHtml: string,
  docDir: string,
  docPath: string,
): Promise<Map<string, { mime: string; base64: string }>> {
  const images = new Map<string, { mime: string; base64: string }>();
  for (const [src, { abs, mime }] of collectLocalImages(bodyHtml, docDir, docPath)) {
    try {
      const r = await bridge().readBinary(abs, MAX_INLINE_IMAGE_BYTES);
      images.set(src, { mime, base64: r.base64 });
    } catch {
      /* unreadable → left as a relative src and reported as missed */
    }
  }
  return images;
}

/** how many `<img src>` values would break on another machine */
export function countRelativeImages(html: string): number {
  let n = 0;
  const re = /<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const src = (m[2] ?? m[3] ?? "").replace(/&amp;/g, "&");
    if (src && !/^(https?:|data:|[a-z][a-z0-9+.-]*:)/i.test(src)) n++;
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* F-18: 打印 / 导出 PDF — the same HTML, printed instead of written      */
/* ------------------------------------------------------------------ */

/** Upper bound on waiting for the frame's inlined images to decode. */
const PRINT_SETTLE_MS = 250;

/**
 * What 打印 reported. The caller decides what the user hears, so nothing here toasts
 * — same shape as `ExportResult`. `unavailable` means the host exposes no print
 * surface at all, which is a different answer from 「could not write」 and must not be
 * reported as one; `no-document` means there is nothing on screen to print.
 */
export interface PrintResult {
  ok: boolean;
  inlinedImages?: number;
  missedImages?: number;
  reason?: "no-document" | "unavailable" | "not-markdown";
}

/**
 * Paint a self-contained document into a hidden same-origin frame and print it;
 * resolves true once the host's print surface has taken the page.
 *
 * Three details carry the whole feature:
 *
 * 1. `document.write` into an *attached* frame — never `srcdoc`, never a detached
 *    frame. A detached frame has a null `contentDocument`; an iframe can only reach
 *    its opener's origin once it is in the document, and same-origin is what lets the
 *    page keep its inline `<style>` and `data:` images under the CSP in
 *    `tauri.conf.json`. (`srcdoc` is also unreadable under jsdom, so it could not be
 *    tested — an untestable print path is an unverified one.)
 * 2. The `load` event is deliberately not awaited. A frame written this way is
 *    already `complete` when `close()` returns, and never fires `load` — waiting for
 *    it would stall the print forever in a host that parses synchronously.
 * 3. The wait that *is* made is on image decode, bounded by `PRINT_SETTLE_MS`.
 *    `print()` is synchronous: a data-URL image that has not decoded prints as blank
 *    space, i.e. a successful-looking print of a broken page — the silent failure
 *    F-18 exists to prevent. `img.complete` is false until every image settles, so
 *    the frame is polled on animation frames and the timeout is the safety net.
 */
export async function printHtmlDocument(html: string): Promise<boolean> {
  if (typeof window === "undefined" || typeof window.print !== "function") return false;
  const frame = window.document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("data-mditor-print", "");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  window.document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument;
    const frameWin = frame.contentWindow;
    if (!doc || !frameWin || typeof frameWin.print !== "function") return false;
    doc.open();
    doc.write(html);
    doc.close();
    await settleFrame(doc, frameWin);
    frameWin.print();
    return true;
  } finally {
    frame.remove();
  }
}

/** Wait (bounded) until the frame's own images have finished decoding. */
function settleFrame(doc: Document, win: Window): Promise<void> {
  return new Promise((resolve) => {
    const all = Array.from(doc.images);
    const pending = () => doc.readyState !== "complete" || all.some((img) => !img.complete);
    const timer = setTimeout(done, PRINT_SETTLE_MS);
    let settled = false;
    function done() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    }
    if (!pending()) return done();
    const tick = () => (pending() ? nextFrame(win, tick) : done());
    nextFrame(win, tick);
  });
}

function nextFrame(win: Window, cb: () => void): void {
  if (typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(cb);
  else setTimeout(cb, 16);
}

/**
 * Print the active document. Like `exportActiveHtml` it reports instead of toasting;
 * unlike it, an untitled buffer is printable — nothing is written, so there is no
 * filename to invent behind the user's back.
 */
export async function printActiveDoc(): Promise<PrintResult> {
  // 「纯文本编辑」: same belt-and-braces gate as the export — printing renders
  // Markdown, so a plain-text doc has no printable surface.
  if (!isActiveMdDoc()) return { ok: false, reason: "not-markdown" };
  const built = await buildActiveExport();
  if (!built) return { ok: false, reason: "no-document" };
  if (!(await printHtmlDocument(built.html))) return { ok: false, reason: "unavailable" };
  return { ok: true, inlinedImages: built.written - built.missed, missedImages: built.missed };
}

async function runPrintCommand(): Promise<void> {
  const r = await printActiveDoc();
  const ui = useUi.getState();
  if (!r.ok) {
    ui.toast({ kind: "warn", msg: t("toast.printFailed") });
    return;
  }
  // The same rule as the export: a print whose page is missing a figure must not
  // look like a clean success (F-18).
  if (r.missedImages) ui.toast({ kind: "warn", msg: t("toast.printImagesMissed", { n: r.missedImages }) });
}
