import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import design01 from "../docs/design/01-体验优化设计文档.md?raw";
import design02 from "../docs/design/02-页面设计稿.md?raw";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import geomSrc from "../src/panels/paletteGeometry.ts?raw";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useTabs, useUi, useMode, useEditorInfo } from "../src/app/stores";
import { EMPTY_DOC_LENGTH } from "../src/app/docLength";
import { commands, useRecent } from "../src/app/commands";
import { bindingsForStyle } from "../src/app/keymapModel";
import { chordFor } from "../src/app/welcomeLayout";
import { primeChordPlatform, getCachedChordPlatform } from "../src/app/chordPlatform";
import { App } from "../src/App";
import { t } from "../src/i18n";
import { MENUS } from "../src/panels/menuBar";
import { groupOfCommand } from "../src/panels/paletteIa";
import { PALETTE_GROUP_H, PALETTE_RECENT_ROWS } from "../src/panels/paletteGeometry";

/**
 * `app.css` is read from disk, not imported: vitest runs with `css:false`, so a
 * `?raw` CSS import resolves to an empty string here (p0-theme-tokens.test.ts does
 * the same for the same reason). The path goes through a variable because Vite
 * rewrites `new URL("<literal>", import.meta.url)` into an http asset URL, which
 * `fileURLToPath` then refuses.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const appCss = read("../src/app.css");

/**
 * F-20 (《01》 §5.4 「命令面板增强」 + §5.6 「命令面板无结果」):
 *
 *  - 按类别分组：文件 / 编辑 / 查找 / 视图 / 转到 / 帮助, headers labelled from `menu.*`
 *    so the palette cannot drift away from the menu bar (技术债 6's disease, preventive form).
 *  - 每行右侧显示快捷键（来自同一 keymap，避免硬编码）— asserted by changing the platform
 *    and watching the printed chord change, which a hardcoded string cannot do.
 *  - 空查询时先显示「最近使用」(4–6 条). §5.1's frozen row contract (every command listed
 *    exactly once, 共 N 条命令) decides *how*: the block moves those rows to the front,
 *    it does not duplicate them.
 *  - 无结果时给出建议 + 页脚提示随平台显示 ⌘/Ctrl.
 *
 * The ARIA half (headers must not become options; ↑↓ skips them) is locked by
 * tests/p0-aria.test.tsx — here it is the information architecture.
 */

function openPalette() {
  fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
  return screen.getByTestId("cmd-input");
}

function rows(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".quick__list .quick__row"));
}

/** Rendered children in DOM order: category headers and command rows interleaved. */
function children(): Element[] {
  return Array.from(screen.getByTestId("cmd-list").children);
}

function headers(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".quick__group"));
}

/**
 * `{command: headerLabel}` read back off the rendered block structure, plus the set of
 * commands the 最近使用 block holds. They come back together because a relocated recent
 * is legitimately *not* under its own category — 保存文件 sits at the top and its 文件
 * block does not repeat it, since §5.1 lists each command exactly once.
 */
function blocks(): { byCategory: Map<string, string>; recents: Set<string> } {
  const byCategory = new Map<string, string>();
  const recents = new Set<string>();
  let current: string | null = null;
  for (const child of children()) {
    if (child.classList.contains("quick__group")) {
      current = child.textContent;
      continue;
    }
    const cmd = (child.querySelector(".quick__row") as HTMLButtonElement | null)?.dataset.cmd;
    if (!cmd || !current) continue;
    if (current === t("palette.recents")) recents.add(cmd);
    else byCategory.set(cmd, current);
  }
  return { byCategory, recents };
}

/** `{command: menuLabelKey}` for every command the menu bar offers. */
const MENU_LABEL = new Map<string, string>();
for (const m of MENUS) for (const it of m.items) if (it.command) MENU_LABEL.set(it.command, m.labelKey);

beforeEach(() => {
  cleanup();
  primeChordPlatform(null);
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useEditorInfo.setState({ line: 1, col: 1, length: EMPTY_DOC_LENGTH });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: true });
  useRecent.setState({ recent: [] });
  setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
});

afterEach(() => {
  cleanup();
  primeChordPlatform(null); // the platform cache is module state; do not leak it
});

