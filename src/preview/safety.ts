/**
 * Sanitizer policy (design doc FR-pv-04, §2.4).
 *
 * markdown-it runs with `html:false` by default (raw HTML is escaped). If the
 * user explicitly turns raw HTML on, everything still passes through DOMPurify
 * with a hard whitelist: no script/iframe, no on* handlers, no javascript: urls.
 * The *only* form control we allow is the task-list checkbox (FR-pv-01), and
 * even that one is made non-interactive here — the interactive re-write of the
 * source doc happens through a click handler on the list item, never through a
 * live input.
 *
 * Why not `disabled`? A *disabled* control never receives a `click` in real
 * browsers (Chromium suppresses the click; Firefox skips it in hit testing), so
 * forcing `disabled` silently killed FR-pv-01 in the packaged app while every
 * jsdom test still passed — `fireEvent.click` dispatches straight at the node
 * and bypasses that rule. The M4 exe smoke caught it. The replacement policy is
 * `tabindex="-1"` (no keyboard focus, so Space cannot toggle it out of sync with
 * the doc) plus `pointer-events: none` in preview.css (so a real click lands on
 * the list item, where the handler lives). Both click routes are handled in
 * PreviewPane, so the feature works even on an engine that ignores one of them.
 */
import DOMPurify from "dompurify";

export interface SanitizeProfile {
  rawHtml: boolean;
}

let configured = false;

function configure(): void {
  if (configured) return;
  configured = true;

  DOMPurify.addHook("afterSanitizeElements", (node) => {
    if (!(node instanceof Element)) return;
    // task lists may only use checkbox inputs; drop every other control
    if (node.tagName === "INPUT" && (node.getAttribute("type") ?? "").toLowerCase() !== "checkbox") {
      node.remove();
      return;
    }
    if (node.tagName === "INPUT") {
      // the point of these two attributes is that the box can never diverge
      // from the document: it holds no state of its own, takes no keyboard
      // focus, and forwards the click to the list item (see the header comment
      // for why `disabled` was the wrong tool)
      node.setAttribute("tabindex", "-1");
      node.setAttribute("type", "checkbox");
    }
  });

  DOMPurify.addHook("beforeSanitizeAttributes", (node) => {
    if (!(node instanceof Element)) return;
    // markdown-it emits table alignment as `style="text-align:…"`. `style` is a
    // forbidden attribute (FR-pv-04), so carry the alignment over as a class the
    // stylesheet owns — the feature survives without inline CSS.
    const tag = node.tagName;
    if (tag === "TD" || tag === "TH") {
      const st = node.getAttribute("style") ?? "";
      const m = /text-align:\s*(left|center|right|start|end)/i.exec(st);
      const dir = m?.[1]?.toLowerCase();
      if (dir) {
        const cls = node.getAttribute("class");
        node.setAttribute("class", `${cls ? cls + " " : ""}mditor-al-${dir}`);
      }
    }
  });

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof Element)) return;
    if (node.tagName === "A") {
      const href = node.getAttribute("href") ?? "";
      if (isUnsafeUrl(href)) node.removeAttribute("href");
      else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(href)) {
        node.setAttribute("rel", "noreferrer noopener");
      }
    }
    if (node.tagName === "IMG") {
      node.setAttribute("loading", "lazy"); // FR-pv-03 lazy loading
      node.setAttribute("decoding", "async");
    }
    // belt & braces: nothing that smells like an event handler survives
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name)) node.removeAttribute(attr.name);
    }
  });
}

const FORBID: string[] = ["script", "iframe", "object", "embed", "form", "style", "link", "meta", "base", "svg", "math", "textarea", "select", "button"];

/**
 * Allowed URIs: an explicit safe scheme, *or* a relative reference.
 * The `[a-z+.\-]+(?:[^a-z+.\-:]|$)` tail is DOMPurify's own trick for
 * accepting `img/a.png`, `./a.png`, `#anchor` while rejecting any
 * `scheme:` that is not listed above (javascript:, vbscript:, file:…).
 * Relative image paths must survive here — FR-pv-03 resolves them against
 * the document directory *after* sanitizing.
 */
/**
 * URI gate. The `-` in both classes is placed first so it stays a literal:
 * writing it as `[a-z+.-]` would make `.`–`:` a *range* (which includes `/`
 * and the digits) and would silently reject every relative image path.
 * Relative image paths must survive here — FR-pv-03 resolves them against the
 * document directory *after* sanitizing.
 */
const SAFE_URI =
  /^(?:(?:https?|mailto|tel|ftp|about|data:image\/(?:png|jpe?g|gif|webp|svg\+xml)):|[^a-z]|[-a-z+.]+(?:[^-a-z+.:]|$))/i;

function policy(_p: SanitizeProfile) {
  return {
    USE_PROFILES: { html: true },
    FORBID_TAGS: FORBID,
    FORBID_ATTR: ["style", "srcset", "formaction", "xlink:href", "background", "dynsrc", "lowsrc"],
    ALLOW_DATA_ATTR: true,
    ALLOWED_URI_REGEXP: SAFE_URI,
  };
}

/** sanitize a rendered HTML fragment according to the profile */
export function sanitize(html: string, p: SanitizeProfile): string {
  configure();
  // With html:false raw HTML was already escaped by markdown-it; we still run
  // the sanitizer (FR-pv-04: DOMPurify is the safety net, not the toggle).
  return DOMPurify.sanitize(html, policy(p));
}

/** used by tests + link handling: is this href considered dangerous? */
export function isUnsafeUrl(href: string): boolean {
  return /^\s*(javascript|data|vbscript|file):/i.test(href);
}
