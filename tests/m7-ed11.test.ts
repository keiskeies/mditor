/**
 * FR-ed-11（M7 slice 6）— 三个子项的纯模型层测试：拖放选区（分类）/
 * 粘贴纯文本保持缩进（P0）/ 行尾空格清理命令（P2）。
 *
 * 这一层之所以单独存在（而不是只测 CodeMirror 适配器）：jsdom 里跑不了真正的
 * 编辑器事件链，粘贴/拖放/清理的**规则**必须能在模型层被断言，否则它们只能靠
 * 手动清单验证（§7.5 的分层规则，和 `outlineFollowModel` / `breadcrumbModel` /
 * `minimapModel` 同一个切分）。
 *
 * 关键事实（都写进了 `frEd11Model.ts` 的注释，也在下面被断言）：
 *  - `fs.rs` 读取时把文件规整成 LF，写回时再补 CRLF ⇒ 编辑器 doc 永不含 `\r`；
 *    但剪贴板文本不经过那条路，CM6 的 `state.toText()` 只按 `\n` 切分，实测
 *    `Text.of("a\r\nb")` 会产生一行文本为 `"\r"` 的行 ⇒ CRLF 粘贴会注入裸 `\r`，
 *    保存时再叠上 CRLF ⇒ 每行粘贴文本后面多一个空行。这是本切片要修的 P0。
 *  - 行尾两空格在 markdown 里是硬换行（渲染成 `<br>`），删掉会改变渲染结果 ⇒
 *    清理命令必须保护它；围栏代码块体内的空格是程序文本，同样保护。
 *  - 「什么是代码块 / 什么是表格」在 app 里只能有一个答案 ⇒ 用
 *    `preview/blocks.ts` 的 `splitBlocks` 做交叉验证（防漂移）。
 */
import { describe, expect, it } from "vitest";
import { splitBlocks } from "../src/preview/blocks.js";
import {
  TAB_DRAG_TYPE,
  CLIPBOARD_FILTER_LIMIT,
  caretIndentOf,
  countTrimmableLines,
  dropLinkFor,
  hardBreakRun,
  indentContinuationLines,
  inRanges,
  isExternalFileDrop,
  isImagePath,
  isInternalTextDrag,
  isTabDrag,
  leadingWhitespaceOf,
  lineAllowsHardBreak,
  mayReindent,
  normalizePastedText,
  protectedTrailingRuns,
  scanFences,
  scanFencedRanges,
  scanTableRanges,
  trailingRunOf,
  trailingSpaceEdits,
  transformPastedText,
  trimFlags,
  trimPlan,
} from "../src/editor/frEd11Model.js";

/** apply a plan to the joined lines, so offsets are verified end-to-end */
function applyPlan(lines: readonly string[], plan: ReturnType<typeof trimPlan>): string {
  const doc = lines.join("\n");
  let out = "";
  let last = 0;
  for (const e of plan.edits) {
    out += doc.slice(last, e.from);
    last = e.to;
  }
  return out + doc.slice(last);
}

const linesOf = (doc: string): string[] => doc.split("\n");

