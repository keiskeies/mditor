import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { commands, useRecent } from "../src/app/commands";
import { App } from "../src/App";
import { t } from "../src/i18n";
import {
  PALETTE_INPUT_H,
  PALETTE_ROW_H,
  PALETTE_MAX_ROWS,
  PALETTE_TOP_VH,
  PALETTE_WIDTH_PX,
  PALETTE_WIDTH_VW,
} from "../src/panels/paletteGeometry";

/**
 * FR-nav-03 (M7 slice 1, B58): 「命令面板 Ctrl+Shift+P：全部命令模糊过滤 + 最近使用置顶」
 *
 * Behavioural locks, in the order the spec states its clauses:
 *  - 全部命令: the candidate set is every registered command, not a curated short
 *    list, and §5's 「最多 12 行内滚」 is the list's *scroll height*, not a cap on
 *    rendered rows — arrow keys must reach the ranked tail (B58).
 *  - 模糊过滤: a non-contiguous subsequence still matches, and every matched
 *    character is marked (§5 QuickPanel 「高亮匹配段」).
 *  - 最近使用置顶: a used command ranks above never-used ones, even under a query.
 * Plus FR-nav-06: placeholder commands are greyed and inert here as well.
 *
 * Queries are Chinese because the default UI language is zh; assertions are on
 * command ids, so they hold in either dictionary.
 */

function openPalette() {
  fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
  return screen.getByTestId("cmd-input");
}

function rows(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".quick__list .quick__row"));
}

function resetStores() {
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
  useRecent.setState({ recent: [] }); // the recent store leaks across tests like settings does
}

beforeEach(() => {
  cleanup();
  resetStores();
  setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
});

