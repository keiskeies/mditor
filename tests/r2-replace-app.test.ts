/**
 * 《03》 §5.5 R-05 / 裁决 50 — the IO half, run against a hand-written bridge.
 *
 * `m6-searchpanel.test.tsx` already proves the *search* half through the web
 * bridge, but the web bridge cannot express the two things this slice is actually
 * about: a file that becomes unreadable between the search and the write, and a
 * write that fails halfway. So the seam is replaced with a stub that records every
 * call — the assertions are about what was written, in what order, and what was
 * deliberately not written.
 *
 * The rules under test are the ones a shortcut would break:
 *  - rule 2/3: a dirty tab or a conflicted file is never written (planner),
 *  - rule 4: a clean open tab is converged to the new bytes,
 *  - rule 5: the number confirmed is the number written (`countFile` verifies),
 *  - rule 6: a failed write stops the run and keeps what landed,
 *  - plus the two rulings this round adds: each file keeps its own EOL/BOM, and a
 *    replaced file does not jump to the top of 最近文件.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setBridge, type MBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSearch, useTabs } from "../src/app/stores";
import { useWorkspace, __resetRecentCache } from "../src/fs/docs";
import { useConflict } from "../src/fs/conflict";
import { executeReplaceAll, planFromCurrentSearch, canReplaceAll } from "../src/search/applyReplace";
import type { SearchHit } from "../src/bridge/index";

const FLAGS = { caseSensitive: false, wholeWord: false, regex: false };

interface Write {
  path: string;
  text: string;
  eol: string | undefined;
  bom: boolean | undefined;
}

/** Everything the stub was asked to do, in call order. */
let writes: Write[];
let reads: string[];
/** path → text the stub hands back from readFile */
let disk: Map<string, { text: string; eol: "lf" | "crlf"; bom: boolean }>;
let failRead: Set<string>;
let failWrite: Set<string>;
let appData: Map<string, string>;

function hit(file: string, line = 1): SearchHit {
  return { file, line, col: 0, preview: "cat", matchStart: 0, matchLen: 3 };
}

function stubBridge(): MBridge {
  // The web bridge is the base, not a bare object: `openFile` (rule 4's
  // convergence) walks the whole open path, and the methods this slice does not
  // touch must still answer like a bridge would.
  const real = createWebBridge();
  return {
    ...real,
    async readFile(path: string) {
      reads.push(path);
      if (failRead.has(path)) throw new Error("denied: " + path);
      const f = disk.get(path);
      if (!f) throw new Error("not found: " + path);
      return { text: f.text, eol: f.eol, hadBom: f.bom, mtimeMs: 1000 };
    },
    async writeFile(path: string, text: string, eol?: "lf" | "crlf", bom?: boolean) {
      if (failWrite.has(path)) throw new Error("EACCES: " + path);
      writes.push({ path, text, eol, bom });
      const f = disk.get(path);
      if (f) disk.set(path, { text, eol: f.eol, bom: f.bom });
      return { mtimeMs: 2000 };
    },
    async readAppData(key: string) {
      return appData.get(key) ?? null;
    },
    async writeAppData(key: string, value: string) {
      appData.set(key, value);
    },
  } as MBridge;
}

/** Put a path in the current result set with N hits, in this order. */
function seedResults(...files: [string, number][]) {
  const hits: SearchHit[] = [];
  for (const [file, n] of files) for (let i = 1; i <= n; i++) hits.push(hit(file, i));
  useSearch.getState().finish(hits, files.length, false, false, null);
}

function plan() {
  const p = planFromCurrentSearch();
  if (!p) throw new Error("expected a plan");
  return p;
}

beforeEach(() => {
  writes = [];
  reads = [];
  disk = new Map();
  failRead = new Set();
  failWrite = new Set();
  appData = new Map();
  setBridge(stubBridge());
  __resetRecentCache();
  useTabs.getState().closeAll();
  useConflict.setState({ list: [] });
  useWorkspace.getState().setRoot("/Root");
  useSearch.getState().clear();
  useSearch.getState().setInputs({ query: "cat", replace: "dog", flags: FLAGS });
});

afterEach(() => {
  // The stub is installed per test; restoring a *real* bridge afterwards keeps a
  // later suite in this file from inheriting a recording double.
  setBridge(createWebBridge());
});