describe("trailingRunOf — 行尾空白运行与硬换行判定", () => {
  it("没有行尾空白时返回 null（含纯空行）", () => {
    expect(trailingRunOf("hello")).toBeNull();
    expect(trailingRunOf("")).toBeNull();
    expect(trailingRunOf("a|b")).toBeNull();
  });

  it("识别空格与制表符组成的运行，位置在行尾", () => {
    const r = trailingRunOf("foo   \t ");
    expect(r).not.toBeNull();
    expect(r!.start).toBe(3);
    expect(r!.end).toBe(8);
    expect(r!.text).toBe("   \t ");
    expect(r!.keep).toBe(false); // 混合空白、结尾不是两个空格：不是硬换行
  });

  it("行尾两个空格 + 行内有内容 = 硬换行，必须保留（否则渲染会变）", () => {
    const r = trailingRunOf("first paragraph  ");
    expect(r!.keep).toBe(true);
    expect(r!.reason).toBe("hardBreak");
  });

  it("单个行尾空格不是硬换行，可以删", () => {
    expect(trailingRunOf("one space ")!.keep).toBe(false);
    expect(trailingRunOf("tab\t")!.keep).toBe(false);
  });

  it("整行只有空白时不构成硬换行（空白行删空是无损的）", () => {
    const r = trailingRunOf("    ");
    expect(r!.keep).toBe(false);
    expect(r!.text).toBe("    ");
  });

  it("围栏代码块内的行尾空白一律保护，理由记为 fence", () => {
    const r = trailingRunOf("  const x = 1;  ", { insideFence: true });
    expect(r!.keep).toBe(true);
    expect(r!.reason).toBe("fence");
  });

  it("hardBreakRun 只认「非空白之后 2+ 空格」", () => {
    expect(hardBreakRun("a  ")).toBe("  ");
    expect(hardBreakRun("a    ")).toBe("    ");
    expect(hardBreakRun("a ")).toBeNull();
    expect(hardBreakRun("a\t ")).toBeNull(); // tab 不构成硬换行
    expect(hardBreakRun("  ")).toBeNull(); // 纯空白行
    expect(hardBreakRun("  a")).toBeNull();
  });
});

describe("lineAllowsHardBreak — 哪些行不可能是段落", () => {
  it("ATX 标题行尾空格无 <br> 含义（含 0..3 空格缩进的标题）", () => {
    for (const h of ["# Title  ", "### Sub  ", "   ### Indented  "]) {
      expect(lineAllowsHardBreak([h], 0)).toBe(false);
    }
  });

  it("setext 下划线、主题分隔线、空列表项同样不是段落", () => {
    expect(lineAllowsHardBreak(["Title", "=====  "], 1)).toBe(false);
    expect(lineAllowsHardBreak(["---  "], 0)).toBe(false);
    expect(lineAllowsHardBreak(["***  "], 0)).toBe(false);
    expect(lineAllowsHardBreak(["-  "], 0)).toBe(false);
    expect(lineAllowsHardBreak(["3.   "], 0)).toBe(false);
  });

  it("普通段落、列表项正文、引用行允许硬换行", () => {
    expect(lineAllowsHardBreak(["just prose  "], 0)).toBe(true);
    expect(lineAllowsHardBreak(["- item text  "], 0)).toBe(true);
    expect(lineAllowsHardBreak(["> quoted  "], 0)).toBe(true);
  });

  it("标题闭合序列 `#` 也按标题处理（ATX 闭合式）", () => {
    expect(lineAllowsHardBreak(["# Title #  "], 0)).toBe(false);
  });
});

describe("scanFencedRanges — 与预览块切分同一条围栏规则", () => {
  it("反引号围栏：只返回**体内**行，不含标记行", () => {
    const l = linesOf("before\n```js\nconst a = 1;   \n```\nafter");
    expect(scanFencedRanges(l)).toEqual([[3, 3]]);
  });

  it("波浪号围栏同理，且必须同字符、不短于开启长度才算闭合", () => {
    const l = linesOf("~~~\nx\n```\ny\n~~~~\nz");
    // 开启 `~~~`（3），第一处 ``` 字符不同不算闭合；`~~~~`（4>=3）才算
    expect(scanFencedRanges(l)).toEqual([[2, 4]]);
  });

  it("未闭合的围栏一路到文档末尾（和预览 L104 一致）", () => {
    const l = linesOf("intro\n```\nopen body\nmore");
    expect(scanFencedRanges(l)).toEqual([[3, 4]]);
  });

  it("行首 0..3 个空格仍算围栏，4 个空格缩进不算（那是缩进代码，另一条规则）", () => {
    expect(scanFencedRanges(linesOf("   ```\ncode\n   ```"))).toEqual([[2, 2]]);
    expect(scanFencedRanges(linesOf("    ```\ncode\n    ```"))).toEqual([]);
  });

  it("闭合围栏后带信息串不算闭合（只有裸标记才闭合）", () => {
    const l = linesOf("```\nbody\n``` js\ntail");
    expect(scanFencedRanges(l)).toEqual([[2, 4]]);
  });

  it("空围栏（开启紧跟闭合）没有体行 ⇒ 不产生区间", () => {
    expect(scanFencedRanges(linesOf("```\n```"))).toEqual([]);
  });
});

