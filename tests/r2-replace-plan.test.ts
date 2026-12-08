/**
 * 《03》 §5.5 R-05 / 裁决 50 — the pure planner, no IO and no store.
 *
 * The rulings this pins are the ones that make a bulk write safe:
 *  1. only files present in the current result set are ever planned,
 *  2. a dirty open tab is skipped (its buffer holds the user's edits),
 *  3. a file with a live FR-file-09 conflict is skipped,
 *  5. the in-doc matcher is the counting authority (`countFile` == `computeReplaceAll`),
 *  plus the compile-before-confirm probe, which exists so a typo in the box is a
 *  message rather than a per-file failure naming an arbitrary file.
 */
import { describe, it, expect } from "vitest";
import {
  REPLACE_CAP,
  applyReplaceText,
  countFile,
  planReplace,
  type PlanInput,
} from "../src/search/replacePlan.js";
import { computeReplaceAll } from "../src/search/matchAll.js";
import type { SearchHit } from "../src/bridge/index.js";

const FLAGS = { caseSensitive: false, wholeWord: false, regex: false };

/** A hit only needs `file` for planning; the rest mirrors the real shape. */
function hit(file: string, line = 1): SearchHit {
  return { file, line, col: 0, preview: "x", matchStart: 0, matchLen: 1 };
}

function input(over: Partial<PlanInput> = {}): PlanInput {
  return {
    results: [hit("/Root/a.md", 1), hit("/Root/a.md", 2), hit("/Root/b.md", 1)],
    pattern: "cat",
    replacement: "dog",
    flags: FLAGS,
    openDirtyPaths: new Set<string>(),
    conflictedPaths: new Set<string>(),
    ...over,
  };
}

describe("R-05 planReplace（裁决 50 规则 1–3）", () => {
  it("按首次出现顺序列出文件，count 是该文件的命中组数", () => {
    const p = planReplace(input());
    expect(p.error).toBeUndefined();
    expect(p.apply).toEqual([
      { path: "/Root/a.md", count: 2 },
      { path: "/Root/b.md", count: 1 },
    ]);
    expect(p.total).toBe(3);
    expect(p.skipped).toEqual([]);
  });

  it("规则 2：脏标签的文件被跳过并标注 dirty，其余照排", () => {
    const p = planReplace(input({ openDirtyPaths: new Set(["/Root/a.md"]) }));
    expect(p.apply).toEqual([{ path: "/Root/b.md", count: 1 }]);
    expect(p.skipped).toEqual([{ path: "/Root/a.md", reason: "dirty" }]);
    // total only counts what will actually be written
    expect(p.total).toBe(1);
  });

  it("规则 3：冲突文件的 reason 是 conflict，且与 dirty 各自独立", () => {
    const p = planReplace(
      input({ openDirtyPaths: new Set(["/Root/a.md"]), conflictedPaths: new Set(["/Root/b.md"]) }),
    );
    expect(p.apply).toEqual([]);
    expect(p.skipped).toEqual([
      { path: "/Root/a.md", reason: "dirty" },
      { path: "/Root/b.md", reason: "conflict" },
    ]);
    expect(p.total).toBe(0);
  });

  it("规则 1：结果集之外的文件永远不进计划", () => {
    // The guard file exists in the workspace but nobody searched-hit it.
    const p = planReplace(input({ openDirtyPaths: new Set(["/Root/untouched.md"]) }));
    expect(p.apply.map((f) => f.path)).toEqual(["/Root/a.md", "/Root/b.md"]);
    expect(p.skipped).toEqual([]);
  });

  it("同一文件同一结果只算一次，即便它同时脏且冲突", () => {
    const p = planReplace(
      input({ openDirtyPaths: new Set(["/Root/a.md"]), conflictedPaths: new Set(["/Root/a.md"]) }),
    );
    // dirty is checked first, so the reason is the one the user can act on first
    expect(p.skipped).toEqual([{ path: "/Root/a.md", reason: "dirty" }]);
  });

  it("正则编译失败：什么都不排，error 说明原因", () => {
    const p = planReplace(input({ pattern: "cat(", flags: { ...FLAGS, regex: true } }));
    expect(p.apply).toEqual([]);
    expect(p.skipped).toEqual([]);
    expect(p.total).toBe(0);
    expect(p.error, "the probe must report, not throw").toBeTruthy();
  });

  it("空 pattern 不是错误：计划照常排，拦截是上层的门", () => {
    // `computeReplaceAll` returns count 0 for an empty pattern; the plan must not
    // turn 「搜索框是空的」 into a confirmation that promises nothing.
    const p = planReplace(input({ pattern: "" }));
    expect(p.error).toBeUndefined();
    // 3 hits over 2 files, and the planner is pattern-blind by design — the empty
    // query is refused one layer up (`canReplaceAll`), which is why it is a gate
    // and not a filter here: a filter would need the pattern to mean something.
    expect(p.apply).toHaveLength(2);
    expect(countFile("cat cat", "", "dog", FLAGS)).toEqual({ count: 0, truncated: false });
  });

  it("顺序稳定：结果的到达顺序就是计划顺序，不按路径排序", () => {
    const p = planReplace(
      input({ results: [hit("/Root/z.md"), hit("/Root/m.md"), hit("/Root/z.md")] }),
    );
    expect(p.apply.map((f) => f.path)).toEqual(["/Root/z.md", "/Root/m.md"]);
  });
});

