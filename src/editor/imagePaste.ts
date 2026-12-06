/**
 * M9 slice 2 — FR-ed-10 粘贴图片自动落盘 (adapter).
 *
 * Turns a clipboard image into `![](images/yyyy-mm-dd-HH-mm-ss.png)`:
 *   clipboard → bytes → write beside the document → insert the markdown link.
 *
 * Everything decision-shaped is in `imagePasteModel.ts`; this file owns the three
 * impure steps (read the clipboard, ask the bridge for existence and writes,
 * dispatch into the view).
 *
 * Why this is not part of `clipboardInputFilter`: that filter sees *text* and is
 * synchronous — CodeMirror calls it with the pasted string and expects a string
 * back. An image paste has no text at all (the clipboard carries only
 * `image/png`), so it never reaches the filter. The correct seam is therefore a
 * DOM `paste` listener that runs *before* CodeMirror's own handler and stops it
 * when the clipboard held an image: this is the same reason B63's trim/paste
 * work had to use a real `"paste"` event rather than `pasteText` (which
 * `@codemirror/view` does not export).
 */
import type { EditorView } from "@codemirror/view";
import { bridge, isBridgeError } from "../bridge/index.js";
import { useSettings } from "../app/settings.js";
import { useTabs } from "../app/stores.js";
import { useUi } from "../app/stores.js";
import { t } from "../i18n/index.js";
import {
  bytesToBase64,
  dataUrlBytes,
  imageMarkdown,
  imageMimeOf,
  planImagePaste,
  type ImagePasteResult,
} from "./imagePasteModel.js";

/** Read the first image entry of a clipboard as bytes + MIME, or null. */
export async function readClipboardImage(dt: DataTransfer | null): Promise<{ mime: string; bytes: Uint8Array } | null> {
  if (!dt) return null;
  const mime = imageMimeOf(Array.from(dt.types ?? []));
  if (!mime) return null;
  const item = Array.from(dt.items ?? []).find((i) => i.kind === "file" && i.type.toLowerCase() === mime);
  if (!item) return null;
  const file = item.getAsFile();
  if (!file) return null;
  const buf = new Uint8Array(await file.arrayBuffer());
  return { mime, bytes: buf };
}

/**
 * Write the image and return the markdown to insert. Separated from the DOM
 * listener so the file-system half is testable without a clipboard.
 */
export async function pasteImageToDisk(
  img: { mime: string; bytes: Uint8Array },
  docPath: string | null,
  pasteDir: string,
  exists: (p: string) => Promise<boolean> = async (p) => {
    try {
      return (await bridge().exists(p)).exists;
    } catch {
      return false;
    }
  },
  write: (p: string, b64: string) => Promise<{ mtimeMs: number }> = (p, b64) => bridge().writeBinary(p, b64),
  now: Date = new Date(),
): Promise<ImagePasteResult & { markdown?: string }> {
  // `exists` is async in the bridge but the planner is sync by design (pure); the
  // only place a plan can collide is the same second, so resolve the candidates
  // eagerly for the few names the dedupe would try.
  const plan = planImagePaste({ mime: img.mime, docPath, pasteDir }, now, () => false);
  if (!plan.ok) return plan;

  // Resolve a real, non-colliding name: ask about the timestamp, then -2, -3 …
  const base = plan.dir;
  let finalName = `${plan.stem}.${plan.ext}`;
  if (await exists(`${base}/${finalName}`)) {
    for (let i = 2; i <= 99; i++) {
      const cand = `${plan.stem}-${i}.${plan.ext}`;
      if (!(await exists(`${base}/${cand}`))) {
        finalName = cand;
        break;
      }
    }
  }
  const absPath = `${base}/${finalName}`;
  const stem = finalName.slice(0, finalName.length - plan.ext.length - 1);

  // the folder is almost never there on the first paste; creating it is part of
  // "the image lands beside the document"
  const dirOk = await ensureDir(base);
  if (!dirOk) {
    return { ok: false, reason: "no-image" };
  }

  try {
    await write(absPath, bytesToBase64(img.bytes));
  } catch (e) {
    const code = isBridgeError(e) ? e.code : "";
    return { ok: false, reason: code === "Permission" ? "unsupported-type" : "no-image" };
  }
  // The link path is relative to the document's folder — same directory the file
  // was written beside, so the preview resolves it without any base-path logic.
  const relDir = pasteDir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "") || "images";
  const linkPath = /^([A-Za-z]:\/|\/)/.test(relDir) ? absPath : `${relDir}/${finalName}`;
  return { ...plan, stem, linkPath, markdown: imageMarkdown(linkPath, stem) };
}