describe("R-05 executeReplaceAll（裁决 50 规则 2/3/4/6）", () => {
  it("规则 2/3：脏与冲突的文件一个字节都不写，其余照写", async () => {
    disk.set("/Root/a.md", { text: "cat one\n", eol: "lf", bom: false });
    disk.set("/Root/b.md", { text: "cat two\ncat three\n", eol: "lf", bom: false });
    disk.set("/Root/c.md", { text: "cat four\n", eol: "lf", bom: false });
    seedResults(["/Root/a.md", 1], ["/Root/b.md", 2], ["/Root/c.md", 1]);
    useTabs.getState().open({ id: "t-a", path: "/Root/a.md", name: "a.md", dirty: true });
    useConflict.getState().add("t-c", "/Root/c.md");

    const out = await executeReplaceAll(plan());
    expect(writes.map((w) => w.path)).toEqual(["/Root/b.md"]);
    expect(writes[0]!.text).toBe("dog two\ndog three\n");
    expect(out.written).toEqual([{ path: "/Root/b.md", count: 2 }]);
    expect(out.total).toBe(2);
    expect(out.skipped.map((s) => [s.path, s.reason])).toEqual([
      ["/Root/a.md", "dirty"],
      ["/Root/c.md", "conflict"],
    ]);
    // 未写的文件在磁盘上仍是原样（stub 只在 writeFile 里落盘）
    expect(disk.get("/Root/a.md")!.text).toBe("cat one\n");
    expect(disk.get("/Root/c.md")!.text).toBe("cat four\n");
  });

  it("规则 4：干净打开的标签在写入后被收敛到磁盘新内容", async () => {
    disk.set("/Root/a.md", { text: "cat\n", eol: "lf", bom: false });
    seedResults(["/Root/a.md", 1]);
    useTabs.getState().open({ id: "t-a", path: "/Root/a.md", name: "a.md", dirty: false });

    const out = await executeReplaceAll(plan());
    expect(out.written).toHaveLength(1);
    const tab = useTabs.getState().findByPath("/Root/a.md");
    expect(tab, "the tab must still be open").not.toBeNull();
    // The convergence goes through the normal open path, so the tab's saved mtime
    // baseline moves with it — otherwise FR-file-09 would raise a conflict against
    // the bytes we just wrote ourselves.
    expect(tab!.savedMtimeMs, "reloaded from disk").toBe(1000);
  });

  it("规则 5：磁盘内容已变、本次零匹配的文件计入 stale 且不写", async () => {
    // The search said one hit; the bytes on disk no longer contain the pattern.
    disk.set("/Root/a.md", { text: "nothing here\n", eol: "lf", bom: false });
    seedResults(["/Root/a.md", 1]);
    const out = await executeReplaceAll(plan());
    expect(writes).toEqual([]);
    expect(out.stale).toEqual(["/Root/a.md"]);
    expect(out.written).toEqual([]);
    expect(out.total).toBe(0);
  });

  it("规则 6：写失败即停止，已写的保留，未处理的点名", async () => {
    disk.set("/Root/a.md", { text: "cat a\n", eol: "lf", bom: false });
    disk.set("/Root/b.md", { text: "cat b\n", eol: "lf", bom: false });
    disk.set("/Root/c.md", { text: "cat c\n", eol: "lf", bom: false });
    failWrite.add("/Root/b.md");
    seedResults(["/Root/a.md", 1], ["/Root/b.md", 1], ["/Root/c.md", 1]);

    const out = await executeReplaceAll(plan());
    expect(writes.map((w) => w.path), "b 失败后不再继续").toEqual(["/Root/a.md"]);
    expect(out.failed).toEqual({ path: "/Root/b.md", error: "EACCES: /Root/b.md" });
    expect(out.notReached).toEqual(["/Root/c.md"]);
    expect(out.written).toEqual([{ path: "/Root/a.md", count: 1 }]);
    expect(out.total).toBe(1);
  });

  it("读不到（删除/权限）算跳过而不是中断：其余 39 个不能被一个文件连坐", async () => {
    disk.set("/Root/a.md", { text: "cat a\n", eol: "lf", bom: false });
    disk.set("/Root/c.md", { text: "cat c\n", eol: "lf", bom: false });
    failRead.add("/Root/b.md");
    seedResults(["/Root/a.md", 1], ["/Root/b.md", 1], ["/Root/c.md", 1]);

    const out = await executeReplaceAll(plan());
    expect(out.failed).toBeNull();
    expect(out.unreachable).toEqual(["/Root/b.md"]);
    expect(writes.map((w) => w.path)).toEqual(["/Root/a.md", "/Root/c.md"]);
  });

  it("本轮追加：每个文件保持自己的 EOL 与 BOM（FR-file-15 套用到批量）", async () => {
    disk.set("/Root/crlf-bom.md", { text: "cat one\n", eol: "crlf", bom: true });
    disk.set("/Root/lf.md", { text: "cat two\n", eol: "lf", bom: false });
    seedResults(["/Root/crlf-bom.md", 1], ["/Root/lf.md", 1]);
    const out = await executeReplaceAll(plan());
    expect(out.written).toHaveLength(2);
    expect(writes.map((w) => [w.path, w.eol, w.bom])).toEqual([
      ["/Root/crlf-bom.md", "crlf", true],
      ["/Root/lf.md", "lf", false],
    ]);
  });

  it("本轮追加：替换不盖最近文件的时间戳", async () => {
    disk.set("/Root/a.md", { text: "cat\n", eol: "lf", bom: false });
    seedResults(["/Root/a.md", 1]);
    // A pre-existing recents file: if the run stamped, `a.md` would move to front.
    appData.set("recent.json", JSON.stringify({ recentFiles: [{ path: "/Root/other.md", t: 5 }] }));
    useTabs.getState().open({ id: "t-a", path: "/Root/a.md", name: "a.md", dirty: false });

    const out = await executeReplaceAll(plan());
    expect(out.written).toHaveLength(1);
    expect(appData.get("recent.json")).toContain("/Root/other.md");
    expect(appData.get("recent.json"), "被替换的文件不跳到最近文件顶部").not.toContain("/Root/a.md");
  });

  it("计划里全是跳过项：什么都不读也不写", async () => {
    seedResults(["/Root/a.md", 1]);
    useTabs.getState().open({ id: "t-a", path: "/Root/a.md", name: "a.md", dirty: true });
    const p = plan();
    expect(p.apply).toEqual([]);
    const out = await executeReplaceAll(p);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
    expect(out.skipped).toHaveLength(1);
  });
});