describe("the empty palette is grouped by category (F-20 §5.4)", () => {
  it("leads with 最近使用, then the menu categories in menu-bar order", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("view.wordWrap");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));

    expect(screen.getByTestId("cmd-list").dataset.grouped).toBe("1");
    // 「最近使用」 then 文件 / 编辑 / 查找 / 视图 / 转到 / 帮助 — §5.4's list, in the order
    // the menu bar itself uses.
    expect(headers().map((h) => h.textContent)).toEqual([
      t("palette.recents"),
      ...MENUS.map((m) => t(m.labelKey)),
    ]);
  });

  it("puts every command under the header of the category its menu row is in", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));

    // Placement comes off the DOM, not off a data attribute the component controls.
    const { byCategory, recents } = blocks();
    expect(byCategory.size).toBeGreaterThan(20); // anti-vacuity: the walk found rows
    expect(recents.size).toBeGreaterThan(0); // opening the panel recorded one recent
    let checked = 0;
    for (const [cmd, labelKey] of MENU_LABEL) {
      if (!commands.get(cmd)) continue; // 一级标题 … 六级标题 register per level
      if (recents.has(cmd)) continue; // moved to the top block, not lost
      expect(byCategory.get(cmd), `${cmd} is not under its own menu`).toBe(t(labelKey));
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("gives the palette-only commands a category instead of an 其他 bucket", async () => {
    // search.run/cancel, tab.next/prev and view.exportHtml have no menu row. They are
    // still commands, and an 「其他」 block would mean paletteIa.ts stopped covering the
    // registry — the group view would no longer be a complete table of contents.
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
    expect(headers().map((h) => h.textContent)).not.toContain(t("palette.other"));
    for (const c of commands.list()) {
      const group = groupOfCommand(c.id);
      expect(group, `${c.id} has no category`).toBeTruthy();
      expect(MENUS.map((m) => m.id)).toContain(group);
    }
    const { byCategory } = blocks();
    expect(byCategory.get("view.exportHtml")).toBe(t("menu.file"));
    expect(byCategory.get("tab.next")).toBe(t("menu.file"));
    expect(byCategory.get("search.run")).toBe(t("menu.find"));
  });

  it("never prints a header with nothing under it", async () => {
    // 帮助's only command is a plausible recent; when it moves up, the block has to
    // disappear with it rather than leave a title dangling over the next category.
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("help.about");
    openPalette();
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
    const kids = children();
    for (let i = 0; i < kids.length; i++) {
      if (!kids[i]!.classList.contains("quick__group")) continue;
      const next = kids[i + 1];
      expect(next, `header "${kids[i]!.textContent}" renders with no row after it`)
        .toBeTruthy();
      expect(next!.classList.contains("quick__group"), `empty block: ${kids[i]!.textContent}`).toBe(false);
    }
  });

  it("lists every command exactly once and counts them (§5.1 + FR-nav-03 绝不截断)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("view.wordWrap");
    openPalette();
    const ids = commands.list().map((c) => c.id);
    await waitFor(() => expect(rows().length).toBe(ids.length));
    // no duplicates: the recents block relocates, it does not repeat
    const shown = rows().map((r) => r.dataset.cmd);
    expect(new Set(shown).size).toBe(ids.length);
    // 共 N 条命令 counts commands, not rendered children — headers must not inflate it
    expect(screen.getByTestId("cmd-count").textContent).toBe(t("palette.total", { n: ids.length }));
  });

  it("a typed query drops the headers and scores only the matches", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "字号" } });
    await waitFor(() => expect(rows().length).toBeGreaterThan(1));
    expect(headers()).toHaveLength(0);
    expect(screen.getByTestId("cmd-list").dataset.grouped).toBeUndefined();
    const shown = rows().map((r) => r.dataset.cmd);
    expect(shown).toEqual(expect.arrayContaining(["view.zoomIn", "view.zoomOut", "view.zoomReset"]));
    expect(screen.getByTestId("cmd-count").textContent).toBe(t("palette.total", { n: shown.length }));
  });

  it("↑↓ steps one command per press with headers interleaved (F-11 stays wired)", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("view.wordWrap");
    const input = openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(6));
    // Two headers sit inside the first ten children; an index that counted rendered
    // children instead of rows would land on a header or skip a command.
    const order = rows();
    for (let i = 1; i <= 5; i++) {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      const on = rows().filter((r) => r.classList.contains("quick__row--on"));
      expect(on).toHaveLength(1);
      expect(on[0]).toBe(order[i]);
      expect(on[0]?.getAttribute("aria-selected")).toBe("true");
    }
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(rows().filter((r) => r.classList.contains("quick__row--on"))[0]).toBe(order[4]);
  });
});