describe("scanTableRanges — 复刻预览的表格识别（L191–197）", () => {
  it("表头 + 分隔行 + 连续含 | 的行 = 一张表（1-based 闭区间）", () => {
    const l = linesOf("a | b\n--- | ---\n1 | 2  \n3 | 4\n\nafter");
    expect(scanTableRanges(l)).toEqual([[1, 4]]);
  });

  it("只有含 | 的行但没有下一行分隔符 ⇒ 不是表", () => {
    expect(scanTableRanges(linesOf("x | y\nplain"))).toEqual([]);
  });

  it("表格被空行截断（与预览的 `!isBlank` 一致）", () => {
    const l = linesOf("h | i\n--- | ---\nr1 | x\n\nnot table");
    expect(scanTableRanges(l)).toEqual([[1, 3]]);
  });

  it("inRanges 判定边界为闭区间", () => {
    expect(inRanges(2, [[2, 4]])).toBe(true);
    expect(inRanges(5, [[2, 4]])).toBe(false);
    expect(inRanges(3, [])).toBe(false);
  });
});

describe("交叉验证 — 模型与预览 splitBlocks 不允许漂移", () => {
  const DOC = [
    "# Title  ",
    "",
    "paragraph line  ",
    "",
    "```rust",
    "fn main() {   ",
    "    println!(\"hi\");\t",
    "}",
    "```",
    "",
    "| a | b  |",
    "| --- | --- |",
    "| 1 | 2  |",
    "",
    "> quoted tail  ",
    "",
    "~~~",
    "tilde body   ",
    "~~~",
  ].join("\n");

  it("模型认定的围栏体行都落在预览的 code 块里，且 code 块内部行都被模型认定", () => {
    const lines = linesOf(DOC);
    const flags = trimFlags(lines);
    const code = splitBlocks(DOC).filter((b) => b.type === "code");
    expect(code.length).toBe(2); // rust + tilde
    const isCodeLine = (n: number) => code.some((b) => n > b.startLine && n < b.endLine);
    for (let i = 0; i < lines.length; i++) {
      expect(flags[i]!.insideFence, `line ${i + 1}`).toBe(isCodeLine(i + 1));
    }
  });

  it("模型认定的表格行与预览的 table 块行集完全一致", () => {
    const lines = linesOf(DOC);
    const flags = trimFlags(lines);
    const tables = splitBlocks(DOC).filter((b) => b.type === "table");
    expect(tables.length).toBe(1);
    const t = tables[0]!;
    for (let i = 0; i < lines.length; i++) {
      const inModel = flags[i]!.inTable;
      const inPreview = i + 1 >= t.startLine && i + 1 <= t.endLine;
      expect(inModel, `line ${i + 1}`).toBe(inPreview);
    }
  });

  it("trimFlags 逐行给出 fence / 标记行 / 表格 / 段落四项上下文", () => {
    const lines = linesOf("# H  \ntext  \n```\nsrc  \n```\n");
    const f = trimFlags(lines);
    expect(f[0]).toEqual({ insideFence: false, onFenceMarker: false, inTable: false, hardBreakAllowed: false });
    expect(f[1]).toEqual({ insideFence: false, onFenceMarker: false, inTable: false, hardBreakAllowed: true });
    expect(f[2]).toEqual({ insideFence: false, onFenceMarker: true, inTable: false, hardBreakAllowed: true });
    expect(f[3]).toEqual({ insideFence: true, onFenceMarker: false, inTable: false, hardBreakAllowed: true });
  });

  it("scanFences 同时给出体行区间与标记行行号，两者不重叠", () => {
    const l = linesOf("```\na\n```\ntext\n~~~ text\nb\n~~~");
    const f = scanFences(l);
    expect(f.bodies).toEqual([[2, 2], [6, 6]]);
    expect(f.markers).toEqual([1, 3, 5, 7]);
    for (const m of f.markers) expect(inRanges(m, f.bodies)).toBe(false);
    expect(scanFencedRanges(l)).toEqual(f.bodies); // 两个视图来自同一次扫描
  });
});

