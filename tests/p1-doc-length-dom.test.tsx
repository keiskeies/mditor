/**
 * F-12 —— 状态栏那一格（《01》§3.2 F-12 / §7 P1「中文文档显示字数」 / 《02》 画板 2）。
 *
 * 口径本身在 `p1-doc-length.test.ts` 里测；这里测的是它作为**界面**的部分：一个数、单位跟
 * 着口径走、另一个口径进 hover、设置里能钉死、而且不新增常驻格子（F-03 的收缩优先级里
 * 「字数」是二级，多一格就多一处会在窄屏丢掉的信息）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi, useEditorInfo } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { runCommand } from "../src/app/commands";
import { openFile, useWorkspace } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import { t } from "../src/i18n";

const ZH_DOC = "这是一段中文，用来验证字数统计是否正确。".repeat(90); // 1620 字 / 0 词
const EN_DOC = "alpha beta gamma delta epsilon zeta eta theta iota kappa ".repeat(40); // 400 词
const MIXED_DOC = "# 标题\n\nSome english words 和中文混排 together `code` 代码\n"; // 9 字 / 5 词
// 25 个汉字，足以把字幅推过拉丁那一侧（MIXED_DOC 只有 28 个拉丁字母）
const MORE_ZH = "这里是一段足够长的中文正文内容用来把主口径推向字数";

function lengthCell(): HTMLElement {
  return within(screen.getByTestId("statusbar")).getByTestId("status-words");
}

async function openSeedDoc(name: string, text: string): Promise<void> {
  setBridge(createWebBridge({ seed: { [name]: text } }));
  render(<App />);
  await screen.findByTestId("app-shell");
  await openFile("/Root/" + name);
  await screen.findByTestId("editor-input");
}

/** 等某一格的文本稳定成期望值（数字是异步从 CodeMirror 事务里出来的）。 */
async function expectCell(text: string): Promise<void> {
  await waitFor(() => expect(lengthCell().textContent).toBe(text));
}

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
  useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
  useEditorInfo.setState({ line: 1, col: 1, length: { chars: 0, words: 0, cjkDominant: false, bytes: 0 } });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useWorkspace.setState({ rootPath: null });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("F-12 statusbar: 中文显示字数", () => {
  it("中文文档显示「字」，并且千位分组（《02》 画板 2 的「1,204 字」）", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    // `setLength` is called from EditorArea's mount effect, so `editor-input` can exist
    // one commit before the measurement lands: wait for the cell first (it renders the
    // same store) and only then read the state back. Asserting here failed on a loaded
    // CI runner while passing locally, because it read the `beforeEach` reset values.
    await expectCell(`1,620 ${t("status.chars")}`);
    expect(useEditorInfo.getState().length).toEqual({ chars: 1620, words: 0, cjkDominant: true, bytes: 5400 });
    expect(lengthCell().textContent).not.toContain(t("status.words"));
  });

  it("英文文档仍显示「词」", async () => {
    await openSeedDoc("en.md", EN_DOC);
    expect(useEditorInfo.getState().length.cjkDominant).toBe(false);
    await expectCell(`400 ${t("status.words")}`);
  });

  it("随输入实时切换口径：中文写够就把「词」换成「字」", async () => {
    await openSeedDoc("mix.md", MIXED_DOC);
    await expectCell(`5 ${t("status.words")}`);
    const id = useTabs.getState().activeId!;
    editorSessions.withView(id, (v) =>
      v.dispatch({ changes: { from: 0, insert: MORE_ZH + "\n" } }),
    );
    await expectCell(`34 ${t("status.chars")}`);
  });

  it("两个口径同时可见：格子里一个数，hover 里两个数（《01》F-12 的第二个方案）", async () => {
    await openSeedDoc("mix.md", MIXED_DOC);
    await expectCell(`5 ${t("status.words")}`);
    expect(lengthCell().getAttribute("title")).toBe(`9 ${t("status.chars")} · 5 ${t("status.words")}`);
  });

  it("单语文档的 hover 不说「0 词」这种废话", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await expectCell(`1,620 ${t("status.chars")}`);
    expect(lengthCell().getAttribute("title")).toBe(`1,620 ${t("status.chars")}`);
  });

  it("空文档与纯标点文档说「0 字」", async () => {
    await openSeedDoc("punct.md", "---\n\n***\n\n");
    await expectCell(`0 ${t("status.chars")}`);
    await runCommand("file.new");
    await expectCell(`0 ${t("status.chars")}`);
  });

  it("仍是同一个格子、同一个位置：F-03 的收缩优先级没被改动", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await screen.findByTestId("status-cursor");
    const ids = Array.from(screen.getByTestId("statusbar").querySelectorAll(".statusbar__right > *")).map((el) =>
      el.getAttribute("data-testid") ?? el.getAttribute("aria-label"),
    );
    expect(ids).toEqual([
      "status-cursor",
      "status-words",
      "status-reading",
      "status-encoding",
      "status-lang",
      "modeswitch",
      "status-zoom",
    ]);
  });
});