describe("command palette (FR-nav-03)", () => {
  it("applies the §5.1 geometry to the live DOM, not just to the source", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    const shell = document.querySelector(".quick--cmd") as HTMLElement;
    const list = screen.getByTestId("cmd-list") as HTMLElement;
    const input = screen.getByTestId("cmd-input") as HTMLElement;
    // geometry travels as custom properties (app.css composes them); a literal
    // min() in an inline style would be dropped by jsdom, see commandPalette.tsx
    expect(shell.style.getPropertyValue("--pal-top")).toBe(`${PALETTE_TOP_VH}vh`);
    expect(shell.style.getPropertyValue("--pal-w")).toBe(`${PALETTE_WIDTH_PX}px`);
    expect(shell.style.getPropertyValue("--pal-w-vw")).toBe(`${PALETTE_WIDTH_VW}vw`);
    expect(input.style.height).toBe(`${PALETTE_INPUT_H}px`);
    // the viewport holds exactly MAX_ROWS whole rows and the list can scroll —
    // this is the difference between 「内滚」 and a truncated list (B58)
    const px = (v: string) => {
      const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v);
      if (!m) throw new Error(`expected a px length, got ${JSON.stringify(v)}`);
      return Number(m[1]);
    };
    expect(px(list.style.maxHeight)).toBe(PALETTE_MAX_ROWS * PALETTE_ROW_H);
    expect(list.style.overflowY).toBe("auto");
    expect(Number(list.dataset.maxRows)).toBe(PALETTE_MAX_ROWS);
    expect(px(list.style.maxHeight)).toBe(PALETTE_MAX_ROWS * Number(list.dataset.rowH));
  });

  it("empty query lists every registered command and says how many (全部命令)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const ids = commands.list().map((c) => c.id);
    expect(ids.length).toBeGreaterThan(30);
    openPalette();
    // a curated subset used to make a truncated list look complete
    await waitFor(() => expect(rows().length).toBe(ids.length));
    const shown = rows().map((r) => r.dataset.cmd);
    expect(new Set(shown).size).toBe(ids.length);
    for (const id of ids) expect(shown).toContain(id);
    expect(screen.getByTestId("cmd-count").textContent).toBe(t("palette.total", { n: ids.length }));
  });

  it("a non-contiguous subsequence matches and every matched char is highlighted", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    // 「转行」 is not a substring of 「转到行」 but is an ordered subsequence of it,
    // so a substring filter fails here => this proves fuzzy matching
    fireEvent.change(input, { target: { value: "转行" } });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const go = rows().find((r) => r.dataset.cmd === "view.gotoLine");
    expect(go, "view.gotoLine reachable by subsequence").toBeTruthy();
    const marked = Array.from(go!.querySelectorAll(".quick__hit")).map((h) => h.textContent);
    expect(marked.join("")).toBe("转行");
  });

  it("an impossible query empties the list instead of falling back to everything", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "zzzqqqxxx" } });
    await waitFor(() => expect(rows().length).toBe(0));
    // §5.6 gives 无结果 two lines (标题 + 说明), so the check is per line: the frozen
    // 标题 must stay exactly itself with the F-20 suggestion as a sibling.
    const list = screen.getByTestId("cmd-list");
    expect(list.querySelector(".quick__empty")!.textContent).toBe(t("palette.noMatch"));
    expect(screen.getByTestId("cmd-no-match-hint").textContent).toBe(t("palette.noMatchHint"));
    expect(screen.getByTestId("cmd-count").textContent).toBe(t("palette.total", { n: 0 }));
  });

  it("a recently run command is pinned first (最近使用置顶)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("view.wordWrap");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    // opening the palette is itself a command run, so it is the freshest recent;
    // the pinned block is the recents in most-recent-first order, then everything
    // that was never used. Freezing that shape is the point of this test.
    const ids = rows().map((r) => r.dataset.cmd as string);
    const recents = useRecent.getState().recent;
    expect(recents).toEqual(["view.commandPalette", "view.wordWrap"]);
    expect(ids.slice(0, recents.length)).toEqual(recents);
    const firstUnused = ids.findIndex((id) => !recents.includes(id));
    for (const id of recents) expect(ids.indexOf(id)).toBeLessThan(firstUnused);
  });

  it("a recent stays above a better fuzzy match on an unused command", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("view.zoomReset"); // 重置字号
    const input = openPalette();
    fireEvent.change(input, { target: { value: "字号" } }); // 放大/缩小/重置字号 all match
    await waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(3));
    const ids = rows().map((r) => r.dataset.cmd);
    expect(ids).toContain("view.zoomIn");
    expect(ids.indexOf("view.zoomReset")).toBe(0);
  });

  it("arrow keys walk past row 12: the 12-row figure is a scroll window, not a cap (B58)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    const total = commands.list().length;
    expect(total).toBeGreaterThan(14);
    for (let i = 0; i < 13; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    const on = rows().filter((r) => r.classList.contains("quick__row--on"));
    expect(on.length).toBe(1);
    expect(rows().indexOf(on[0]!)).toBe(13);
    expect(document.querySelector(".quick__list")).toHaveClass("quick__list");
  });

  it("ArrowUp clamps at the top and Enter runs the selected command", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    const total = commands.list().length;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(rows().filter((r) => r.classList.contains("quick__row--on"))[0]).toBe(rows()[0]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows().filter((r) => r.classList.contains("quick__row--on"))[0]).toBe(rows()[1]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows().filter((r) => r.classList.contains("quick__row--on"))[0]).toBe(rows()[2]);
    for (let i = 0; i < total; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows().filter((r) => r.classList.contains("quick__row--on"))[0]).toBe(rows()[total - 1]);
    // Enter on a specific, observable command: 自动换行 flips settings.wordWrap,
    // so this proves the selection actually ran (not merely that the panel closed)
    fireEvent.change(input, { target: { value: "自动换行" } });
    await waitFor(() => expect(rows().map((r) => r.dataset.cmd)).toContain("view.wordWrap"));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("cmd-palette")).not.toBeInTheDocument());
    expect(useUi.getState().quickPanel).toBeNull();
    expect(useSettings.getState().settings.wordWrap).toBe(false); // default true
    await waitFor(() => expect(rows()).toHaveLength(0));
  });

  it("placeholder commands are greyed, listed, and inert on Enter (FR-nav-06)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    const offRows = rows().filter((r) => r.dataset.enabled === "0");
    expect(offRows.map((r) => r.dataset.cmd)).toEqual(
      // B59 moved 切换缩略图 out of the placeholder list: it is a live command now
      expect.arrayContaining(["view.exportHtml"]),
    );
    for (const r of offRows) {
      expect(r.getAttribute("aria-disabled")).toBe("true");
      expect(r.className).toContain("quick__row--off");
    }
    const modeBefore = useMode.getState().mode;
    fireEvent.change(input, { target: { value: "导出" } });
    await waitFor(() => expect(rows().map((r) => r.dataset.cmd)).toContain("view.exportHtml"));
    fireEvent.keyDown(input, { key: "Enter" });
    // inert: the palette stays open rather than closing on a no-op
    expect(screen.getByTestId("cmd-palette")).toBeInTheDocument();
    expect(useMode.getState().mode).toBe(modeBefore);
  });

  it("切换缩略图 is a live row now: Enter flips the setting and closes (FR-ed-08)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "缩略图" } });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const row = rows().find((r) => r.dataset.cmd === "view.toggleMinimap")!;
    expect(row.dataset.enabled).toBe("1");
    expect(row.className).not.toContain("quick__row--off");
    const before = useSettings.getState().settings.showMinimap;
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("cmd-palette")).not.toBeInTheDocument());
    expect(useSettings.getState().settings.showMinimap).toBe(!before);
  });

  it("running a command from the palette records it as recent", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "新建文件" } });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const nw = rows().find((r) => r.dataset.cmd === "file.new")!;
    fireEvent.click(nw);
    await waitFor(() => expect(useTabs.getState().tabs.length).toBe(1));
    expect(useRecent.getState().recent[0]).toBe("file.new");
  });

  it("Escape closes it and a fresh open has no stale query", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "zzzqqqxxx" } });
    await waitFor(() => expect(rows().length).toBe(0));
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("cmd-palette")).not.toBeInTheDocument());
    const again = openPalette();
    expect(again).toHaveValue("");
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
  });
});