describe("trimPlan — 清理计划的四则规则与偏移", () => {
  it("规则 1：段落硬换行保留，普通行尾空白删掉", () => {
    const lines = linesOf("keep me  \ntrim me \nsingle\t");
    const plan = trimPlan(lines);
    expect(plan.edits.map((e) => e.line)).toEqual([2, 3]);
    expect(plan.keptHardBreaks).toBe(1);
    expect(applyPlan(lines, plan)).toBe("keep me  \ntrim me\nsingle");
  });

  it("行尾 3+ 空格同样是硬换行（CommonMark 只吃最后两个，删整段就没了 <br>）", () => {
    expect(hardBreakRun("a   ")).toBe("   ");
    const lines = linesOf("para   ");
    expect(trimPlan(lines).edits).toEqual([]);
    expect(trimPlan(lines).keptHardBreaks).toBe(1);
  });

  it("规则 2：围栏体行保留，围栏标记行自身可清理", () => {
    const lines = linesOf("```js  \nlet x = 1;  \n```  ");
    const plan = trimPlan(lines);
    expect(plan.edits.map((e) => e.line)).toEqual([1, 3]);
    expect(plan.keptFenceRuns).toBe(1);
    expect(applyPlan(lines, plan)).toBe("```js\nlet x = 1;  \n```");
  });

  it("规则 3：表格行尾空格是单元填充，照删不误（即使 ≥2 空格）", () => {
    const lines = linesOf("h1 | h2  \n--- | ---  \ncell | val  ");
    const plan = trimPlan(lines);
    expect(plan.edits.map((e) => e.line)).toEqual([1, 2, 3]);
    expect(plan.keptHardBreaks).toBe(0);
    expect(applyPlan(lines, plan)).toBe("h1 | h2\n--- | ---\ncell | val");
  });

  it("规则 4：纯空白行整个清空", () => {
    const lines = linesOf("a\n   \nb\t");
    const plan = trimPlan(lines);
    expect(applyPlan(lines, plan)).toBe("a\n\nb");
  });

  it("已清理的文档产生空计划（命令据此置灰）", () => {
    const plan = trimPlan(linesOf("# clean\ntext\n"));
    expect(plan.edits).toEqual([]);
    expect(plan.removedChars).toBe(0);
    expect(countTrimmableLines(linesOf("# clean\ntext\n"))).toBe(0);
  });

  it("removedChars 与每条 edit 的 removed 之和一致，且行号随 firstLine 平移", () => {
    const lines = linesOf("x \ny\t");
    const plan = trimPlan(lines, { firstLine: 41 });
    expect(plan.edits.map((e) => e.line)).toEqual([41, 42]);
    expect(plan.removedChars).toBe(plan.edits.reduce((s, e) => s + e.removed, 0));
    expect(plan.removedChars).toBe(2);
  });

  it("选区作用域：给 firstLine + 与切片对齐的全篇 flags，上下文来自全篇", () => {
    const doc = linesOf("intro  \n```  \ncode line  \n```  \ntail  ");
    const flags = trimFlags(doc).slice(1, 4); // 全篇扫描后按切片对齐取用
    const slice = doc.slice(1, 4); // ``` / code line / ```
    const plan = trimPlan(slice, { firstLine: 2, flags });
    expect(plan.edits.map((e) => e.line)).toEqual([2, 4]); // 围栏标记行清理，体行保留
    expect(plan.keptFenceRuns).toBe(1);
    expect(applyPlan(slice, plan)).toBe("```\ncode line  \n```");
  });

  it("flags 必须与切片逐行对齐：对齐错开会漏删或错删", () => {
    const doc = linesOf("intro  \n```  \ncode line  \n```  ");
    const aligned = trimFlags(doc).slice(1, 4);
    const ok = trimPlan(doc.slice(1, 4), { firstLine: 2, flags: aligned });
    // 全篇 flags 未对齐 ⇒ 体行被当成普通段落清理掉（这正是必须对齐的原因）
    const misaligned = trimPlan(doc.slice(1, 4), { firstLine: 2, flags: trimFlags(doc) });
    expect(ok.edits.map((e) => e.line)).toEqual([2, 4]);
    expect(misaligned.edits.map((e) => e.line)).toContain(3);
  });

  it("protectedTrailingRuns 统计被保护的运行数（硬换行 + 围栏）", () => {
    const lines = linesOf("para  \n```\ncode  \n```\nnormal ");
    expect(protectedTrailingRuns(lines)).toBe(2);
    expect(trimPlan(lines).keptHardBreaks + trimPlan(lines).keptFenceRuns).toBe(2);
  });

  it("行尾空白在标题 / 分隔线 / 空列表项上都被清理", () => {
    const lines = linesOf("# H  \n***  \n-  \n");
    expect(applyPlan(lines, trimPlan(lines))).toBe("# H\n***\n-\n");
    expect(trimPlan(lines).edits.length).toBe(3);
  });

  it("trailingSpaceEdits 是 trimPlan 的简写（同一批偏移）", () => {
    const lines = linesOf("a  \nb\t\n");
    expect(trailingSpaceEdits(lines)).toEqual(trimPlan(lines).edits);
  });
});

