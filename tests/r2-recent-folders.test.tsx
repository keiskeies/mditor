/**
 * 《03》 R-08 · 最近文件夹露出（规格遗漏）.
 *
 * FR-file-10 asks for 「最近文件（≤15）与最近文件夹菜单」. The folder half was being written
 * to `recent.json` on every folder open and read by nobody: `welcome.tsx` and `sidebar.tsx`
 * both subscribed to `s.files` only, so reopening a project meant walking the system dialog
 * every single time, and the history was dead weight on disk.
 *
 * The three surfaces this adds are deliberately tested through the store rather than through
 * `recent.json`, because the bug was never in the persistence — it was in the read path.
 * Only the 「pick a row really switches workspace」 case goes through the write path, since
 * that is where the recency order for the *next* open is decided.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useRecentDocs } from "../src/app/recents";
import { __resetRecentCache, loadRecent, useWorkspace } from "../src/fs/docs";
import { runCommand, commands } from "../src/app/commands";
import { recentFolderHits } from "../src/fs/recentFolders";
import { WELCOME_RECENT_MAX } from "../src/app/welcomeLayout";
import { MENUS } from "../src/panels/menuBar";
import { t } from "../src/i18n";

const HOUR = 3_600_000;

async function mount(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
}

/**
 * Seed the folder history *after* the boot read settles — `wireRecentStore()` refreshes from
 * `recent.json` on mount and would overwrite an earlier write. Same reason `p1-welcome-dom`
 * waits on `loaded`.
 */
async function seedFolders(paths: readonly string[]): Promise<void> {
  await waitFor(() => expect(useRecentDocs.getState().loaded).toBe(true));
  useRecentDocs.getState().setFolders(paths.map((path) => path));
}

/**
 * Seed `recent.json` itself, before the app boots, so the *persisted* history is what the
 * surfaces render.
 *
 * `seedFolders` above only fills the store, and `pushRecentFolder` merges into the persisted
 * list — so a test that asserts the order on disk after a click would see one entry and blame
 * the merge. Anything that checks what the next launch shows has to start from disk.
 */
function seedPersistedBeforeMount(files: readonly string[], folders: readonly string[]): void {
  localStorage.setItem("mditor:recent.json", JSON.stringify({ recentFiles: files, recentFolders: folders }));
}

const folderRows = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="welcome-folder-item-"]'));

/**
 * The listbox the picker's combobox points at, resolved through `aria-controls`.
 *
 * `quick-folder-list` is an `id`, not a testid: the IDREF is what makes
 * `aria-activedescendant` resolve, so looking the list up by the attribute tests the
 * contract instead of a parallel naming scheme that could drift away from it — the same
 * reason `p0-aria.test.tsx` reads it this way.
 */
function folderListbox(): HTMLElement {
  const id = screen.getByTestId("quick-folder-input").getAttribute("aria-controls");
  expect(id, "the folder combobox names no listbox").toBeTruthy();
  const list = document.getElementById(id!);
  expect(list, `aria-controls points at a non-existent id: ${id}`).toBeTruthy();
  return list!;
}

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": "# Alpha\n" } }));
  localStorage.clear();
  __resetRecentCache();
  useRecentDocs.setState({ files: [], folders: [], loaded: false });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarOpen: true, sidebarTab: "files" });
});

afterEach(() => cleanup());

/* ------------------------------------------------------------------ */
/* 1. the ranking is a pure function                                   */
/* ------------------------------------------------------------------ */

