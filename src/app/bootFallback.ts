/**
 * Last-resort boot failure notice (§10: the window must never be blank).
 *
 * A packaged app has no devtools on a user's machine, and our CSP
 * (`script-src 'self'`) rules out an inline script in index.html, so the only
 * place a boot failure can be surfaced is `main.tsx` itself. If bridge
 * installation or the first render throws, we paint a short message into the
 * root element with *inline* styles (the stylesheets may have failed too) so
 * the user sees what happened instead of an empty window, and the message is
 * also visible to the accessibility tree (which is how the exe smoke reads it).
 */
import { BRAND_NAME } from "./brand.js";

export function paintBootFailure(error: unknown): void {
  const message = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
  console.error("[mditor] boot failed:", error);

  let root = document.getElementById("root");
  if (!root) {
    root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
  }
  root.textContent = "";

  const box = document.createElement("div");
  box.setAttribute("data-testid", "boot-failure");
  box.setAttribute(
    "style",
    "padding:24px;color:#e6e6e6;background:#1b1f27;height:100vh;box-sizing:border-box;" +
      "font:13px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;overflow:auto",
  );

  const title = document.createElement("div");
  title.textContent = `${BRAND_NAME} \u542f\u52a8\u5931\u8d25 (boot failure)`;
  title.setAttribute("style", "font-size:16px;margin-bottom:10px");

  const detail = document.createElement("pre");
  detail.textContent = message;
  detail.setAttribute("style", "white-space:pre-wrap;word-break:break-word;color:#e06c75;font-family:monospace");

  box.appendChild(title);
  box.appendChild(detail);
  root.appendChild(box);
}