describe("normalizePastedText — CRLF 粘贴不再注入裸 \\r", () => {
  it("CRLF / 单独 CR / \\n\\r / \\u0085 / 行分隔符都规整成 LF", () => {
    expect(normalizePastedText("a\r\nb", "\n")).toBe("a\nb");
    expect(normalizePastedText("a\rb", "\n")).toBe("a\nb");
    expect(normalizePastedText("a\n\rb", "\n")).toBe("a\nb");
    expect(normalizePastedText("a\u0085b", "\n")).toBe("a\nb");
    expect(normalizePastedText("a\u2028b\u2029c", "\n")).toBe("a\nb\nc");
  });

  it("纯 LF 文本原样返回（常见路径不多余复制）", () => {
    const s = "a\nb\nc";
    expect(normalizePastedText(s, "\n")).toBe(s);
  });

  it("目标是 CRLF 时（doc 万一用 CRLF）统一成 CRLF，不出现混合", () => {
    expect(normalizePastedText("a\r\nb\rc", "\r\n")).toBe("a\r\nb\r\nc");
  });

  it("规整后 CM6 的行切分不再产生 `\\r` 文本行（复刻实测到的缺陷）", () => {
    const fixed = normalizePastedText("first\r\nsecond\r\n", "\n");
    expect(fixed.split("\n").every((l) => !l.includes("\r"))).toBe(true);
    const broken = "first\r\nsecond\r\n"; // 修复前的行为
    expect(broken.split("\n").some((l) => l.includes("\r"))).toBe(true);
  });
});