describe("recentFolderHits", () => {
  it("keeps the store's newest-first order when nothing is typed", () => {
    const hits = recentFolderHits("", ["/work/web", "/work/api", "/private/notes"]);
    expect(hits.map((h) => h.path)).toEqual(["/work/web", "/work/api", "/private/notes"]);
    expect(hits.every((h) => h.indices.length === 0)).toBe(true);
  });

  it("treats whitespace-only input as no input", () => {
    expect(recentFolderHits("   ", ["/a", "/b"]).map((h) => h.path)).toEqual(["/a", "/b"]);
  });

  it("matches the folder name, and the highlights index into the name", () => {
    const hits = recentFolderHits("web", ["/work/web", "/work/api"]);
    expect(hits.map((h) => h.path)).toEqual(["/work/web"]);
    // indices feed `Highlight` on `basename(path)` — off-by-one here colours the wrong glyphs
    expect(hits[0]!.indices).toEqual([0, 1, 2]);
  });

  it("falls back to the path when the name misses", () => {
    const hits = recentFolderHits("work", ["/work/web"]);
    expect(hits.map((h) => h.path)).toEqual(["/work/web"]);
    // `basename` is `web`: a name-only filter would drop a folder the user can see they own
    expect(hits[0]!.indices.length).toBe(0);
  });

  it("keeps a tight name hit above a diffuse path hit", () => {
    const hits = recentFolderHits("api", ["/work/api", "/web-apps/third-party-kit/weblink"]);
    // Measured, not assumed: the directory letters of the second folder score 11 against
    // 「api」, the first folder's *name* scores 10. Scoring both fields into one number put
    // a folder the user would not recognise above the one they typed, which is the whole
    // failure this ranking exists to prevent.
    expect(hits.map((h) => h.path)).toEqual(["/work/api", "/web-apps/third-party-kit/weblink"]);
    expect(hits[0]!.score).toBeLessThan(hits[1]!.score);
    // And the highlight follows the field that answered: the name row lights up `api`, the
    // directory row lights up nothing rather than three characters it does not show.
    expect(hits[0]!.indices).toEqual([0, 1, 2]);
    expect(hits[1]!.indices).toEqual([]);
  });

  it("drops a folder that matches neither field", () => {
    expect(recentFolderHits("zzzqqq", ["/work/web"])).toEqual([]);
  });

  it("is stable for equal scores, so recency still breaks ties", () => {
    const hits = recentFolderHits("src", ["/b/src", "/a/src"]);
    expect(hits.map((h) => h.path)).toEqual(["/b/src", "/a/src"]);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 欢迎页: folders first, no empty headline                           */
/* ------------------------------------------------------------------ */

describe("欢迎页 最近文件夹段", () => {
  it("lists remembered folders before the files, and clicking one switches the workspace", async () => {
    // Seeded on disk rather than through the store: the last assertion reads the history
    // back after the click, and `pushRecentFolder` merges into what was persisted — a
    // store-only seed would come back with one entry and blame the merge. The 文件 half is
    // seeded too because an order only exists once both sections render.
    seedPersistedBeforeMount(["/Root/notes/old.md"], ["/work/web", "/work/api"]);
    await mount();
    await waitFor(() => expect(folderRows()).toHaveLength(2));

    const section = screen.getByTestId("welcome-folder");
    // 重开项目是更强的意图 → the folder段 leads the 文件段
    const page = screen.getByTestId("welcome");
    expect(section.compareDocumentPosition(screen.getByTestId("welcome-recent"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // 图标区分: the folder rows carry a folder glyph, the file rows a file glyph
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    const first = screen.getByTestId("welcome-folder-item-/work/web");
    expect(first.textContent).toContain("web");
    expect(first.querySelector("svg")!.getAttribute("data-glyph")).toBe("folder");
    expect(page.textContent).toContain(t("welcome.recentFolders"));

    fireEvent.click(first);
    await waitFor(() => expect(useWorkspace.getState().rootPath).toBe("/work/web"));
    expect(useUi.getState().toasts.some((x) => x.msg.includes("web"))).toBe(true);
    // the pick rewrites the history, so the next launch leads with what was just used
    await waitFor(async () =>
      expect((await loadRecent()).recentFolders.map((f) => (typeof f === "string" ? f : f.path))).toEqual([
        "/work/web",
        "/work/api",
      ]),
    );
  });

  it("renders no 文件夹 heading at all on a machine with no history", async () => {
    await mount();
    await waitFor(() => expect(useRecentDocs.getState().loaded).toBe(true));
    expect(screen.queryByTestId("welcome-folder")).toBeNull();
    expect(screen.queryByText(t("welcome.recentFolders"))).toBeNull();
    // The 文件段 keeps its own explained empty state — 《02》 has copy for that one and
    // none for folders, which is why this section vanishes instead of inventing a headline.
    expect(screen.getByTestId("welcome-recent-empty")).toBeTruthy();
  });

  it("caps the段 at the same length as the file段", async () => {
    await mount();
    await seedFolders(Array.from({ length: WELCOME_RECENT_MAX + 2 }, (_, i) => `/work/p${i}`));
    await waitFor(() => expect(folderRows().length).toBeGreaterThan(0));
    expect(folderRows()).toHaveLength(WELCOME_RECENT_MAX);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 侧栏「开始」卡片                                                    */
/* ------------------------------------------------------------------ */

describe("侧栏 开始卡片 最近文件夹段", () => {
  it("shows the folders before the files and switches the workspace on click", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("sidebar-start")).toBeTruthy());
    await seedFolders(["/work/api"]);
    const row = await screen.findByTestId("start-folder-item-/work/api");
    const card = screen.getByTestId("sidebar-start");
    expect(card.textContent).toContain(t("welcome.recentFolders"));
    fireEvent.click(row);
    await waitFor(() => expect(useWorkspace.getState().rootPath).toBe("/work/api"));
  });

  it("omits the段 when there is nothing to show", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("sidebar-start")).toBeTruthy());
    await waitFor(() => expect(useRecentDocs.getState().loaded).toBe(true));
    expect(screen.queryByTestId("start-folder")).toBeNull();
    expect(screen.getByTestId("sidebar-start").textContent).not.toContain(t("welcome.recentFolders"));
  });
});

/* ------------------------------------------------------------------ */
/* 4. 「打开最近文件夹…」 picker                                          */
/* ------------------------------------------------------------------ */

describe("file.openRecentFolder", () => {
  /** More rows than the welcome cap, and inside the store's own cap. */
  const MANY = Array.from({ length: WELCOME_RECENT_MAX + 1 }, (_, i) => `/work/proj${i}`);

  it("is in the 文件 menu with no accelerator, and is never greyed", async () => {
    const file = MENUS.find((m) => m.id === "file")!;
    const item = file.items.find((i) => i.command === "file.openRecentFolder");
    expect(item, "文件 menu must offer 打开最近文件夹").toBeTruthy();
    // 裁决 41 freezes 附录 A; only a ruling may add a chord
    expect(item!.accel).toBeUndefined();
    await mount();
    // A fresh install gets an explainer, not a dead row (see the registration comment).
    expect(commands.isEnabled("file.openRecentFolder")).toBe(true);
    expect(commands.title("file.openRecentFolder")).toBe(t("cmd.openRecentFolder"));
  });

  it("opens a picker listing the whole history, not the welcome page's shorter one", async () => {
    await mount();
    await seedFolders(MANY);
    await runCommand("file.openRecentFolder");
    await waitFor(() => expect(screen.getByTestId("quick-folder")).toBeTruthy());
    expect(within(folderListbox()).getAllByRole("option")).toHaveLength(MANY.length);
    expect(screen.getByTestId("quick-folder-item-/work/proj6").textContent).toContain("proj6");
  });

  it("filters, and Enter on the highlighted row switches the workspace", async () => {
    await mount();
    await seedFolders(["/work/web", "/work/api"]);
    await runCommand("file.openRecentFolder");
    const input = await screen.findByTestId("quick-folder-input");
    fireEvent.change(input, { target: { value: "api" } });
    await waitFor(() => expect(within(folderListbox()).getAllByRole("option")).toHaveLength(1));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("quick-folder")).toBeNull());
    expect(useWorkspace.getState().rootPath).toBe("/work/api");
  });

  it("Escape closes without touching the workspace", async () => {
    await mount();
    await seedFolders(["/work/web"]);
    await runCommand("file.openRecentFolder");
    const input = await screen.findByTestId("quick-folder-input");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quick-folder")).toBeNull());
    expect(useWorkspace.getState().rootPath).toBeNull();
  });

  it("only says 「还没有打开过文件夹」 to a machine that has not", async () => {
    await mount();
    await seedFolders(["/work/web"]);
    await runCommand("file.openRecentFolder");
    const input = await screen.findByTestId("quick-folder-input");
    // A full list is never captioned with an empty-state line: the row set already answers
    // the question, and a history-owning user told 「还没有打开过文件夹」 would conclude the
    // app forgot their projects.
    expect(screen.queryByTestId("quick-folder-empty")).toBeNull();
    fireEvent.change(input, { target: { value: "zzzqqq" } });
    expect(screen.getByTestId("quick-folder-empty").textContent).toBe(t("quick.folderNoMatch"));
  });

  it("says there is no history rather than showing an empty box", async () => {
    await mount();
    await waitFor(() => expect(useRecentDocs.getState().loaded).toBe(true));
    await runCommand("file.openRecentFolder");
    await waitFor(() => expect(screen.getByTestId("quick-folder")).toBeTruthy());
    expect(within(folderListbox()).queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByTestId("quick-folder-empty").textContent).toBe(t("quick.folderEmpty"));
    // An empty listbox owns no options, so an active-descendant id would point at nothing.
    expect(screen.getByTestId("quick-folder-input").getAttribute("aria-activedescendant")).toBeNull();
  });

  it("is one row per remembered folder, even when two share a basename", async () => {
    await mount();
    await seedFolders(["/web/src", "/game/src"]);
    await runCommand("file.openRecentFolder");
    await waitFor(() => expect(screen.getByTestId("quick-folder-item-/game/src")).toBeTruthy());
    const options = within(folderListbox()).getAllByRole("option");
    expect(options).toHaveLength(2);
    // The id `aria-activedescendant` resolves through must be unique too, or the
    // announcement points at whichever row the DOM happens to find first.
    expect(new Set(options.map((o) => o.id)).size).toBe(2);
    // Both rows read `src`, so the disambiguator has to be the parent directory
    expect(options.map((o) => o.textContent)).toEqual(["src/web", "src/game"]);
  });
});
