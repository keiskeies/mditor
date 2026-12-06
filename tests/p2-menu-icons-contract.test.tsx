/**
 * F-21 契约 — 「菜单/工具栏缺少图标，纯文字扫描成本高」→「14px 线性图标 + 文本」
 * （《01》§3.3 F-21 / §5.1 「三段页签改为"图标 + 文本"，高度 32px」 / §5.4 「图标按钮
 * `aria-label`+tooltip」 / §5.7 「禁止在命令名中使用 emoji；图标与文本分离」）。
 *
 * 三件事各由一类断言证明：
 *   1. **渲染**：页签、树右键菜单、预览 `⋯` 与其弹层里的每一行，都在文本旁边画了一个
 *      `svg[data-glyph]`，而且图标是 `aria-hidden` —— 名称仍由文本承担，图标只是扫描锚点。
 *   2. **样式**（`css:false` 让组件测试看不到声明，只能在文本层面证明）：`.ico` 是 14px 的
 *      currentColor 描边，`.sidebar__tab` 的高度仍是 32。
 *   3. **命名**：凡是把图标当唯一可见内容的按钮，必须同时有 `aria-label` 与 `title`。这条
 *      是全局扫描（整个 shell 的 button），不是逐个点名 —— 否则下一个 `×` 又会溜过去。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useTabs, useUi, useMode } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useQuick } from "../src/fs/quickOpen";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useOutline } from "../src/app/stores";
import { runCommand } from "../src/app/commands";
import { t } from "../src/i18n";

// Through a variable, not a literal: Vite rewrites `new URL("<literal>", import.meta.url)`
// into an http asset URL, which `fileURLToPath` then refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const APP_CSS = read("../src/app.css");
const ICONS_TS = read("../src/panels/icons.tsx");
const DOC01 = read("../docs/design/01-体验优化设计文档.md");

const DOC = "# Alpha\n\npara one\n";

/** Strip comments: several files *quote* the glyph they replaced to explain the fix. */
const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** The last declaration block for `selector`, as a property map (last wins, like CSS). */
function declsFor(css: string, selector: string): Map<string, string> {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  let at = -1;
  for (;;) {
    const i = src.indexOf(selector + " {", at + 1);
    if (i < 0) break;
    at = i;
    const end = src.indexOf("}", i);
    for (const raw of src.slice(i + selector.length + 2, end).split(";")) {
      const k = raw.indexOf(":");
      if (k < 0) continue;
      const p = raw.slice(0, k).trim();
      const v = raw.slice(k + 1).trim();
      if (p && v) out.set(p, v);
    }
  }
  return out;
}

async function openWorkspace(): Promise<void> {
  useWorkspace.getState().setRoot("/Root");
  await waitFor(() => expect(screen.getByTestId("tree-alpha.md")).toBeTruthy());
}