describe("§5.8 状态栏文件大小格（opt-in，默认不占常驻宽度）", () => {
  it("默认关：中文文档的状态栏没有文件大小格", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await expectCell(`1,620 ${t("status.chars")}`);
    expect(useSettings.getState().settings.showFileSize).toBe(false);
    expect(screen.queryByTestId("status-filesize")).toBeNull();
  });

  it("打开后紧随阅读时长格显示 1024 底字节读数（ZH_DOC = 5400 字节 = 5.3 KB）", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await expectCell(`1,620 ${t("status.chars")}`);
    useSettings.getState().patch({ showFileSize: true });
    const cell = await screen.findByTestId("status-filesize");
    // 5400/1024 = 5.27…，一位小数控到 5.3；1024 底跟 MAX_READ_BYTES(32 MiB) 同源
    expect(cell.textContent).toBe("5.3 KB");
    expect(cell.getAttribute("aria-label")).toBe(`${t("status.fileSize")} 5.3 KB`);
    // 它是二级格：紧随阅读时长格（同属 cells.words 档），而不是一级宽度
    const ids = Array.from(screen.getByTestId("statusbar").querySelectorAll(".statusbar__right > *")).map((el) =>
      el.getAttribute("data-testid") ?? el.getAttribute("aria-label"),
    );
    expect(ids).toEqual([
      "status-cursor",
      "status-words",
      "status-filesize",
      "status-reading",
      "status-encoding",
      "status-lang",
      "modeswitch",
      "status-zoom",
    ]);
  });

  it("设置面板里有这一行、默认关、改完即持久化", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("view.settings");
    const row = await screen.findByTestId("set-showFileSize");
    expect(useSettings.getState().settings.showFileSize).toBe(false);
    fireEvent.click(row.querySelector("input")!);
    await waitFor(() => expect(useSettings.getState().settings.showFileSize).toBe(true));
    await waitFor(() =>
      expect(localStorage.getItem("mditor:settings.json")).toContain('"showFileSize": true'),
    );
  });
});

describe("F-12 设置里的口径", () => {
  it("钉死成「始终显示字数」后，英文文档也显示字（诚实的 0，不偷偷退回词数）", async () => {
    await openSeedDoc("en.md", EN_DOC);
    await expectCell(`400 ${t("status.words")}`);
    useSettings.getState().patch({ countUnit: "chars" });
    await expectCell(`0 ${t("status.chars")}`);
  });

  it("钉死成「始终显示词数」后，中文文档显示词", async () => {
    await openSeedDoc("zh.md", ZH_DOC);
    await expectCell(`1,620 ${t("status.chars")}`);
    useSettings.getState().patch({ countUnit: "words" });
    await expectCell(`0 ${t("status.words")}`);
  });

  it("设置面板里有这一行：原生 select、三个口径、默认自动、改完即持久化", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("view.settings");
    const row = await screen.findByTestId("set-countUnit");
    const select = row.querySelector("select");
    expect(select, "口径是枚举，必须是原生 select").toBeTruthy();
    expect(Array.from(select!.options).map((o) => o.value)).toEqual(["auto", "chars", "words"]);
    expect(select!.value).toBe("auto");
    // 《01》F-12：默认按文档语言自动判定，固定口径是给用户覆盖用的
    expect(useSettings.getState().settings.countUnit).toBe("auto");
    fireEvent.change(select!, { target: { value: "chars" } });
    await waitFor(() => expect(useSettings.getState().settings.countUnit).toBe("chars"));
    await waitFor(() =>
      expect(localStorage.getItem("mditor:settings.json")).toContain('"countUnit": "chars"'),
    );
    expect(row.textContent).toContain(t("settings.field.countUnit"));
  });

  it("搜索能命中这一行（中文「字数」与英文「word count」）", async () => {
    setBridge(createWebBridge());
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("view.settings");
    const search = await screen.findByTestId("settings-search");
    fireEvent.change(search, { target: { value: "字数" } });
    await waitFor(() => expect(screen.getByTestId("set-countUnit")).toBeInTheDocument());
    fireEvent.change(search, { target: { value: "word count" } });
    await waitFor(() => expect(screen.getByTestId("set-countUnit")).toBeInTheDocument());
  });
});