describe("the accelerator column comes from the live keymap (F-20 §5.4)", () => {
  it("prints the bound chord on the right of the row, spelled for the platform", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const row = rows().find((r) => r.dataset.cmd === "view.commandPalette")!;
    const chip = row.querySelector(".chord")!;
    expect(chip.getAttribute("data-platform")).toBe(getCachedChordPlatform());
    expect(chip.getAttribute("aria-label")).toBe("Ctrl + Shift + P");
    expect(Array.from(chip.querySelectorAll(".chord__key")).map((k) => k.textContent)).toEqual([
      "Ctrl",
      "Shift",
      "P",
    ]);
    // the column holds it, not the label — inside the label the chip would drift with
    // the title length instead of lining up on the right edge
    expect(chip.closest(".quick__accel")).toBeTruthy();
    expect(row.querySelector(".quick__label")!.contains(chip)).toBe(false);
  });

  it("a mac host prints the glyph cluster instead of Ctrl", async () => {
    primeChordPlatform("macos");
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const chip = rows().find((r) => r.dataset.cmd === "view.commandPalette")!.querySelector(".chord")!;
    expect(chip.textContent).toBe("⌘⇧P");
    expect(chip.getAttribute("data-platform")).toBe("macos");
  });

  it("follows the keymapStyle setting rather than a frozen string", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const bindings = bindingsForStyle(useSettings.getState().settings.keymapStyle);
    const expected = chordFor("view.quickOpen", bindings, getCachedChordPlatform());
    expect(expected).toBeTruthy();
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const chip = rows().find((r) => r.dataset.cmd === "view.quickOpen")!.querySelector(".chord")!;
    // one `.chord__key` per `+`-separated part: the printed text is the chord without its
    // separators while `aria-label` keeps them
    expect(chip.getAttribute("aria-label")).toBe(expected.split("+").join(" + "));
  });

  it("shows a chip for exactly the commands the live keymap binds", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
    const bound = new Set(bindingsForStyle(useSettings.getState().settings.keymapStyle).map((b) => b.command));
    expect(bound.size).toBeGreaterThan(10); // anti-vacuity both ways
    for (const r of rows()) {
      expect(!!r.querySelector(".chord"), `${r.dataset.cmd} chip vs binding mismatch`).toBe(
        bound.has(r.dataset.cmd!),
      );
      expect(r.querySelectorAll(".chord").length).toBeLessThanOrEqual(1);
      expect(r.querySelector(".quick__accel"), `${r.dataset.cmd} has no accelerator column`).toBeTruthy();
    }
  });

  it("leaves the column empty for an unbound command instead of inventing a chord", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    // 清理行尾空格 has no binding in either preset and deliberately no `accel:` in the menu bar.
    const bindings = bindingsForStyle(useSettings.getState().settings.keymapStyle);
    expect(bindings.some((b) => b.command === "edit.trimTrailingWhitespace")).toBe(false);
    const row = rows().find((r) => r.dataset.cmd === "edit.trimTrailingWhitespace")!;
    expect(row).toBeTruthy();
    expect(row.querySelector(".chord")).toBeNull();
    expect(row.querySelector(".quick__accel")!.textContent).toBe("");
  });
});

describe("recents lead the empty palette (F-20 §5.4 「先显示最近使用」)", () => {
  it("caps the block at PALETTE_RECENT_ROWS and leaves the overflow in its category", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    // 8 recents into a 6-row block: 「4–6 条」 is the block's size, and the ones it cannot
    // show must still be reachable — truncating them away would break FR-nav-03.
    useRecent.setState({
      recent: [
        "view.wordWrap",
        "file.save",
        "view.zoomIn",
        "view.zoomOut",
        "find.inDoc",
        "edit.undo",
        "help.about",
        "view.toggleSidebar",
      ],
    });
    openPalette(); // opening the palette is itself a run, so it becomes the freshest
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));

    const recents = useRecent.getState().recent;
    expect(recents.length).toBeGreaterThan(PALETTE_RECENT_ROWS);
    expect(headers()[0]!.textContent).toBe(t("palette.recents"));
    expect(rows().slice(0, PALETTE_RECENT_ROWS).map((r) => r.dataset.cmd)).toEqual(
      recents.slice(0, PALETTE_RECENT_ROWS),
    );
    const overflow = recents.slice(PALETTE_RECENT_ROWS);
    expect(overflow.length).toBeGreaterThan(0);
    const ids = rows().map((r) => r.dataset.cmd);
    for (const id of overflow) expect(ids).toContain(id);
    // and they land in their own category, not in a second recents run
    const { byCategory } = blocks();
    for (const id of overflow) expect(byCategory.get(id), `${id} lost its category`).toBeTruthy();
  });

  it("moves a recent out of its category instead of listing it twice", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    useRecent.getState().push("help.about");
    openPalette();
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
    const ids = rows().map((r) => r.dataset.cmd);
    expect(ids.filter((id) => id === "help.about")).toHaveLength(1);
    // the freshest recent (opening the panel ran 命令面板 itself) leads the list
    expect(ids[0]).toBe("view.commandPalette");
    expect(ids[1]).toBe("help.about");
  });

  it("shows exactly the one known recent on a first-ever open", async () => {
    // `view.commandPalette` is pushed by the run that opened the panel; the point is that
    // nothing else is invented, and the registry is still complete.
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    await waitFor(() => expect(rows().length).toBe(commands.list().length));
    expect(headers()[0]!.textContent).toBe(t("palette.recents"));
    expect(rows()[0]!.dataset.cmd).toBe("view.commandPalette");
  });
});