beforeEach(async () => {
  __resetSessionGate();
  const b = createWebBridge({ seed: { "alpha.md": DOC, "beta.markdown": "# Beta\n" } });
  setBridge(b);
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null });
  useQuick.setState({ items: [], loading: false, truncated: false, scanRev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useOutline.getState().clear();
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", conflictDiff: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ */
/* 1. the sidebar tabs: 图标 + 文本 (§5.1 「三段页签」)                */
/* ------------------------------------------------------------------ */

describe("F-21 sidebar tabs draw a glyph beside the label", () => {
  it("each of the three tabs is icon + text, with the text as the whole name", async () => {
    render(<App />);
    await openWorkspace();
    const expectGlyph: Record<string, string> = {
      files: "folder",
      outline: "list",
      search: "search",
    };
    for (const k of ["files", "outline", "search"]) {
      const tab = screen.getByTestId(`sidebar-tab-${k}`);
      const svg = tab.querySelector("svg[data-glyph]");
      expect(svg, `tab ${k} has no glyph`).toBeTruthy();
      expect(svg!.getAttribute("data-glyph")).toBe(expectGlyph[k]);
      // 「图标与文本分离」: the glyph is decoration, so the accessible name stays the word.
      expect(svg!.getAttribute("aria-hidden")).toBe("true");
      expect(tab.textContent).toBe(t("sidebar." + k));
    }
  });

  it("switching a tab still works with the glyph inside the button", async () => {
    render(<App />);
    await openWorkspace();
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    expect(useUi.getState().sidebarTab).toBe("outline");
    expect(within(screen.getByTestId("sidebar")).queryByTestId("tree-alpha.md")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 2. the tree context menu: rows are 图标 + 文本                     */
/* ------------------------------------------------------------------ */

describe("F-21 tree context menu rows carry their glyph", () => {
  it("every row draws a stroke and keeps the label as its text", async () => {
    render(<App />);
    await openWorkspace();
    fireEvent.contextMenu(screen.getByTestId("tree-alpha.md"));
    const menu = await screen.findByTestId("ctxmenu");
    const rows = within(menu).getAllByRole("menuitem");
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const row of rows) {
      const svg = row.querySelector("svg[data-glyph]");
      expect(svg, `${row.getAttribute("data-testid")} has no glyph`).toBeTruthy();
      expect(svg!.getAttribute("aria-hidden")).toBe("true");
      // the row's text is the translated label only — no glyph character mixed in.
      const id = row.getAttribute("data-testid")!;
      const labelKey = {
        "ctx-new-file": "ctx.newFile",
        "ctx-new-folder": "ctx.newFolder",
        "ctx-rename": "cmd.rename",
        "ctx-remove": "cmd.remove",
        "ctx-reveal": "cmd.revealInFolder",
        "ctx-copy-path": "cmd.copyPath",
        "ctx-open-folder": "cmd.openFolder",
      }[id];
      if (labelKey) expect(row.textContent).toBe(t(labelKey));
    }
  });

  it("the glyphs still do their job: rename through the row that now has an icon", async () => {
    render(<App />);
    await openWorkspace();
    fireEvent.contextMenu(screen.getByTestId("tree-alpha.md"));
    const menu = await screen.findByTestId("ctxmenu");
    fireEvent.click(within(menu).getByTestId("ctx-rename"));
    const input = await screen.findByTestId("inline-prompt-input");
    expect((input as HTMLInputElement).value).toBe("alpha.md");
    fireEvent.keyDown(input, { key: "Escape" });
  });
});

/* ------------------------------------------------------------------ */
/* 3. the preview toolbar: the overflow trigger and its rows          */
/* ------------------------------------------------------------------ */

describe("F-21 preview overflow button and popup rows", () => {
  beforeEach(async () => {
    render(<App />);
    await openWorkspace();
    await openFile("/Root/alpha.md");
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
  });

  it("draws 复制/导出/打印 each with the glyph that names their kind", async () => {
    fireEvent.click(screen.getByTestId("preview-more"));
    const menu = screen.getByTestId("preview-more-menu");
    const expectGlyph: Record<string, string> = {
      "preview-copy-html": "copy",
      "preview-export-html": "export",
      "preview-print": "printer",
    };
    for (const [id, glyph] of Object.entries(expectGlyph)) {
      const row = within(menu).getByTestId(id);
      const svg = row.querySelector("svg[data-glyph]");
      expect(svg, `${id} has no glyph`).toBeTruthy();
      expect(svg!.getAttribute("data-glyph")).toBe(glyph);
      expect(row.querySelector(".menu__label")!.getAttribute("aria-hidden")).toBeNull();
    }
    // the label text is unchanged by the glyph (m12/m1 assert on it too)
    expect(within(menu).getByTestId("preview-print").textContent).toBe(t("preview.print"));
  });

  it("keeps the ⋯ trigger named in text, not by the U+22EF character", () => {
    const more = screen.getByTestId("preview-more");
    expect(more.querySelector("svg[data-glyph]")!.getAttribute("data-glyph")).toBe("dots");
    expect(more.getAttribute("aria-label")).toBe(t("preview.more"));
    expect(more.getAttribute("title")).toBe(t("preview.more"));
  });
});

/* ------------------------------------------------------------------ */
/* 4. every icon-only control: aria-label AND tooltip (§5.4)          */
/* ------------------------------------------------------------------ */

describe("F-21 no button draws an icon as its only content without a name and a tooltip", () => {
  /**
   * A button whose only visual content is an `svg` must carry both, per §5.4
   * 「图标按钮 `aria-label`+tooltip」. `title` alone would be the old bug (a tooltip is not
   * an accessible name in every AT), and `aria-label` alone leaves the sighted user with
   * a glyph and no explanation.
   */
  function offenders(): string[] {
    const bad: string[] = [];
    for (const btn of Array.from(document.querySelectorAll("button"))) {
      const svg = btn.querySelector("svg");
      if (!svg) continue;
      const hasText = (btn.textContent ?? "").trim().length > 0;
      if (hasText) continue;
      const id = btn.getAttribute("data-testid") ?? btn.className ?? "(unlabelled button)";
      if (!btn.getAttribute("aria-label")) bad.push(`${id}: no aria-label`);
      if (!btn.getAttribute("title")) bad.push(`${id}: no title`);
    }
    return bad;
  }

  it("the shell's icon-only buttons all name themselves twice", async () => {
    render(<App />);
    await openWorkspace();
    await openFile("/Root/alpha.md");
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
    await runCommand("find.inDoc");
    await waitFor(() => expect(screen.getByTestId("findbar")).toBeTruthy());
    expect(offenders()).toEqual([]);
  });

  it("same over the popup, the toast, the settings dialog and the conflict diff", async () => {
    render(<App />);
    await openWorkspace();
    await openFile("/Root/alpha.md");
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("preview-more"));
    expect(offenders()).toEqual([]);
    fireEvent.keyDown(window, { key: "Escape" });

    useUi.getState().toast({ kind: "success", msg: "hello" });
    await screen.findByRole("button", { name: t("common.close") });
    expect(offenders()).toEqual([]);

    await runCommand("view.settings");
    await screen.findByTestId("settings");
    expect(offenders()).toEqual([]);
    fireEvent.click(screen.getByTestId("settings-x"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());

    useUi.getState().openConflictDiff({ tabId: "t", path: "/Root/alpha.md", local: "a\n", disk: "b\n" });
    await screen.findByTestId("conflict-diff-close");
    expect(offenders()).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* 5. the style contract: one 14px stroke system, sizes unpinned→kept  */
/* ------------------------------------------------------------------ */

describe("F-21 style contract", () => {
  it("`.ico` is the 14px currentColor stroke every new glyph rides", () => {
    const d = declsFor(APP_CSS, ".ico");
    expect(d.get("width")).toBe("14px");
    expect(d.get("height")).toBe("14px");
    expect(d.get("stroke")).toBe("currentColor");
    expect(d.get("fill")).toBe("none");
    // Same stroke weight as `.tree__icon` (§5.4 「TreeRow 图标 14」), so a tree glyph and a
    // menu glyph are one drawing rather than two families.
    expect(d.get("stroke-width")).toBe(declsFor(APP_CSS, ".tree__icon").get("stroke-width"));
  });

  it("the tabs keep the 32px height §5.1 pins, glyph included", () => {
    expect(declsFor(APP_CSS, ".sidebar__tab").get("height")).toBe("32px");
    const docLine = DOC01.split(/\r\n|\n/).find((l) => l.includes("三段页签"));
    expect(docLine, "《01》 no longer states the 三段页签 rule").toContain("32px");
    expect(docLine).toContain("图标 + 文本");
  });
});

/* ------------------------------------------------------------------ */
/* 6. 禁止在命令名中使用 emoji；图标与文本分离 (§5.7)                  */
/* ------------------------------------------------------------------ */

describe("F-21 no control is labelled with a character or an emoji", () => {
  it("the panels that used to print ✕ × ⋯ now print nothing", () => {
    const files = [
      "../src/panels/sidebar.tsx",
      "../src/panels/findBar.tsx",
      "../src/panels/searchPanel.tsx",
      "../src/panels/statusbar.tsx",
      "../src/panels/settings.tsx",
      "../src/panels/conflictDiff.tsx",
      "../src/panels/tabs.tsx",
      "../src/preview/PreviewPane.tsx",
    ];
    // U+2715 ✕, U+00D7 ×, U+22EF ⋯, U+2716 and the emoji blocks F-13 already bans.
    const glyph = /[✕×⋯✖\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
    for (const rel of files) {
      const src = code(read(rel));
      expect(src, `${rel} still renders a text glyph as a control`).not.toMatch(glyph);
    }
  });

  it("the icon set covers every kind the new rows ask for", () => {
    for (const kind of ["dots", "close", "search", "list", "pencil", "trash", "copy", "export", "printer", "folder", "folder-open"]) {
      expect(ICONS_TS, `icons.tsx lost the ${kind} glyph`).toContain(`"${kind}"`);
    }
    // one grid for every size: a 14px tab glyph and a 22px mobile glyph are one drawing.
    expect(ICONS_TS).toMatch(/viewBox="0 0 24 24"/);
  });
});