describe("R-05 planFromCurrentSearch / canReplaceAll（面板与命令共用的门）", () => {
  it("空查询、未结束、无结果、没有工作区根——四种情况都不给计划", () => {
    disk.set("/Root/a.md", { text: "cat\n", eol: "lf", bom: false });
    seedResults(["/Root/a.md", 1]);
    useSearch.getState().setInputs({ query: "" });
    expect(planFromCurrentSearch(), "搜索框为空").toBeNull();
    useSearch.getState().setInputs({ query: "cat" });
    useSearch.getState().finish([], 3, false, false, null);
    expect(planFromCurrentSearch(), "零结果没有可写之处").toBeNull();
    useSearch.getState().finish([hit("/Root/a.md")], 1, false, false, null);
    expect(planFromCurrentSearch()).not.toBeNull();
    useWorkspace.getState().setRoot(null);
    expect(planFromCurrentSearch(), "没有文件夹就没有可写的东西").toBeNull();
  });

  it("搜索进行中不给计划（确认不得基于半途结果）", () => {
    disk.set("/Root/a.md", { text: "cat\n", eol: "lf", bom: false });
    useSearch.getState().beginRun("s1");
    useSearch.getState().appendBatch([hit("/Root/a.md")]);
    expect(planFromCurrentSearch()).toBeNull();
    expect(canReplaceAll()).toBe(false);
  });

  it("canReplaceAll 与计划门是同一套条件", () => {
    useWorkspace.getState().setRoot(null);
    seedResults(["/Root/a.md", 1]);
    expect(canReplaceAll()).toBe(false);
    useWorkspace.getState().setRoot("/Root");
    expect(canReplaceAll()).toBe(true);
    // 两个空格是一次合法搜索（找的就是两个空格），所以门只看「有没有查询」，
    // 不看「查询去掉空白后还剩什么」——这与 runGlobalSearch 自己的门一致。
    useSearch.getState().setInputs({ query: "  " });
    expect(canReplaceAll()).toBe(true);
    useSearch.getState().setInputs({ query: "" });
    expect(canReplaceAll()).toBe(false);
  });

  it("正则编译失败：计划带 error，且不排任何文件", () => {
    seedResults(["/Root/a.md", 1]);
    useSearch.getState().setInputs({ query: "cat(", flags: { ...FLAGS, regex: true } });
    const p = planFromCurrentSearch();
    expect(p!.error).toBeTruthy();
    expect(p!.apply).toEqual([]);
  });
});