describe("indentContinuationLines — P0：粘贴块保持缩进", () => {
  it("单行粘贴不动（没有续行需要对齐）", () => {
    expect(indentContinuationLines("one line", "  ")).toBe("one line");
    expect(indentContinuationLines("  leading only", "")).toBe("  leading only");
  });

  it("按最小缩进整体平移，块内相对结构原样保留", () => {
    const out = indentContinuationLines("    def foo():\n        return 1", "");
    expect(out).toBe("def foo():\n    return 1");
  });

  it("续行加上光标行的缩进；首行不再加（它插在原缩进之后）", () => {
    const out = indentContinuationLines("def foo():\n    return 1", "  ");
    expect(out).toBe("def foo():\n      return 1");
  });

  it("Tab 单元保留；基线按列宽计算（tab=4 格）", () => {
    expect(indentContinuationLines("\tdeep\n\t\tdeeper", "")).toBe("deep\n\tdeeper");
  });

  it("tab 超过基线时超出部分还原成空格，保持列深而不是丢掉缩进", () => {
    // 基线 = "  two" 的 2 列；"\tdeep" 是 4 列 ⇒ 相对深度 2 列
    expect(indentContinuationLines("\tdeep\n  two", "")).toBe("  deep\ntwo");
  });

  it("只含空白的行清空（那正是清理命令要删的东西）", () => {
    const out = indentContinuationLines("    a\n   \n    b", "");
    expect(out).toBe("a\n\nb");
  });

  it("空粘贴与全空白粘贴不产生任何缩进垃圾", () => {
    expect(indentContinuationLines("", "  ")).toBe("");
    expect(indentContinuationLines("  \n   ", "  ")).toBe("\n");
    expect(indentContinuationLines("\n", "  ")).toBe("\n");
  });

  it("行内粘贴（光标在行中间）不会给续行加上原文后面的内容", () => {
    const out = indentContinuationLines("x | y\nz", "  ");
    expect(out).toBe("x | y\n  z");
  });

  it("粘贴代码块到列表项里：列表 2 格、块内 4 格，不变成 8 格", () => {
    const pasted = "    code one\n        code two";
    const out = indentContinuationLines(pasted, "  ");
    expect(leadingWhitespaceOf(out.split("\n")[1]!)).toBe("      ");
  });

  it("粘贴块行数保持不变（多选粘贴依赖这个不变式）", () => {
    for (const doc of ["a\nb", "  a\n\n  b", "\t x\ny\n  z"]) {
      expect(indentContinuationLines(doc, "    ").split("\n").length).toBe(doc.split("\n").length);
    }
  });

  it("对已对齐的块二次应用是幂等的", () => {
    const once = indentContinuationLines("  a\n    b", "");
    expect(indentContinuationLines(once, "")).toBe(once);
  });

  it("caretIndentOf 取的是行前导空白本身（tab 也照原样）", () => {
    expect(caretIndentOf("    x = 1")).toBe("    ");
    expect(caretIndentOf("\tdepth")).toBe("\t");
    expect(caretIndentOf("no indent")).toBe("");
  });
});

describe("transformPastedText — 适配器实际调用的一条链", () => {
  it("先规整换行再重排缩进（一次调用完成 P0 的两半）", () => {
    // 基线 4 列被剥掉；续行 = 光标行缩进(2) + 相对深度(4) = 6 列
    const out = transformPastedText("    a\r\n        b\r\n", { lineText: "  caret line" });
    expect(out).toBe("a\n      b\n");
    expect(out.includes("\r")).toBe(false);
  });

  it("多光标粘贴只做换行规整，不动缩进（每行对应一个选区）", () => {
    const out = transformPastedText("    a\r\n    b", { lineText: "  x", selections: 3 });
    expect(out).toBe("    a\n    b");
  });

  it("超过体积上限只跳过重排，换行规整照做（\\r 是数据缺陷不是格式偏好）", () => {
    const big = "x\r\n".repeat(400);
    const out = transformPastedText(big, { lineText: "  y", limit: 100 });
    expect(out.includes("\r")).toBe(false);
    expect(out).toBe("x\n".repeat(400));
    expect(mayReindent(1_000)).toBe(true);
    expect(mayReindent(CLIPBOARD_FILTER_LIMIT)).toBe(true);
    expect(mayReindent(CLIPBOARD_FILTER_LIMIT + 1)).toBe(false);
  });

  it("单光标且体积在限内时，缩进重排生效", () => {
    const out = transformPastedText("    a\n        b", { lineText: "  y", limit: 1_000 });
    expect(out).toBe("a\n      b"); // 光标行缩进 2 + 块内相对 4
  });
});

