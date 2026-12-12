/**
 * M8 FR-set-01 — the settings panel (「设置界面：分组表单 + 搜索过滤；修改即生效即持久化」).
 *
 * Three things are pinned here, in decreasing order of how much they cost to
 * regress:
 *  1. every control writes through `useSettings.patch()` and therefore takes
 *     effect *and* persists without an OK button (「修改即生效即持久化」);
 *  2. the schema refuses to lie — keys with no consumer are labelled as
 *     future work instead of being rendered as controls that do nothing
 *     (FR-nav-06, the same no-dead-affordance rule the menus follow);
 *  3. cross-store effects (sidebar visibility, default view mode, extension
 *     filter) are applied by the store subscription in `settingsEffects`, not
 *     by the panel, so the keyboard/命令面板 paths behave identically to the panel.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useTree } from "../src/fs/tree";
import { useWorkspace, openFile } from "../src/fs/docs";
import { createWebBridge } from "../src/bridge/web";
import { setBridge } from "../src/bridge/index";
import {
  DEFAULT_SETTINGS,
  RANGES,
  useSettings,
  parseExtensions,
  clampNum,
  sanitizeSettings,
} from "../src/app/settings";
import { getLang } from "../src/i18n";

beforeEach(async () => {
  __resetSessionGate();
  setBridge(
    createWebBridge({
      seed: {
        "a.md": "# A\nbody\n",
        "notes.txt": "plain\n",
        "skip.md": "x\n",
      },
    }),
  );
  localStorage.clear();
  useTree.setState({ rootPath: null, nodes: null, loading: false, error: null, truncated: false, selected: null, pendingPrompt: null, rev: 0 });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  // the settings store keeps a module-level patch ledger that App's async
  // load() re-applies — reset() is the only leak-free way to start clean
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files" });
});

async function openPanel() {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await runCommand("view.settings");
  await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
}

function row(key: string) {
  return within(screen.getByTestId(`set-${key}`));
}

describe("settings panel: opening and closing (FR-set-01)", () => {
  it("the view.settings command opens the panel and focuses the search box", async () => {
    await openPanel();
    const panel = screen.getByTestId("settings");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(useUi.getState().quickPanel).toBe("settings");
    await waitFor(() => expect(screen.getByTestId("settings-search")).toBe(document.activeElement));
  });

  it("the command is live (not greyed) with no document open — 「命令面板/菜单进入」", () => {
    render(<App />);
    expect(commands.get("view.settings")).toBeTruthy();
    expect(commands.isEnabled("view.settings")).toBe(true);
    expect(commands.title("view.settings")).toBe("设置");
  });

  it("Escape closes the panel without touching any setting", async () => {
    await openPanel();
    useSettings.getState().patch({ fontSize: 18 });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    expect(useUi.getState().quickPanel).toBeNull();
    expect(useSettings.getState().settings.fontSize).toBe(18); // closing ≠ undo
  });

  it("a click inside the dialog does not close it, a click on the backdrop does", async () => {
    await openPanel();
    fireEvent.mouseDown(screen.getByTestId("settings"));
    expect(screen.getByTestId("settings")).toBeTruthy();
    fireEvent.mouseDown(screen.getByTestId("settings-mask"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });

  it("the 关闭 button closes it", async () => {
    await openPanel();
    fireEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

describe("settings panel: grouping and labelling", () => {
  it("renders the designed groups in the designed order", async () => {
    await openPanel();
    const order = screen.getAllByTestId(/^group-/).map((el) => el.getAttribute("data-testid"));
    // M9 slice 2 emptied 高级 (both of its deferred keys graduated), so the
    // designed order is the four groups that still have rows. The order itself
    // is still asserted — a slice may not reshuffle the panel.
    expect(order).toEqual(["group-appearance", "group-editor", "group-preview", "group-files"]);
  });

  it("the theme select shows the current value and changes it immediately", async () => {
    await openPanel();
    const sel = row("theme").getByRole("combobox") as HTMLSelectElement;
    expect(sel.value).toBe(DEFAULT_SETTINGS.theme);
    fireEvent.change(sel, { target: { value: "light" } });
    expect(useSettings.getState().settings.theme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("a checkbox toggles the store value on a single click", async () => {
    await openPanel();
    const box = row("wordWrap").getByRole("checkbox") as HTMLInputElement;
    const start = useSettings.getState().settings.wordWrap;
    expect(box.checked).toBe(start);
    fireEvent.click(box);
    expect(useSettings.getState().settings.wordWrap).toBe(!start);
  });

  it("the font-size number field commits on blur and on Enter", async () => {
    await openPanel();
    let num = row("fontSize").getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(num, { target: { value: "17" } });
    fireEvent.blur(num);
    expect(useSettings.getState().settings.fontSize).toBe(17);

    num = row("fontSize").getByRole("spinbutton") as HTMLInputElement; // re-query: the row resynced
    expect(num.value).toBe("17");
    fireEvent.change(num, { target: { value: "19" } });
    fireEvent.keyDown(num, { key: "Enter" });
    expect(useSettings.getState().settings.fontSize).toBe(19);
  });

  it("spinner arrows apply immediately, without waiting for blur (修改即生效)", async () => {
    await openPanel();
    const num = row("fontSize").getByRole("spinbutton") as HTMLInputElement;
    num.focus();
    // jsdom's number input has no stepper, so the DOM value is staged by hand and
    // only the key-up is synthesised — exactly what the browser does natively
    fireEvent.change(num, { target: { value: "15" } });
    expect(useSettings.getState().settings.fontSize, "must not wait for blur").toBe(DEFAULT_SETTINGS.fontSize);
    fireEvent.keyUp(num, { key: "ArrowUp" });
    expect(useSettings.getState().settings.fontSize).toBe(15);
    // and the field must keep focus so a user can hold the arrow key down
    expect(document.activeElement, "spin committed by remounting the row").toBe(num);
  });

  it("zooming from the command palette repaints the number field while it sits idle", async () => {
    await openPanel();
    expect((row("fontSize").getByRole("spinbutton") as HTMLInputElement).value).toBe(
      String(DEFAULT_SETTINGS.fontSize),
    );
    useSettings.getState().patch({ fontSize: DEFAULT_SETTINGS.fontSize + 2 });
    await waitFor(() =>
      expect((row("fontSize").getByRole("spinbutton") as HTMLInputElement).value).toBe(
        String(DEFAULT_SETTINGS.fontSize + 2),
      ),
    );
  });

  it("an out-of-range number is corrected to what the store holds, not displayed", async () => {
    // no control may *display* a value the loader would drop on restart
    await openPanel();
    const num = row("fontSize").getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(num, { target: { value: "999" } });
    fireEvent.blur(num);
    expect(useSettings.getState().settings.fontSize).toBe(RANGES.fontSize.max);
    await waitFor(() => expect((row("fontSize").getByRole("spinbutton") as HTMLInputElement).value).toBe("24"));
  });

  it("the split-ratio slider moves the split value and reads back as a percent", async () => {
    await openPanel();
    const slider = row("splitRatio").getByRole("slider") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "0.5" } });
    expect(useSettings.getState().settings.splitRatio).toBe(0.5);
    expect(screen.getByTestId("val-splitRatio").textContent).toBe("50%");
  });

  it("a slider at its extreme stays inside the sanitizing range", async () => {
    await openPanel();
    const slider = row("previewFontScale").getByRole("slider") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: String(RANGES.previewFontScale.max) } });
    const v = useSettings.getState().settings.previewFontScale;
    expect(sanitizeSettings({ previewFontScale: v }).previewFontScale).toBe(v);
  });

  it("the language switch is immediate for the i18n runtime and for the open panel", async () => {
    await openPanel();
    const sel = row("language").getByRole("combobox");
    fireEvent.change(sel, { target: { value: "en" } });
    expect(useSettings.getState().settings.language).toBe("en");
    expect(getLang()).toBe("en");
    // the panel itself repaints English without a remount — 「修改即生效」 must not
    // leave already-open surfaces in the previous language
    await waitFor(() =>
      expect(screen.getByTestId("settings-search").getAttribute("placeholder")).toBe("Search settings…"),
    );
  });
});

describe("settings panel: 修改即持久化", () => {
  it("a patch reaches settings.json after the debounce, unmodified", async () => {
    await openPanel();
    fireEvent.click(row("renderMath").getByRole("checkbox"));
    // 400 ms debounce + async write
    await waitFor(
      () => {
        const raw = localStorage.getItem("mditor:settings.json");
        expect(raw, "settings.json not written yet").toBeTruthy();
        expect(JSON.parse(raw as string).renderMath).toBe(!DEFAULT_SETTINGS.renderMath);
      },
      { timeout: 3000 },
    );
  });

  it("reset asks first, then restores defaults, says so, and re-applies the theme", async () => {
    await openPanel();
    fireEvent.click(row("wordWrap").getByRole("checkbox"));
    useSettings.getState().patch({ theme: "light", fontSize: 20 });
    // F-10 §5.4 「reset-confirm」: 恢复默认 is irreversible, so the first press may
    // only ask. A one-click reset is the bug this guards.
    fireEvent.click(screen.getByTestId("settings-reset"));
    expect(useSettings.getState().settings.fontSize, "reset happened without a confirmation").toBe(20);
    expect(screen.getByTestId("settings-reset-confirm").textContent).toContain("无法撤销");
    fireEvent.click(screen.getByTestId("settings-reset-yes"));
    expect(useSettings.getState().settings).toEqual(DEFAULT_SETTINGS);
    expect(document.documentElement.dataset.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(useUi.getState().toasts.length).toBeGreaterThan(0);
  });

  it("cancelling the reset confirmation leaves every setting alone", async () => {
    await openPanel();
    useSettings.getState().patch({ theme: "light", fontSize: 20 });
    fireEvent.click(screen.getByTestId("settings-reset"));
    fireEvent.click(screen.getByTestId("settings-reset-no"));
    expect(screen.queryByTestId("settings-reset-confirm")).toBeNull();
    expect(screen.getByTestId("settings-reset")).toBeTruthy();
    expect(useSettings.getState().settings.fontSize).toBe(20);
    expect(useSettings.getState().settings.theme).toBe("light");
  });

  it("Escape over the confirmation dismisses the question, not the dialog", async () => {
    await openPanel();
    useSettings.getState().patch({ fontSize: 20 });
    fireEvent.click(screen.getByTestId("settings-reset"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("settings-reset-confirm")).toBeNull();
    expect(screen.getByTestId("settings")).toBeTruthy();
    expect(useSettings.getState().settings.fontSize).toBe(20);
  });
});

describe("settings panel: 搜索过滤 (FR-set-01)", () => {
  it("filters rows by label text and drops groups that become empty", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "行号" } });
    expect(screen.getByTestId("set-showLineNumbers")).toBeTruthy();
    expect(screen.queryByTestId("set-theme"), "unrelated row must disappear").toBeNull();
    expect(screen.queryByTestId("group-preview"), "empty group must disappear").toBeNull();
  });

  it("filters by the raw key name too (a user typing maxTabs finds the cap)", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "maxTabs" } });
    expect(screen.getByTestId("set-maxTabs")).toBeTruthy();
    expect(screen.queryByTestId("set-wordWrap")).toBeNull();
  });

  it("combines words across a row's searchable text", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "预览 公式" } });
    expect(screen.getByTestId("set-renderMath")).toBeTruthy();
    expect(screen.queryByTestId("set-previewFollow")).toBeNull();
  });

  it("says so when nothing matches", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "zzzz-no-such-setting" } });
    expect(screen.getByTestId("settings-empty").textContent).toBe("没有匹配的设置项");
    expect(screen.queryAllByTestId(/^set-/)).toHaveLength(0);
  });

  it("clearing the query brings every group back", async () => {
    await openPanel();
    const search = screen.getByTestId("settings-search");
    fireEvent.change(search, { target: { value: "主题" } });
    expect(screen.queryByTestId("set-wordWrap")).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByTestId("set-wordWrap")).toBeTruthy();
    expect(screen.getByTestId("set-theme")).toBeTruthy();
  });

  it("Escape from inside the search box still closes the panel", async () => {
    await openPanel();
    fireEvent.change(screen.getByTestId("settings-search"), { target: { value: "字号" } });
    fireEvent.keyDown(screen.getByTestId("settings-search"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
  });
});

describe("settings panel: no dead affordances (FR-nav-06)", () => {
  // M9 slice 1 graduated `autoSave`, M9 slice 2 graduated `imagePasteDir`, so
  // the future-work list is now empty. It stays as a named constant because the
  // assertion below is "every row of it is honest" — a slice that adds a
  // milestone-less key must add it here, and the empty list keeps the check
  // alive instead of deleting the guard.
  const LATER: string[] = [];

  it("keys without a consumer are described as future work, never rendered as controls", async () => {
    await openPanel();
    for (const key of LATER) {
      const el = screen.getByTestId(`later-${key}`);
      expect(el.textContent, `${key} must not look implemented`).toContain("将在");
      const box = screen.getByTestId(`set-${key}`);
      expect(within(box).queryByRole("checkbox"), `${key} rendered a control`).toBeNull();
      expect(within(box).queryByRole("combobox"), `${key} rendered a control`).toBeNull();
      expect(within(box).queryByRole("textbox"), `${key} rendered a control`).toBeNull();
    }
    // the other half of the guard: with nothing left to defer, *no* future row
    // may exist anywhere in the panel
    expect(document.querySelectorAll('[data-testid^="later-"]').length, "no future-work row may remain").toBe(0);
  });

  it("imagePasteDir is a live text control now (M9 slice 2), defaulting to images/", async () => {
    await openPanel();
    const box = screen.getByTestId("set-imagePasteDir");
    const input = within(box).getByRole("textbox") as HTMLInputElement;
    // the *effective* value, not an empty box the user must guess at
    expect(input.value).toBe(DEFAULT_SETTINGS.imagePasteDir);
    expect(DEFAULT_SETTINGS.imagePasteDir).toBe("images");
    expect(screen.queryByTestId("later-imagePasteDir"), "no future-work row may remain").toBeNull();
    // a text field commits on blur (B56-1: the store is not written per keystroke,
    // or every character would trigger a debounced disk write), so drive the real
    // interaction instead of asserting on a half-typed value
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    expect(useSettings.getState().settings.imagePasteDir, "whitespace falls back").toBe("images");
    fireEvent.change(input, { target: { value: "assets/pasted" } });
    fireEvent.blur(input);
    expect(useSettings.getState().settings.imagePasteDir).toBe("assets/pasted");
  });

  it("the four remaining groups render and the emptied 高级 group is not an empty card", async () => {
    await openPanel();
    const order = screen.getAllByTestId(/^group-/).map((el) => el.getAttribute("data-testid"));
    // 高级 existed only to hold the unbuilt keys; with both graduated it has no
    // rows, and an empty titled card is exactly the dead affordance FR-nav-06 bans
    expect(order).toEqual(["group-appearance", "group-editor", "group-preview", "group-files"]);
    expect(screen.queryByTestId("group-advanced")).toBeNull();
    // every rendered group must actually carry a control
    for (const id of order) {
      const g = screen.getByTestId(id!);
      expect(g.querySelectorAll('[data-testid^="set-"]').length, `${id} is an empty card`).toBeGreaterThan(0);
    }
  });

  it("autoSave is a live enum control now (M9 slice 1), with all three doc modes", async () => {
    await openPanel();
    const sel = within(screen.getByTestId("set-autoSave")).getByRole("combobox") as HTMLSelectElement;
    expect(sel.value).toBe(DEFAULT_SETTINGS.autoSave);
    expect([...sel.options].map((o) => o.value)).toEqual(["off", "5s", "focusout"]);
    // the false "coming in M9" row is gone, not merely hidden
    expect(screen.queryByTestId("later-autoSave"), "no future-work row may remain").toBeNull();
  });

  it("keymapStyle is a live control now that the 键位 tab consumes it (B57)", async () => {
    await openPanel();
    const sel = within(screen.getByTestId("set-keymapStyle")).getByRole("combobox") as HTMLSelectElement;
    expect(sel.value).toBe(DEFAULT_SETTINGS.keymapStyle);
    expect(screen.queryByTestId("later-keymapStyle"), "no future-work row may remain").toBeNull();
    // the 高级 group no longer claims the key; it lives with the editor
    expect(screen.getByTestId("set-keymapStyle").closest("section")!.getAttribute("data-testid")).toBe("group-editor");
  });

  it("every other Settings key has a row with a real control", async () => {
    await openPanel();
    const keys = Object.keys(DEFAULT_SETTINGS).filter(
      (k) => !LATER.includes(k) && k !== "findMemory" && k !== "searchMemory" && k !== "v",
    );
    for (const k of keys) {
      const box = screen.getByTestId(`set-${k}`);
      const hasControl =
        within(box).queryByRole("checkbox") ||
        within(box).queryByRole("combobox") ||
        within(box).queryByRole("spinbutton") ||
        within(box).queryByRole("slider") ||
        within(box).queryByRole("textbox");
      expect(hasControl, `${k} row has no control`).toBeTruthy();
    }
  });
});

describe("settings panel: extension filter (FR-file-02 x FR-set-01)", () => {
  it("accepts dot-prefixed and duplicated tokens, lowercases them, and the markdown verdict narrows (the tree no longer re-filters)", async () => {
    useWorkspace.getState().setRoot("/Root");
    await openPanel();
    // 「纯文本编辑」: the tree shows every file, so the filter's observable is the
    // Markdown verdict the mode store gates on — the default list (md, markdown,
    // mdown, mdx, txt) makes notes.txt a Markdown doc…
    await waitFor(() => expect(useTree.getState().nodes?.some((n) => n.path === "/Root/notes.txt")).toBe(true));
    expect(useMode.getState().isMarkdownDoc({ id: "n", name: "notes.txt", path: "/Root/notes.txt", dirty: false, eol: "lf", bom: false })).toBe(true);

    const input = row("fileExtensions").getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: ".MD, md" } });
    fireEvent.blur(input);
    expect(useSettings.getState().settings.fileExtensions).toEqual(["md"]);
    // the edited filter normalizes tokens (dot-prefix, case, duplicates)…
    expect(useSettings.getState().settings.fileExtensions).toHaveLength(1);
    // …the tree still shows every file…
    await waitFor(() => expect(useTree.getState().nodes?.some((n) => n.path === "/Root/notes.txt")).toBe(true));
    // …and the mode verdict now answers from the narrowed list: notes.txt flipped
    // Markdown → plain, a.md stayed Markdown.
    expect(useMode.getState().isMarkdownDoc({ id: "n", name: "notes.txt", path: "/Root/notes.txt", dirty: false, eol: "lf", bom: false })).toBe(false);
    expect(useMode.getState().isMarkdownDoc({ id: "a", name: "a.md", path: "/Root/a.md", dirty: false, eol: "lf", bom: false })).toBe(true);
  });

  it("reports rejected tokens instead of silently dropping them", async () => {
    await openPanel();
    const input = row("fileExtensions").getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "md, tar.gz, 中文" } });
    fireEvent.blur(input);
    expect(useSettings.getState().settings.fileExtensions).toEqual(["md"]);
    const err = screen.getByTestId("ext-invalid");
    expect(err.textContent).toContain("tar.gz");
    expect(err.textContent).toContain("中文");
  });

  it("an empty filter is refused and the box snaps back to the stored value", async () => {
    await openPanel();
    const input = row("fileExtensions").getByRole("textbox") as HTMLInputElement;
    const before = useSettings.getState().settings.fileExtensions.join(", ");
    fireEvent.change(input, { target: { value: "  " } });
    fireEvent.blur(input);
    expect(useSettings.getState().settings.fileExtensions).toEqual(DEFAULT_SETTINGS.fileExtensions);
    await waitFor(() =>
      expect((row("fileExtensions").getByRole("textbox") as HTMLInputElement).value).toBe(before),
    );
  });
});

describe("settings panel: sidebar and statusbar (FR-set-01 x FR-ui-*)", () => {
  // F-09 gives the empty session its own rule: 侧栏默认隐藏 and the user's reveal is
  // per-session, so 「显示侧栏」 must be exercised in a session that owns the sidebar. A
  // loaded folder is the shortest way there — no tab involved.
  it("「显示侧栏」 hides the sidebar and the value survives into settings.json", async () => {
    useWorkspace.getState().setRoot("/Root");
    await openPanel();
    const box = row("showSidebar").getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByTestId("sidebar")).toBeTruthy();
    fireEvent.click(box);
    expect(useSettings.getState().settings.showSidebar).toBe(false);
    expect(useUi.getState().sidebarOpen).toBe(false);
    expect(screen.queryByTestId("sidebar")).toBeNull();
    await waitFor(
      () => expect(localStorage.getItem("mditor:settings.json")).toContain('"showSidebar": false'),
      { timeout: 3000 },
    );
  });

  it("Ctrl+B updates the panel checkbox instead of desyncing it", async () => {
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    const start = (row("showSidebar").getByRole("checkbox") as HTMLInputElement).checked;
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    await runCommand("view.toggleSidebar"); // the keyboard path must land in settings too
    expect(useSettings.getState().settings.showSidebar).toBe(!start);
    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    expect((row("showSidebar").getByRole("checkbox") as HTMLInputElement).checked).toBe(!start);
  });

  it("「显示状态栏」 toggles the bar live", async () => {
    await openPanel();
    expect(screen.getByTestId("statusbar")).toBeTruthy();
    fireEvent.click(row("showStatusbar").getByRole("checkbox"));
    expect(useSettings.getState().settings.showStatusbar).toBe(false);
    expect(useUi.getState().statusbarVisible).toBe(false);
    expect(screen.queryByTestId("statusbar")).toBeNull();
  });
});

describe("settings panel: default view mode (FR-mode-06 x FR-set-01)", () => {
  it("changing the default re-resolves a doc that has no explicit mode", async () => {
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await openFile("/Root/a.md");
    await waitFor(() => expect(useMode.getState().activeKey).toBeTruthy());
    expect(useMode.getState().mode).toBe("source");

    await runCommand("view.settings");
    await waitFor(() => expect(screen.getByTestId("settings")).toBeTruthy());
    fireEvent.change(row("defaultViewMode").getByRole("combobox"), { target: { value: "split" } });
    expect(useSettings.getState().settings.defaultViewMode).toBe("split");
    expect(useMode.getState().mode).toBe("split");
  });

  it("a doc with an explicit per-document mode is not overridden (FR-mode-06)", async () => {
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    await openFile("/Root/a.md");
    await waitFor(() => expect(useMode.getState().activeKey).toBeTruthy());
    useMode.getState().setMode("live"); // explicit user choice
    useSettings.getState().patch({ defaultViewMode: "source" });
    expect(useMode.getState().mode).toBe("live");
  });
});

describe("settings helpers used by the panel", () => {
  it("parseExtensions normalizes and quarantines", () => {
    expect(parseExtensions(".MD, txt md")).toEqual({ ok: ["md", "txt"], bad: [] });
    expect(parseExtensions("md, tar.gz")).toEqual({ ok: ["md"], bad: ["tar.gz"] });
    expect(parseExtensions("")).toEqual({ ok: [], bad: [] });
    expect(parseExtensions("waytoolongextx")).toEqual({ ok: [], bad: ["waytoolongextx"] });
  });

  it("clampNum keeps a value inside the range and refuses NaN", () => {
    expect(clampNum(5, 10, 24)).toBe(10);
    expect(clampNum(99, 10, 24)).toBe(24);
    expect(clampNum(Number.NaN, 10, 24)).toBe(10);
    expect(clampNum(14, 10, 24)).toBe(14);
  });

  it("the panel's declared ranges are exactly the loader's accepted ranges", () => {
    // a control must never produce a value sanitizeSettings would throw away
    for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const r = RANGES[key];
      expect(sanitizeSettings({ [key]: r.min })[key]).toBe(r.min);
      expect(sanitizeSettings({ [key]: r.max })[key]).toBe(r.max);
    }
  });
});
