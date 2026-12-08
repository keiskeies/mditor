/**
 * R-17 — the code-copy button speaks the UI language.
 *
 * Two halves:
 *  1. the button label is *injected* (the preview subtree has zero i18n imports —
 *     bundle rule), and the label change repaints via the cache-key fingerprint;
 *  2. the stylesheet actually reveals and rings the button for keyboard users
 *     (`:focus-within` / `:focus-visible`), asserted against the CSS source as
 *     text, the same way p0-color-contract reads stylesheets.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  COPY_FEEDBACK_MS,
  decorateCodeBlocks,
  optionsKey,
  renderDoc,
  clearPreviewCache,
  type PreviewLabels,
  type PreviewOptions,
} from "../src/preview/renderer.js";
import { dictValues, SUPPORTED_LANGS } from "../src/i18n/index.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const ZH: PreviewLabels = { copy: "复制", copied: "已复制", metaSummary: "元信息 · {n} 项", metaEmpty: "元信息为空" };
const EN: PreviewLabels = { copy: "Copy", copied: "Copied", metaSummary: "Metadata · {n} entries", metaEmpty: "Empty metadata" };
const BASE: PreviewOptions = { rawHtml: false, renderMath: true, docDir: "/docs" };

function codeHost(): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = renderDoc("```js\nconst x = 1;\n```\n", BASE)
    .blocks
    .map((b) => b.html)
    .join("\n");
  return host;
}

beforeEach(() => {
  clearPreviewCache();
});

describe("labels are injected, not hard-coded (R-17)", () => {
  it("zh labels paint the button and its feedback", () => {
    const host = codeHost();
    expect(decorateCodeBlocks(host, () => {}, ZH)).toBe(1);
    const btn = host.querySelector<HTMLButtonElement>("button.mditor-copy")!;
    expect(btn.textContent).toBe("复制");
    btn.click();
    expect(btn.textContent).toBe("已复制");
  });

  it("en labels paint the button and its feedback", () => {
    const host = codeHost();
    decorateCodeBlocks(host, () => {}, EN);
    const btn = host.querySelector<HTMLButtonElement>("button.mditor-copy")!;
    expect(btn.textContent).toBe("Copy");
    btn.click();
    expect(btn.textContent).toBe("Copied");
  });

  it("the feedback label reverts on its own — a confirmation, not a stuck state", () => {
    // 《03》§5.11 验收「1.2s 复原」. The duration comes from the module's own
    // constant: this pins the behaviour (it does come back, and not one tick
    // early) without adding a second copy of the number to drift against.
    vi.useFakeTimers();
    try {
      const host = codeHost();
      decorateCodeBlocks(host, () => {}, ZH);
      const btn = host.querySelector<HTMLButtonElement>("button.mditor-copy")!;
      btn.click();
      expect(btn.textContent).toBe("已复制");
      vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1);
      expect(btn.textContent).toBe("已复制"); // still confirming
      vi.advanceTimersByTime(1);
      expect(btn.textContent).toBe("复制");
    } finally {
      vi.useRealTimers();
    }
  });

  it("label-less callers keep the shipped EN chrome", () => {
    const host = codeHost();
    decorateCodeBlocks(host, () => {});
    const btn = host.querySelector<HTMLButtonElement>("button.mditor-copy")!;
    expect(btn.textContent).toBe("Copy");
    btn.click();
    expect(btn.textContent).toBe("Copied");
  });

  it("the EN fallback strings equal the dictionary's EN entries (parity)", () => {
    expect(SUPPORTED_LANGS).toEqual(["zh", "en"]);
    const { en } = dictValues();
    expect(en["preview.copyCode"]).toBe(EN.copy);
    expect(en["preview.copied"]).toBe(EN.copied);
  });

  it("the dictionary's own keys exist in BOTH languages (no missing-key fallbacks)", () => {
    const { zh, en } = dictValues();
    for (const key of ["preview.copyCode", "preview.copied", "preview.metaSummary", "preview.metaEmpty"]) {
      expect(zh[key], key).toBeTruthy();
      expect(en[key], key).toBeTruthy();
      expect(en[key], key).not.toBe(zh[key]);
    }
  });
});

describe("a language switch repaints: the label fingerprint lives in the cache key", () => {
  it("optionsKey folds labels when present and stays label-free when absent", () => {
    const bare = optionsKey(BASE);
    expect(bare).toBe("~o01"); // the pre-R-17 stamp — partial option objects unchanged
    expect(optionsKey({ ...BASE, labels: ZH })).not.toBe(bare);
    expect(optionsKey({ ...BASE, labels: EN })).not.toBe(optionsKey({ ...BASE, labels: ZH }));
    // deterministic
    expect(optionsKey({ ...BASE, labels: ZH })).toBe(optionsKey({ ...BASE, labels: { ...ZH } }));
  });

  it("the same block under two languages yields two different DOM keys — patch rebuilds it", () => {
    const src = "```js\nx\n```\n";
    const zh = renderDoc(src, { ...BASE, labels: ZH }).blocks[0]!.key;
    const en = renderDoc(src, { ...BASE, labels: EN }).blocks[0]!.key;
    expect(zh).not.toBe(en);
  });
});

describe("the preview subtree never imports i18n (bundle rule)", () => {
  // The renderer/options/pipeline half of the preview must stay i18n-free so the
  // standalone export and the lazy chunk stay light; labels ride PreviewOptions.
  it.each(["../src/preview/renderer.ts", "../src/preview/blocks.ts", "../src/preview/options.ts"])(
    "%s has no i18n import",
    (rel) => {
      expect(read(rel)).not.toMatch(/from\s+["'][^"']*i18n/);
    },
  );
});

describe("keyboard reveal + ring live in preview.css (R-17, read as text)", () => {
  const css = read("../src/preview/preview.css");

  it("focus anywhere in a pre reveals the opacity-0 button", () => {
    expect(css).toMatch(/\.preview-doc pre:focus-within \.mditor-copy\s*\{\s*opacity:\s*1\s*;?\s*\}/);
  });

  it("the button gets the app's focus-visible ring (accent token, no invented colour)", () => {
    const m = /\.preview-doc \.mditor-copy:focus-visible\s*\{([^}]*)\}/.exec(css);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("outline: 2px solid var(--accent)");
    expect(m![1]).toContain("outline-offset: 2px");
    expect(m![1]).not.toMatch(/#[0-9a-fA-F]{3,8}/); // token-only (p0 contract shape)
  });

  it("the ring recipe matches the global tokens.css convention", () => {
    const tokens = read("../src/theme/tokens.css");
    const global = /:focus-visible\s*\{([^}]*)\}/.exec(tokens);
    expect(global).not.toBeNull();
    expect(global![1]).toContain("outline: 2px solid var(--accent)");
    expect(global![1]).toContain("outline-offset: 2px");
  });

  it("the metadata box styles exist and are token-only (R-04)", () => {
    const m = /\.preview-doc details\.mditor-meta\s*\{([^}]*)\}/.exec(css);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("var(--border)");
    expect(m![1]).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });
});