describe("no-match suggestion and platform footer (F-20 §5.4/§5.6)", () => {
  it("offers the §5.6 suggestion under the frozen 标题, and both vanish on a hit", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    const input = openPalette();
    fireEvent.change(input, { target: { value: "zzzqqqxxx" } });
    await waitFor(() => expect(rows().length).toBe(0));
    // Two lines: §5.6's 标题 column freezes 「没有匹配的命令」 (≤12 字) and its 说明 column
    // is the suggestion, so merging them would rewrite the frozen title.
    expect(screen.getByTestId("cmd-list").querySelector(".quick__empty")!.textContent).toBe(t("palette.noMatch"));
    const hint = screen.getByTestId("cmd-no-match-hint");
    expect(hint.textContent).toBe(t("palette.noMatchHint"));
    // structure, not another option — the listbox owns its options
    expect(hint.getAttribute("role")).toBe("presentation");

    fireEvent.change(input, { target: { value: "字号" } });
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(screen.queryByTestId("cmd-no-match-hint")).toBeNull();
  });

  it("spells the quick-open suffix ⌘/Ctrl like every other printed chord", async () => {
    const bindings = bindingsForStyle(DEFAULT_SETTINGS.keymapStyle);
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    const total = t("palette.total", { n: commands.list().length });
    const win = chordFor("view.quickOpen", bindings, "windows");
    expect(win).toBe("Ctrl+P");
    expect(screen.getByTestId("cmd-foot").textContent).toBe(
      total + t("palette.hint") + " · " + t("palette.hintQuick", { quick: win }),
    );

    cleanup();
    primeChordPlatform("macos");
    render(<App />);
    await screen.findByTestId("app-shell");
    openPalette();
    const mac = chordFor("view.quickOpen", bindings, "macos");
    expect(mac).toBe("⌘P");
    const foot = screen.getByTestId("cmd-foot").textContent!;
    expect(foot).toContain(t("palette.hintQuick", { quick: mac }));
    expect(foot).not.toContain("Ctrl");
  });

  it("has nothing to suffix when quick-open is unbound", () => {
    // The dictionary takes {quick} as a variable, so an unbound quick-open must omit the
    // suffix rather than print 「 快速打开」 behind an empty key. Both presets bind Mod+P,
    // so what is checkable without rewriting the binding table is the precondition the
    // component's conditional rests on.
    const bindings = bindingsForStyle(useSettings.getState().settings.keymapStyle);
    expect(bindings.some((b) => b.command === "view.quickOpen")).toBe(true);
    expect(chordFor("view.quickOpen", bindings.filter((b) => b.command !== "view.quickOpen"), "windows")).toBe("");
  });
});

/* ------------------------------------------------------------------ */
/* §5.4 as a contract (裁决 19: the numbers live in the TS module)      */
/* ------------------------------------------------------------------ */

/** The §5.4 「命令面板增强」 bullet list, read out of the design doc itself. */
function specBullets(): string[] {
  const lines = design01.split(/\r\n|\n/);
  const start = lines.findIndex((l) => l.trim() === "#### 命令面板增强");
  expect(start, "《01》 has no 命令面板增强 section").toBeGreaterThan(-1);
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(l)) break;
    if (l.startsWith("- ")) out.push(l.slice(2).trim());
  }
  expect(out.length).toBeGreaterThanOrEqual(5);
  return out;
}