describe("拖放分类与 FR-file-13 链接形态", () => {
  it("Files / Tauri 载荷 / uri-list 都是外部文件拖放（优先于 text/plain）", () => {
    expect(isExternalFileDrop(["text/plain", "Files"])).toBe(true);
    expect(isExternalFileDrop(["application/x-tauri-file-drop"])).toBe(true);
    expect(isExternalFileDrop(["text/uri-list"])).toBe(true);
    expect(isExternalFileDrop(["text/plain"])).toBe(false);
  });

  it("只有内部文本拖放才交给 CodeMirror 处理选区移动", () => {
    expect(isInternalTextDrag(["text/plain"])).toBe(true);
    expect(isInternalTextDrag(["text/plain", "text/html"])).toBe(true);
    expect(isInternalTextDrag(["text/plain", "Files"])).toBe(false);
    expect(isInternalTextDrag(["text/html"])).toBe(false);
  });

  it("两类判定互斥（同一次拖放不能既是外部又是内部）", () => {
    for (const types of [["text/plain"], ["Files"], ["text/plain", "Files"], ["text/uri-list", "text/plain"]]) {
      const external = isExternalFileDrop(types);
      expect(external && isInternalTextDrag(types)).toBe(false);
    }
  });

  it("三类判定互斥：外部文件 / 编辑器选区 / 标签条换序（FR-tab-01）", () => {
    for (const types of [
      ["text/plain"],
      ["Files"],
      ["text/plain", "Files"],
      ["text/uri-list", "text/plain"],
      [TAB_DRAG_TYPE],
    ]) {
      const external = isExternalFileDrop(types);
      const internal = isInternalTextDrag(types);
      const tab = isTabDrag(types);
      // at most one of the three may claim any single drag
      expect(Number(external) + Number(internal) + Number(tab)).toBeLessThanOrEqual(1);
    }
  });

  it("标签条拖放只带私有类型：既不是文件也不是文本（B63）", () => {
    expect(TAB_DRAG_TYPE).toBe("application/x-mditor-tab");
    expect(isTabDrag([TAB_DRAG_TYPE])).toBe(true);
    expect(isTabDrag(["text/plain"])).toBe(false);
    // the strip must not put text/plain on the transfer, or CodeMirror would insert
    // the tab id into the document and the window handler could misread the drop
    expect(isInternalTextDrag([TAB_DRAG_TYPE])).toBe(false);
    expect(isExternalFileDrop([TAB_DRAG_TYPE])).toBe(false);
    // and if a future browser did add one, the private type still wins the read
    expect(isTabDrag([TAB_DRAG_TYPE, "text/plain"])).toBe(true);
  });

  it("图片拖放生成 ![]()，其它文件生成 []()，目标里的空格与括号被转义", () => {
    expect(dropLinkFor("shot.png", "assets/shot.png", true)).toBe("![shot](assets/shot.png)");
    expect(dropLinkFor("notes.md", "notes/notes.md", false)).toBe("[notes](notes/notes.md)");
    expect(dropLinkFor("a b.md", "my dir/a b.md", false)).toBe("[a b](my%20dir/a%20b.md)");
    expect(dropLinkFor("x.md", "we(ird).md", false)).toBe("[x](we\\(ird\\).md)");
  });

  it("扩展名大小写与两种路径分隔符都按图片判定；无扩展名不是图片", () => {
    expect(isImagePath("a/b/c.PNG")).toBe(true);
    expect(isImagePath("C:\\x\\y.jpeg")).toBe(true);
    expect(isImagePath("notes.md")).toBe(false);
    expect(isImagePath("noext")).toBe(false);
  });

  it("leadingWhitespaceOf 不吞非空白字符，也不越界", () => {
    expect(leadingWhitespaceOf("   x")).toBe("   ");
    expect(leadingWhitespaceOf("x")).toBe("");
    expect(leadingWhitespaceOf(" \t \t")).toBe(" \t \t");
  });
});
