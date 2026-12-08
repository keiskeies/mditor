/**
 * 《03》 §5.5 R-05 — the replace flow through the real shell.
 *
 * `r2-replace-app.test.ts` covers the adapter against a stub bridge; this file
 * covers what only a mounted panel can prove: the confirmation *names the files*,
 * the two-step actually writes, Esc answers the question instead of cancelling the
 * search, the command arms the panel when it is not even open, and a guarded file
 * is refused by name rather than silently skipped.
 *
 * The web bridge is the real in-memory FS here, so a written file can be re-read
 * and asserted byte for byte — 「面板数字 == 实际写入数」 is checked against disk,
 * not against a mock's memory.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useMode, useOutline, useSearch, useTabs, useUi } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { createWebBridge } from "../src/bridge/web";
import { bridge, setBridge } from "../src/bridge/index";
import { useConflict } from "../src/fs/conflict";
import { openFile, useWorkspace } from "../src/fs/docs";
import { armReplaceConfirm } from "../src/app/searchOps";
import { MENUS } from "../src/panels/menuBar";

beforeEach(async () => {
  __resetSessionGate();
  setBridge(
    createWebBridge({
      seed: {
        "a.md": "cat one\ncat two\n",
        "b.md": "a cat here\n",
        "clean.md": "the cat sleeps\n",
      },
    }),
  );
  localStorage.clear();
  useTabs.getState().closeAll();
  useConflict.setState({ list: [] });
  useWorkspace.getState().setRoot("/Root");
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({
    quickPanel: null,
    menuOpen: null,
    toasts: [],
    sidebarTab: "files",
    searchFocusTick: 0,
    replaceArmTick: 0,
  });
  useOutline.getState().clear();
  useSearch.getState().clear();
});

/** Mount, open the panel, run a query, wait for results. */
async function searched(query: string) {
  render(<App />);
  await runCommand("find.inFiles");
  await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
  fireEvent.change(screen.getByTestId("search-input"), { target: { value: query } });
  fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
  await waitFor(() => expect(useSearch.getState().state).toBe("done"));
}

function typeReplace(text: string) {
  fireEvent.change(screen.getByTestId("search-replace-input"), { target: { value: text } });
}

/** Open a path and return its tab id, failing the test if the open failed. */
async function openAndGetTabId(path: string): Promise<string> {
  const r = await openFile(path);
  if (!r.ok) throw new Error("open failed: " + r.error);
  return r.doc.tabId;
}