describe("R-05 countFile / applyReplaceText（裁决 50 规则 5）", () => {
  it("countFile 与文档内 computeReplaceAll 数出同一个数", () => {
    const text = "cat acts\nCat catalogue\n";
    const via = countFile(text, "cat", "dog", FLAGS);
    const doc = computeReplaceAll(text, "cat", "dog", FLAGS, REPLACE_CAP);
    expect(via.count).toBe(doc.count);
    expect(via.truncated).toBe(doc.truncated);
  });

  it("全词、大小写、正则三个开关都跟文档内一致", () => {
    const text = "cat cat\nconcat\nCAT\n";
    for (const flags of [
      FLAGS,
      { ...FLAGS, caseSensitive: true },
      { ...FLAGS, wholeWord: true },
      { ...FLAGS, regex: true },
      { ...FLAGS, regex: true, wholeWord: true, caseSensitive: true },
    ]) {
      const a = countFile(text, "cat", "dog", flags);
      const b = computeReplaceAll(text, "cat", "dog", flags, REPLACE_CAP);
      expect([a.count, a.truncated], JSON.stringify(flags)).toEqual([b.count, b.truncated]);
    }
  });

  it("正则替换语义 $1/$&/$$ 与文档内替换逐字节相同", () => {
    const text = "alpha beta\n";
    for (const [pattern, repl] of [
      ["(\\w+)", "[$1]"],
      ["(\\w+)", "$&$&"],
      ["(\\w+)", "$$lit"],
      ["(\\w+)", "$9"], // 不存在的组保持字面量
    ] as const) {
      const flags = { ...FLAGS, regex: true };
      expect(applyReplaceText(text, pattern, repl, flags).text, pattern + " -> " + repl).toBe(
        computeReplaceAll(text, pattern, repl, flags, REPLACE_CAP).changes.reduceRight(
          (s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to),
          text,
        ),
      );
    }
  });

  it("达到 REPLACE_CAP 时如实标 truncated，且只写上限那么多处", () => {
    const text = "x ".repeat(REPLACE_CAP + 5);
    const r = applyReplaceText(text, "x", "y", FLAGS);
    expect(r.truncated).toBe(true);
    // count is *what was written*, not what was seen. The engine stops at the cap
    // but counts the match that triggered the stop, so `countFile` reports
    // REPLACE_CAP + 1 — a tally used as a promise would over-report by one.
    expect(r.count).toBe(REPLACE_CAP);
    expect(r.text.split("y").length - 1).toBe(REPLACE_CAP);
    expect(countFile(text, "x", "y", FLAGS)).toEqual({ count: REPLACE_CAP + 1, truncated: true });
  });

  it("坏正则在 applyReplaceText 里返回 error 且原文不动", () => {
    const r = applyReplaceText("cat", "(", "d", { ...FLAGS, regex: true });
    expect(r.error).toBeTruthy();
    expect(r.text).toBe("cat");
    expect(countFile("cat", "(", "d", { ...FLAGS, regex: true }).error).toBeTruthy();
  });

  it("零宽匹配不写入（与文档内一致，避免每字符插一次）", () => {
    const r = applyReplaceText("abc", "x*", "y", { ...FLAGS, regex: true });
    expect(r.count).toBe(0);
    expect(r.text).toBe("abc");
  });
});
