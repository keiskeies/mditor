/**
 * Find-bar anchoring (优化设计文档 §3.2 F-14, §6.1 Phase 0 「查找条定位」).
 *
 * F-14: 「双栏模式按 Ctrl+F 后，查找条定位在 .editor-area 右上角，直接盖住预览的
 * “跟随滚动/居中排版/复制 HTML”」. The fix is not a smaller bar or a different offset —
 * it is a different *containing block*. §5.1.3/doc 00 §9 keep the same numbers (「距编辑器
 * 顶 8px 右 18px」); what changes is that 「编辑器」 now means the editor pane, so in 双栏
 * the bar sits over the text half and the preview toolbar stays reachable.
 *
 * Two halves, because the bug was geometry:
 *  - The stylesheet half says the bar is `position: absolute` and its containing block is
 *    declared `position: relative`. Absolute positioning resolves against the *nearest
 *    positioned ancestor*, so the guarantee lives in a declaration two rules away from the
 *    one being positioned; deleting `.editor-area__pane { position: relative }` would move
 *    the bar back over the preview without touching a line of `.findbar`.
 *  - The DOM half says the bar is rendered *inside* the text half and as a sibling of the
 *    CodeMirror host. Both matter: as a child of the host it would be clipped by that
 *    box's `overflow: hidden` and would scroll with the document, and as a child of
 *    `.editor-area` it is back on top of the toolbar.
 *
 * jsdom has no layout, so "does not cover" is proven structurally (the bar cannot reach a
 * box it is not a sibling of) rather than by intersecting rectangles — that stays with the
 * runtime-style assertions in §6.5.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useTabs, useMode, useUi, useOutline } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { runCommand } from "../src/app/commands";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");
const DOC00 = read("../docs/design/00-设计需求文档.md");

/* ------------------------------------------------------------------ */
/* the numbers the docs fix                                            */
/* ------------------------------------------------------------------ */

/** F-14's own sentence, so a reworded doc forces a look at this file. */
const F14_LINE = (() => {
  const lines = DOC01.split(/\r\n|\n/);
  const head = lines.findIndex((l) => l.startsWith("#### F-14 "));
  if (head < 0) throw new Error("F-14 has no heading in doc 01 any more");
  const body = lines.slice(head + 1, head + 8).find((l) => l.includes("**建议**"));
  if (!body) throw new Error("F-14 has no 建议 line any more");
  return body;
})();

/** doc 00 §9's 查找条 row: 「距编辑器顶 8px 右 18px」. */
const FIND_ROW = (() => {
  const row = DOC00.split(/\r\n|\n/).find((l) => l.startsWith("| 查找条 |"));
  if (!row) throw new Error("doc 00 has no 「查找条」 layout row any more");
  return row;
})();

const docTop = Number(/距编辑器顶\s*(\d+)px/.exec(FIND_ROW)![1]);
const docRight = Number(/右\s*(\d+)px/.exec(FIND_ROW)![1]);

/* ------------------------------------------------------------------ */
/* a small CSS reader (same shape as tests/p0-target-size.test.ts)      */
/* ------------------------------------------------------------------ */

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Top-level rules; `@media` bodies re-scanned so an override wins as the cascade does. */
function rules(css: string): { selectors: string[]; props: Map<string, string> }[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { selectors: string[]; props: Map<string, string> }[] = [];
  let i = 0;
  let preludeStart = 0;
  while (i < src.length) {
    if (src[i] !== "{") {
      i++;
      continue;
    }
    const prelude = norm(src.slice(preludeStart, i));
    let j = i + 1;
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      j++;
    }
    const body = src.slice(i + 1, Math.max(i + 1, j - 1));
    if (prelude.startsWith("@")) {
      if (prelude.startsWith("@media")) out.push(...rules(body));
    } else if (prelude) {
      const props = new Map<string, string>();
      for (const raw of body.split(";")) {
        const k = raw.indexOf(":");
        if (k < 0) continue;
        const p = norm(raw.slice(0, k));
        const v = norm(raw.slice(k + 1));
        if (p && v) props.set(p, v);
      }
      out.push({
        selectors: prelude
          .split(",")
          .map(norm)
          .filter(Boolean),
        props,
      });
    }
    i = j;
    preludeStart = j;
  }
  return out;
}

/** The winning declaration of `prop` for an exact selector. */
function decl(selector: string, prop: string): string | undefined {
  const want = norm(selector);
  let found: string | undefined;
  for (const r of rules(APP_CSS)) {
    if (r.selectors.includes(want)) {
      const v = r.props.get(prop);
      if (v !== undefined) found = v;
    }
  }
  return found;
}

function px(selector: string, prop: string): number | undefined {
  const v = decl(selector, prop);
  const m = v === undefined ? null : /^(-?\d+(?:\.\d+)?)px$/.exec(v);
  return m ? Number(m[1]) : undefined;
}

/* ------------------------------------------------------------------ */
/* the mount                                                           */
/* ------------------------------------------------------------------ */

const DOC = "# Alpha\n\nbody text\n\n## Beta\n\nmore\n";

async function mountSplit(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
  fireEvent.click(screen.getByTestId("mode-split"));
  await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
  await runCommand("find.inDoc");
  await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
}

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useOutline.getState().clear();
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [] });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* the docs still say 8/18                                             */
/* ------------------------------------------------------------------ */