/**
 * The 「最近使用」 band from the spec bullet. The doc quotes 最近使用 with typographic
 * quotes (“ ”), not the 「」 used elsewhere, so the quote class is tolerant — otherwise
 * the regex silently stops matching when the dictionary style is normalised.
 */
const RECENTS_BAND = /最近使用[“”"]?（(\d+)–(\d+) 条）/;

describe("§5.4 numbers and strings stay in their declared places", () => {
  it("the spec still states the figures this suite is built on", () => {
    const b = specBullets().join("\n");
    // anti-vacuity: if the doc rewords these, the constant comparisons below must be
    // re-read by a human rather than pass unnoticed.
    expect(b).toContain("按类别分组");
    expect(b).toMatch(/组标题\s*12px\s*大写、`--fg-dim`/);
    expect(b).toMatch(/来自同一\s*keymap/);
    expect(b).toMatch(RECENTS_BAND);
    expect(b).toMatch(/页脚提示随平台显示\s*`⌘`\/`Ctrl`/);
  });

  it("paletteGeometry.ts carries the §5.4 figures, number for number", () => {
    const b = specBullets().join("\n");
    const band = RECENTS_BAND.exec(b);
    expect(band, "《01》 states no 最近使用 range").toBeTruthy();
    const lo = Number(band![1]);
    const hi = Number(band![2]);
    // the cap is the spec's upper bound; the 组标题 size is frozen at 12px by the same
    // bullet that names --fg-dim
    expect(PALETTE_RECENT_ROWS).toBe(hi);
    expect(PALETTE_RECENT_ROWS).toBeGreaterThanOrEqual(lo);
    expect(PALETTE_RECENT_ROWS).toBeLessThanOrEqual(hi);
    const groupFs = /export const PALETTE_GROUP_FS = (\d+)/.exec(geomSrc)![1];
    expect(Number(groupFs)).toBe(Number(/组标题\s*(\d+)px/.exec(b)![1]));
  });

  it("《02》's accelerator column is the one app.css paints", () => {
    // 「快捷键 | 右对齐，10px 等宽」 — right alignment, mono, and the size from the module.
    expect(design02).toMatch(/快捷键\s*\|\s*右对齐，(\d+)px 等宽/);
    const accel = /\.quick__accel\s*\{([^}]*)\}/.exec(appCss);
    expect(accel, "app.css has no .quick__accel rule").toBeTruthy();
    const body = accel![1]!;
    expect(body).toMatch(/margin-left:\s*auto/);
    expect(body).toMatch(/font-family:\s*var\(--font-mono\)/);
    // the chips must print at the spec's size, not at .chord__key's own 10.5px
    expect(appCss).toMatch(/\.quick__accel\s+\.chord__key\s*\{\s*font-size:\s*inherit/);
    expect(/export const PALETTE_ACCEL_FS = (\d+)/.exec(geomSrc)![1]).toBe("10");
  });

  it("the header height sits inside 《02》's 组标题 band", () => {
    // 《02》 §5 「分组 | 组标题 18–20px 高；行 34px」 — the band is honoured for the header,
    // while the row height deliberately keeps 《00》 §5.1's 30px (the §5.1 contract test
    // and PALETTE_LIST_MAX_H are built on it). An unresolved conflict is worse than a
    // documented one, so the choice is asserted rather than left to a comment.
    // The band is searched across the whole doc: 组标题 is named twice, once for the
    // type style and once for the height, and the first mention is not the band.
    const band = /组标题\s*(\d+)–(\d+)px\s*高/.exec(design02);
    expect(band, "《02》 has no 组标题 height band").toBeTruthy();
    expect(PALETTE_GROUP_H).toBeGreaterThanOrEqual(Number(band![1]));
    expect(PALETTE_GROUP_H).toBeLessThanOrEqual(Number(band![2]));
  });

  it("keeps the group header on --fg-dim, never on --fg-faint", () => {
    // 《02》 §5 asks for --fg-faint at 9.5px; 附录 A's own contrast gate fails
    // --fg-faint on --bg-side, so 《01》's --fg-dim is the version that is readable.
    // This assertion exists so nobody "fixes" the palette back to the artboard value.
    const group = /\.quick__group\s*\{([^}]*)\}/.exec(appCss);
    expect(group, "app.css has no .quick__group rule").toBeTruthy();
    expect(group![1]).toMatch(/color:\s*var\(--fg-dim\)/);
    expect(group![1]).not.toMatch(/--fg-faint/);
    expect(group![1]).toMatch(/text-transform:\s*uppercase/);
  });
});