/**
 * Make sure `dir` exists, creating every missing ancestor.
 *
 * FR-ed-10's promise is that a paste "just works" — the user never created
 * `images/`, so refusing to write because the folder is absent would make the
 * feature look broken on the very first paste. `create_dir` is non-recursive
 * (and fails on an existing path), so the walk is explicit: split the path,
 * ask `exists`, create what is missing from the top down.
 */
export async function ensureDir(
  dir: string,
  exists: (p: string) => Promise<{ exists: boolean; isDir: boolean }> = (p) => bridge().exists(p),
  mkdir: (p: string) => Promise<unknown> = (p) => bridge().createDir(p),
): Promise<boolean> {
  const parts = dir.replace(/\\/g, "/").split("/").filter(Boolean);
  // keep the root marker: "/a/b" → ["", "a", "b"] so the first join is "/a"
  const rooted = dir.startsWith("/");
  let cur = rooted ? "" : "";
  for (let i = 0; i < parts.length; i++) {
    // "C:" style drive prefixes must not gain a leading slash
    cur = i === 0 && !rooted ? parts[i]! : `${cur}/${parts[i]!}`;
    const probe = cur.startsWith("/") ? cur : `${cur}`;
    const st = await exists(probe).catch(() => ({ exists: false, isDir: false }));
    if (st.exists) {
      if (!st.isDir) return false; // a *file* where the folder must go
      continue;
    }
    try {
      await mkdir(probe);
    } catch {
      // a concurrent paste may have created it between exists and mkdir; verify
      const again = await exists(probe).catch(() => ({ exists: false, isDir: false }));
      if (!again.isDir) return false;
    }
  }
  return true;
}

/**
 * The DOM half: intercept a `paste` whose clipboard holds an image.
 *
 * Returns true when it *handled* the event (and therefore called
 * `preventDefault`), false when the paste is ordinary text and CodeMirror's own
 * filter must run. Attached in capture phase on the editor's DOM so it wins over
 * CodeMirror's bubble-phase listener, and re-attached per view (views are
 * destroyed on tab switch).
 *
 * `tabId` is passed in rather than looked up from the view: `sessions.ts` calls
 * this while attaching, and asking sessions back would make the two modules
 * import each other.
 */
export function installImagePaste(view: EditorView, tabId: string): () => void {
  const dom = view.dom;
  const onPaste = (e: ClipboardEvent): void => {
    const dt = e.clipboardData;
    if (!dt) return;
    const mime = imageMimeOf(Array.from(dt.types ?? []));
    // A clipboard that also carries text (copying rich content from a browser)
    // must stay a *text* paste: the user copied a selection, not a picture. The
    // rule lives here rather than in the model because only the event knows.
    if (!mime || (dt.types ?? []).some((x) => x === "text/plain" || x === "text/html")) return;

    const tab = useTabs.getState().byId(tabId);
    // The clipboard holds an image and no text, so there is nothing for
    // CodeMirror's text filter to insert: swallowing the event is correct even
    // when we cannot honour it yet (untitled buffer). Letting it through would
    // make the paste look like a no-op *and* leave the user without the reason.
    e.preventDefault();
    e.stopPropagation();
    void handlePaste(view, dt, tab?.path ?? null);
  };
  dom.addEventListener("paste", onPaste, true);
  return () => dom.removeEventListener("paste", onPaste, true);
}

async function handlePaste(view: EditorView, dt: DataTransfer, docPath: string | null): Promise<void> {
  const ui = useUi.getState();
  const img = await readClipboardImage(dt);
  if (!img) {
    // the clipboard claimed an image but delivered no bytes (a browser quirk);
    // saying so beats a paste that looks like it did nothing
    ui.toast({ kind: "warn", msg: t("toast.imageNoData") });
    return;
  }
  const pasteDir = useSettings.getState().settings.imagePasteDir;
  const r = await pasteImageToDisk(img, docPath, pasteDir);
  if (!r.ok) {
    const key =
      r.reason === "untitled" ? "toast.imageNeedsSave" : r.reason === "unsupported-type" ? "toast.imageUnsupported" : "toast.imageNoData";
    ui.toast({ kind: "warn", msg: t(key) });
    return;
  }
  // Insert at the caret (not at the clipboard's notion of position): an image
  // paste has no text cursor of its own.
  const at = view.state.selection.main.head;
  const md = r.markdown!;
  view.dispatch({ changes: { from: at, insert: md }, selection: { anchor: at + md.length } });
  view.focus();
  ui.toast({ kind: "success", msg: t("toast.imagePasted", { name: r.linkPath }) });
}

/** exposed for tests: data-URL path used by the web bridge / dev shell */
export { dataUrlBytes };