describe("F-14 keeps the documented offsets", () => {
  it("so the fix is a new anchor, not a nudged position", () => {
    // The whole point of F-14: 「保持右上 8/18px 间距」. If these numbers drift, either
    // the doc moved (then this file needs re-reading) or the bar was pushed aside with
    // margins, which fixes 双栏 by breaking 源码.
    expect(F14_LINE).toContain("8/18px");
    expect(docTop).toBe(8);
    expect(docRight).toBe(18);
    expect(decl(".findbar", "position")).toBe("absolute");
    expect(px(".findbar", "top")).toBe(docTop);
    expect(px(".findbar", "right")).toBe(docRight);
    // The bar is 420px wide, so on a narrow pane the offsets have to survive: 18px of
    // slack on each side is what keeps `right` honest instead of clipping.
    expect(decl(".findbar", "max-width")).toBe(`calc(100% - ${docRight * 2}px)`);
  });
});

/* ------------------------------------------------------------------ */
/* the containing block                                                */
/* ------------------------------------------------------------------ */

describe("the find bar hangs from the editor pane (§3.2 F-14 建议)", () => {
  it("the pane is the nearest positioned ancestor", () => {
    // Without this declaration the bar resolves against `.editor-area` again — the exact
    // box F-14 names — and the test below would still pass, which is why the CSS half
    // exists alongside the DOM half.
    expect(decl(".editor-area__pane", "position")).toBe("relative");
    // A flex item that may shrink below its content, or the pane stops being the text
    // half the split ratio divides (§6.3 drag writes the inline `flex` here).
    expect(decl(".editor-area__pane", "display")).toBe("flex");
    expect(decl(".editor-area__pane", "flex")).toBe("1");
    // Unitless zero, so compared as written rather than through the px helper.
    expect(decl(".editor-area__pane", "min-width")).toBe("0");
    expect(decl(".editor-area__pane", "min-height")).toBe("0");
  });

  it(".editor-area is no longer a positioning context", () => {
    // Deleting this is the regression, not an addition: `.editor-area` is the box that
    // spans editor + minimap + divider + preview, so while it is `position: relative`
    // the find bar can never be scoped to the text half. Nothing else in the stylesheet
    // positions against it (the conflict panel rides `.quickmask`, which is `fixed`).
    expect(decl(".editor-area", "position") ?? null).toBeNull();
    expect(APP_CSS).not.toMatch(/\.editor-area\s*\{[^}]*position:\s*relative/);
  });

  it("the CodeMirror host is not the anchor", () => {
    // The host is the half's whole box: `overflow: hidden` would clip a 34px bar whose
    // replace row is open, and an overlay inside a scroll container travels with the
    // document. Hence the separate `.editor-area__pane` element.
    expect(decl(".editor-area__cm", "overflow")).toBe("hidden");
    expect(decl(".editor-area__cm", "position") ?? null).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* the rendered tree (双栏 = 左半)                                     */
/* ------------------------------------------------------------------ */

describe("双栏: the find bar is inside the text half, not over the preview", () => {
  it("the bar's pane is a sibling of the preview pane and holds only the editor", async () => {
    await mountSplit();
    const bar = screen.getByTestId("findbar");
    const pane = screen.getByTestId("editor-pane");
    const preview = screen.getByTestId("preview-pane");
    const toolbar = screen.getByTestId("preview-toolbar");

    expect(pane.contains(bar)).toBe(true);
    // The three buttons in 图 10 (跟随滚动 / 居中排版 / 复制 HTML) live in the toolbar;
    // disjoint subtrees means the bar cannot be drawn over them in any mode.
    expect(pane.contains(toolbar)).toBe(false);
    expect(pane.contains(preview)).toBe(false);
    expect(preview.contains(bar)).toBe(false);
    // …and the pane is a real sibling inside the split row, not a leftover absolutely
    // positioned child of `.editor-area`.
    const split = screen.getByTestId("editor-split");
    const kids = Array.from(split.children);
    expect(kids).toContain(pane);
    expect(kids).toContain(preview);
    expect(kids.indexOf(pane)).toBeLessThan(kids.indexOf(preview));
    expect(pane.parentElement).toBe(split);
    // the host is inside the pane (see the DOM-order contract in m7-minimap-app)
    expect(pane.contains(screen.getByTestId("editor-input"))).toBe(true);
  });

  it("the bar is a sibling of the CodeMirror host, so it is neither clipped nor scrolled", async () => {
    await mountSplit();
    const bar = screen.getByTestId("findbar");
    const host = screen.getByTestId("editor-input");
    expect(bar.parentElement).toBe(screen.getByTestId("editor-pane"));
    expect(host.parentElement).toBe(bar.parentElement);
    expect(bar.parentElement).not.toBe(host);
  });

  it("源码 mode keeps the same anchor, so the bar just gets the full width", async () => {
    // The other half of 「源码/直出为整宽；双栏为左半」: one anchor, two widths, no
    // mode-specific CSS. If a second mount point were introduced for 源码, F-14 is back.
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await openFile("/Root/alpha.md");
    await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
    expect(screen.getByTestId("editor-area").getAttribute("data-mode")).toBe("source");
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    const pane = screen.getByTestId("editor-pane");
    expect(pane.contains(screen.getByTestId("findbar"))).toBe(true);
    expect(screen.queryByTestId("preview-pane")).toBeNull();
  });

  it("the replace row grows the bar downwards inside the same pane", async () => {
    // §5.1.3: 「替换行 +34px」. The bar gets taller, so this is the case where an
    // anchored-but-clipped overlay would lose its second row. The anchor must not change
    // when the panel does.
    await mountSplit();
    expect(screen.getByTestId("findbar").className).not.toContain("findbar--replace");
    await runCommand("find.replace");
    await waitFor(() => expect(screen.getByTestId("findbar-replace")).toBeTruthy());
    expect(screen.getByTestId("findbar").className).toContain("findbar--replace");
    expect(screen.getByTestId("editor-pane").contains(screen.getByTestId("findbar"))).toBe(true);
  });
});