describe("R-05 面板替换行与两步确认", () => {
  it("替换行始终在查询行下方，按钮在无结果时是不可用而非消失", async () => {
    await searched("cat");
    expect(screen.getByTestId("search-replace-input")).toBeTruthy();
    expect(screen.getByTestId("search-replace-all")).toBeTruthy();
    // 没有查询时：行还在，按钮 aria-disabled（裁决 18：不可用要说出来，不能藏）
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "" } });
    await waitFor(() =>
      expect(screen.getByTestId("search-replace-all").getAttribute("aria-disabled")).toBe("true"),
    );
  });

  it("确认面板点名将改动的文件与处数，确认后逐字节写盘", async () => {
    await searched("cat"); // a.md 2 + b.md 1 + clean.md 1 = 4 hits / 3 files
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    const box = await waitFor(() => {
      const el = screen.getByTestId("search-replace-confirm");
      expect(el.textContent).toContain("3");
      expect(el.textContent).toContain("4");
      return el;
    });
    expect(box.getAttribute("aria-label")).toBeTruthy();
    fireEvent.click(screen.getByTestId("search-replace-yes"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    const a = await bridge().readFile("/Root/a.md");
    expect(a.text).toBe("dog one\ndog two\n");
    const b = await bridge().readFile("/Root/b.md");
    expect(b.text).toBe("a dog here\n");
    // success toast names files and occurrences
    await waitFor(() =>
      expect(useUi.getState().toasts.some((x) => x.kind === "success" && /3/.test(x.msg))).toBe(true),
    );
  });

  it("取消（按钮）只收回问题，一个字也不写", async () => {
    await searched("cat");
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    await waitFor(() => expect(screen.getByTestId("search-replace-no")).toBeTruthy());
    fireEvent.click(screen.getByTestId("search-replace-no"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    expect((await bridge().readFile("/Root/a.md")).text).toBe("cat one\ncat two\n");
    // 结果列表仍在——问题答完，搜索没丢
    expect(screen.getByTestId("search-results").textContent).toContain("a.md");
  });

  it("Esc 答的是没答完的问题，不是取消搜索", async () => {
    await searched("cat");
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    await waitFor(() => expect(screen.getByTestId("search-replace-confirm")).toBeTruthy());
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    expect(useSearch.getState().cancelled, "Esc 不得把已完成的搜索标成取消").toBe(false);
    expect(useSearch.getState().results).toHaveLength(4);
  });

  it("脏文件被点名跳过，其余照写（裁决 50 规则 2）", async () => {
    await searched("cat");
    const tabId = await openAndGetTabId("/Root/b.md");
    useTabs.getState().setDirty(tabId, true);
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    const box = await waitFor(() => {
      const el = screen.getByTestId("search-replace-confirm");
      expect(el.querySelector('[data-testid="search-replace-skipped"]')).toBeTruthy();
      return el;
    });
    expect(box.textContent).toContain("b.md");
    expect(box.textContent).toContain("未保存");
    fireEvent.click(screen.getByTestId("search-replace-yes"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    expect((await bridge().readFile("/Root/b.md")).text, "脏文件一个字节都不动").toBe("a cat here\n");
    expect((await bridge().readFile("/Root/a.md")).text).toBe("dog one\ndog two\n");
  });

  it("冲突文件同样点名跳过（裁决 50 规则 3）", async () => {
    await searched("cat");
    const tabId = await openAndGetTabId("/Root/a.md");
    useConflict.getState().add(tabId, "/Root/a.md");
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    const box = await waitFor(() => {
      const el = screen.getByTestId("search-replace-confirm");
      expect(el.querySelector('[data-skip="conflict"]')).toBeTruthy();
      return el;
    });
    expect(box.textContent).toContain("a.md");
    fireEvent.click(screen.getByTestId("search-replace-yes"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    expect((await bridge().readFile("/Root/a.md")).text).toBe("cat one\ncat two\n");
  });

  it("干净打开的标签写入后跟着磁盘走（裁决 50 规则 4）", async () => {
    await searched("cat");
    const r = await openFile("/Root/clean.md");
    typeReplace("dog");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    await waitFor(() => expect(screen.getByTestId("search-replace-yes")).toBeTruthy());
    fireEvent.click(screen.getByTestId("search-replace-yes"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    // The tab is still open, still clean, and no longer dirty-marked by its own write.
    const tab = useTabs.getState().findByPath("/Root/clean.md");
    expect(tab).not.toBeNull();
    expect(tab!.dirty, "写入是程序做的，不是用户改的").toBe(false);
  });

  it("正则模式下按钮给出捕获组提示，$1 与文档内替换同义", async () => {
    await searched("(cat)");
    fireEvent.click(screen.getByTestId("search-tog-regex"));
    await waitFor(() => expect(useSearch.getState().results).toHaveLength(0));
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(screen.getByTestId("search-replace-all").getAttribute("title")).toContain("$1");
    typeReplace("[$1]");
    fireEvent.click(screen.getByTestId("search-replace-all"));
    await waitFor(() => expect(screen.getByTestId("search-replace-yes")).toBeTruthy());
    fireEvent.click(screen.getByTestId("search-replace-yes"));
    await waitFor(() => expect(screen.queryByTestId("search-replace-confirm")).toBeNull());
    expect((await bridge().readFile("/Root/a.md")).text).toBe("[cat] one\n[cat] two\n");
  });

  it("坏正则：直接说正则无效，不给出确认面板", async () => {
    // The realistic shape: a finished search, then the query edited into something
    // that does not compile *without* re-running. The results on screen are from the
    // old pattern, so the gate passes and only the planner's compile probe can stop
    // it — which it must do with a word about the regex, not a confirmation naming
    // files under a pattern that means nothing.
    await searched("cat");
    fireEvent.click(screen.getByTestId("search-tog-regex"));
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat(" } });
    typeReplace("x");
    useUi.setState({ toasts: [] });
    fireEvent.click(screen.getByTestId("search-replace-all"));
    await waitFor(() =>
      expect(useUi.getState().toasts.some((x) => x.kind === "error")).toBe(true),
    );
    expect(screen.queryByTestId("search-replace-confirm")).toBeNull();
    expect((await bridge().readFile("/Root/a.md")).text, "编译不过就一个字节都不写").toBe("cat one\ncat two\n");
  });

  it("替换框的内容不进 FR-search-05 的记忆（重启后不带回破坏数）", () => {
    // FR-search-05 remembers the *query* and the flags. The replacement is not in
    // that contract, and persisting it would make the next launch carry an invisible
    // operand to a destructive bulk write.
    const { searchMemory } = useSettings.getState().settings;
    expect(Object.keys(searchMemory).sort()).toEqual([
      "caseSensitive",
      "exclude",
      "include",
      "query",
      "regex",
      "wholeWord",
    ]);
    expect("replace" in useSearch.getState(), "替换文本仍在 session store").toBe(true);
  });
});

describe("R-05 search.replaceAll 命令与菜单", () => {
  it("命令存在、无结果时灰、有结果时可跑并弹出确认", async () => {
    render(<App />);
    const cmd = commands.get("search.replaceAll");
    expect(cmd, "命令必须注册，否则命令面板到不了").toBeTruthy();
    expect(commands.isEnabled("search.replaceAll"), "还没搜索").toBe(false);
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat" } });
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(commands.isEnabled("search.replaceAll")).toBe(true);
    await runCommand("search.replaceAll");
    await waitFor(() => expect(screen.getByTestId("search-replace-confirm")).toBeTruthy());
  });

  it("面板没开时命令也能问出问题：先开面板，再由它接管", async () => {
    render(<App />);
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat" } });
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    // 收起侧栏，模拟「命令面板里点了全局替换」
    useUi.getState().setSidebarOpen(false);
    armReplaceConfirm();
    await waitFor(() => expect(useUi.getState().sidebarOpen).toBe(true));
    await waitFor(() => expect(screen.getByTestId("search-replace-confirm")).toBeTruthy());
  });

  it("接管是一次性的：面板重新挂载不会重复问一遍", async () => {
    render(<App />);
    await runCommand("find.inFiles");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat" } });
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    armReplaceConfirm();
    await waitFor(() => expect(screen.getByTestId("search-replace-confirm")).toBeTruthy());
    // 切走再切回来：那句话已经答过了
    fireEvent.click(screen.getByTestId("search-replace-no"));
    useUi.getState().setSidebarTab("files");
    useUi.getState().setSidebarTab("search");
    await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
    expect(screen.queryByTestId("search-replace-confirm")).toBeNull();
  });

  it("「查找」菜单里有这一行，且不带 accel（裁决 41 冻结指法表）", () => {
    // 裁决 41 freezes 附录 A at the table's row count; the registry is the load-bearing
    // fact (a stray `accel:` there is what steals a chord), the DOM row is its echo.
    const find = MENUS.find((m) => m.id === "find")!;
    const item = find.items.find((i) => i.command === "search.replaceAll");
    expect(item, "查找 menu must offer 全局替换").toBeTruthy();
    expect(item!.accel).toBeUndefined();
    render(<App />);
    fireEvent.click(screen.getByTestId("menu-find"));
    const row = screen.getByTestId("menuitem-search.replaceAll");
    expect(row.textContent).toContain("全局替换");
    expect(row.querySelector(".menu__accel")?.textContent ?? "", "本轮只允许新增 Mod+Shift+T").toBe("");
  });
});
