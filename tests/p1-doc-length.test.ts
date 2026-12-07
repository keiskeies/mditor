/**
 * F-12 —— 文档长度口径（《01》§3.2 F-12）。
 *
 * 症状是一个量纲错误：`text.match(/[\w一-鿿]+/g)` 把一整段连续中文吃成一个匹配，三千字的
 * 中文文档显示成「18 词」。所以这里的断言全部围绕「同一个文档，两个计数分别是什么、状态栏
 * 显示哪一个」，而不是围绕实现方式 —— 实现要跑在每次击键的路径上（`EditorArea` 的
 * `onDocChanged`），口径却不能因为性能改写。
 */
import { describe, it, expect } from "vitest";
import {
  EMPTY_DOC_LENGTH,
  formatFileSize,
  groupThousands,
  measureDoc,
  primaryCount,
  type CountUnit,
} from "../src/app/docLength";

describe("F-12 measureDoc: 字数按字计、词数按词计", () => {
  it("连续中文逐字计数（旧正则给 1 的那个 bug）", () => {
    const len = measureDoc("这是一段中文，用来验证字数统计是否正确。");
    expect(len).toEqual({ chars: 18, words: 0, cjkDominant: true, bytes: 60 });
  });

  it("拉丁文本按空格分词，一个汉字都不算", () => {
    expect(measureDoc("Hello world, this is a test.")).toEqual({
      chars: 0,
      words: 6,
      cjkDominant: false,
      bytes: 28,
    });
  });

  it("混排文档两个计数同时成立，且不会把相邻的拉丁词与汉字粘成一个", () => {
    // 旧实现在这里给 5（alpha/beta/gamma/词/语），因为 `词` 自己就是一个 token
    expect(measureDoc("alpha beta gamma 词 语")).toEqual({
      chars: 2,
      words: 3,
      cjkDominant: false,
      bytes: 24,
    });
  });

  it("词由非字母数字边界划分，标点与连字符不算词内字符", () => {
    expect(measureDoc("one,two-three.four").words).toBe(4);
    expect(measureDoc("don't").words).toBe(2); // 撇号是标点：两个片段
  });

  it("带音标的拉丁字母算同一个词（口径覆盖西欧文本）", () => {
    expect(measureDoc("café naïve résumé").words).toBe(3);
  });

  it("数字算词：一份满是数字的表格不该显示 0", () => {
    expect(measureDoc("2024 2025 2026")).toEqual({ chars: 0, words: 3, cjkDominant: false, bytes: 14 });
  });

  it("假名与谚文按字计（排版单位就是字，没有词间空格可切）", () => {
    expect(measureDoc("日本語のテキスト").chars).toBe(8);
    expect(measureDoc("한국어 글자").chars).toBe(5);
  });

  it("辅助平面的汉字（扩展 B）计一个字，不会被拆成两个代理对", () => {
    expect(measureDoc("𠀋")).toEqual({ chars: 1, words: 0, cjkDominant: true, bytes: 4 });
    expect(measureDoc("𠀋𠀌𠮷")).toEqual({ chars: 3, words: 0, cjkDominant: true, bytes: 12 });
  });

  it("Markdown 语法与中英文标点都不计入任何一格", () => {
    const len = measureDoc("# 标题\n\n- **粗体** 与 `code`\n> 引用 | 表格");
    // 字数只来自 标题粗体与引用表格 这些字，`#`/`*`/`` ` ``/`>`/`|`/`-` 与空白不算
    expect(len.chars).toBe("标题粗体与引用表格".length);
    // 词只有反引号里那个 code；反引号本身是分隔符不是词内字符
    expect(len.words).toBe(1);
    expect(len.cjkDominant).toBe(true);
    // bytes 是整份缓冲区的 UTF-8 落盘大小：语法符号与标点都算进去（跟字数/词数的
    // 口径无关 —— 「有多大」问的是文件，不是正文）。这里 9 个 3 字节汉字 + 24 个 1
    // 字节 ASCII = 51 字节
    expect(len.bytes).toBe(51);
  });

  it("空串与全空白返回同一个 EMPTY 对象，且判定不成立", () => {
    expect(measureDoc("")).toBe(EMPTY_DOC_LENGTH);
    expect(measureDoc("   \n\t  ")).toEqual({ chars: 0, words: 0, cjkDominant: false, bytes: 7 });
    expect(measureDoc("   ").cjkDominant).toBe(false);
  });

  it("EMPTY_DOC_LENGTH 是不可变的默认值本身，不是某次测量的产物", () => {
    expect(EMPTY_DOC_LENGTH).toEqual({ chars: 0, words: 0, cjkDominant: false, bytes: 0 });
  });
});

describe("F-12 primaryCount: 主口径按字幅判定", () => {
  const zh = measureDoc("这是一段中文，用来验证字数统计是否正确。"); // 18 字 / 0 词
  const en = measureDoc("Hello world, this is a test."); // 0 字 / 6 词
  const mixed = measureDoc("alpha beta gamma 词 语"); // 2 字 / 3 词

  it("中文为主显示字数，英文为主显示词数（口径与数值同源）", () => {
    expect(primaryCount(zh, "auto")).toEqual({ value: 18, unitKey: "status.chars" });
    expect(primaryCount(en, "auto")).toEqual({ value: 6, unitKey: "status.words" });
  });

  it("判据是字幅占比，不是「字数 vs 词数」比大小", () => {
    // 「一个四字中文词加一句英文」：汉字 4 > 拉丁字母长度才判中文；
    // 反过来 2 字 vs 3 词若按计数比大小会判成英文 —— 这里两种算法结论相同，
    // 但下面这个例子只有字幅口径能判对。
    const fourCharWord = measureDoc("中文字词 supercalifragilistic"); // 4 字 vs 21 拉丁字母
    expect(fourCharWord.cjkDominant).toBe(false);
    expect(primaryCount(fourCharWord, "auto").unitKey).toBe("status.words");
    expect(primaryCount(mixed, "auto").unitKey).toBe("status.words");
  });

  it("字幅相等时取字数（产品默认语言是中文）", () => {
    const tie = measureDoc("中文 abc"); // 2 汉字 vs 3 拉丁字母 → 不是 tie，先看这个
    expect(tie.cjkDominant).toBe(false);
    const exact = measureDoc("中文 ab"); // 2 vs 2
    expect(exact.cjkDominant).toBe(true);
    expect(primaryCount(exact, "auto")).toEqual({ value: 2, unitKey: "status.chars" });
  });

  it("两个计数都是 0 时说字数：「0 词」对空文档是一句废话", () => {
    expect(primaryCount(EMPTY_DOC_LENGTH, "auto")).toEqual({ value: 0, unitKey: "status.chars" });
    const punctuationOnly = measureDoc("---\n\n***\n");
    expect(punctuationOnly).toEqual({ chars: 0, words: 0, cjkDominant: false, bytes: 9 });
    expect(primaryCount(punctuationOnly, "auto").unitKey).toBe("status.chars");
  });

  it("settings.countUnit 钉死口径时不再看文档语言", () => {
    const cases: [CountUnit, string, string][] = [
      ["chars", "status.chars", "status.chars"],
      ["words", "status.words", "status.words"],
      ["auto", "status.words", "status.chars"],
    ];
    for (const [unit, enKey, zhKey] of cases) {
      expect(primaryCount(en, unit).unitKey).toBe(enKey);
      expect(primaryCount(zh, unit).unitKey).toBe(zhKey);
    }
    // 钉死口径给的是那一格的计数本身，不是把另一个计数改名
    expect(primaryCount(zh, "words")).toEqual({ value: 0, unitKey: "status.words" });
    expect(primaryCount(en, "chars")).toEqual({ value: 0, unitKey: "status.chars" });
  });
});

describe("F-12 实现与口径必须逐码点等价", () => {
  /**
   * 口径的**定义**（《01》F-12 的三条规则，逐码点、只问 Unicode 属性，不做任何优化）。
   * `measureDoc` 为了不每击键重查一遍属性表而缓存了分类结果（见 docLength.ts 的
   * BMP_KIND/SUP_KIND），缓存一旦与规则不一致就是静默的口径漂移 —— 所以这里把它和定义
   * 逐码点对起来，而不是抽查几个字符。
   */
  const RULE_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const RULE_LATIN = /[A-Za-z0-9\u00c0-\u024f]/u;
  function byRule(text: string) {
    let chars = 0;
    let latin = 0;
    let words = 0;
    let inLatin = false;
    for (const ch of text) {
      if (RULE_CJK.test(ch)) {
        chars += 1;
        inLatin = false;
        continue;
      }
      if (RULE_LATIN.test(ch)) {
        latin += 1;
        if (!inLatin) words += 1;
        inLatin = true;
      } else {
        inLatin = false;
      }
    }
    return { chars, words, cjkDominant: chars > 0 && chars >= latin, bytes: new TextEncoder().encode(text).length };
  }

  it("每个 Unicode 码点的答案都和规则一致（含辅助平面汉字）", () => {
    const bad: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) {
        cp = 0xdfff; // 代理区不是码点，下一条测试单独覆盖
        continue;
      }
      const s = String.fromCodePoint(cp);
      if (byRule(s).chars !== measureDoc(s).chars || byRule(s).words !== measureDoc(s).words) {
        bad.push(cp.toString(16));
      }
    }
    expect(bad, `code points classified differently than the rule: ${bad.slice(0, 20).join(", ")}`).toEqual([]);
  });

  it("随机混排文档整体一致（词边界会暴露单字符测试看不到的错位）", () => {
    let seed = 0x2f6e2b1;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 3000; i++) {
      let s = "";
      for (let j = 0; j < 40; j++) {
        let cp = rnd(0x31000);
        if (cp >= 0xd800 && cp <= 0xdfff) cp = 0x24f;
        s += String.fromCodePoint(cp);
      }
      expect(measureDoc(s), `mismatch for ${JSON.stringify(s)}`).toEqual(byRule(s));
    }
  });

  it("落单的代理半区既不是字也不是词，并且会断开词", () => {
    // 编辑器里的正文几乎不会出现孤立代理，但 doc 是用户与外部程序写进来的，口径必须仍然闭合
    const lone = "ab\ud800cd";
    expect(measureDoc(lone)).toEqual(byRule(lone));
    expect(measureDoc("\udc00").chars).toBe(0);
    expect(measureDoc("\udc00").words).toBe(0);
    for (const s of ["𠀋a", "a𠀋", "𠀋𠀌ab cd", "x𠮷y", "\udbff\udfff", "\ud800𠀋"]) {
      expect(measureDoc(s), JSON.stringify(s)).toEqual(byRule(s));
    }
  });
});

describe("F-12 groupThousands: 《02》 画板 2 的「1,204 字」", () => {
  it("每三位一个分隔符", () => {
    expect([0, 999, 1000, 1204, 12345, 1234567].map(groupThousands)).toEqual([
      "0",
      "999",
      "1,000",
      "1,204",
      "12,345",
      "1,234,567",
    ]);
  });

  it("不用 toLocaleString：同一份断言在任何 locale 下都是这个字符串", () => {
    // 分组结果是运行环境 locale 的函数（de-DE 用 `.`），状态栏的数字会被逐字符断言，
    // 所以这里直接钉住 `1,204` —— 与《02》 画板 2 的写法一致。
    expect(groupThousands(1204)).toBe("1,204");
    expect(groupThousands(1204)).not.toBe((1204).toLocaleString("de-DE"));
  });
});

describe("§5.8 formatFileSize: 状态栏「有多大」走 1024 底、B/KB/MB 符号", () => {
  it("字节段：整数、不带单位小数", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1023)).toBe("1023 B");
  });

  it("整 1024 幂写整数，非整写一位小数", () => {
    expect(formatFileSize(1024)).toBe("1 KB"); // 1.0 → 整数
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(1048576)).toBe("1 MB");
  });

  it("把 app 自己的 32 MiB 上限读成设置里那个 32 MB（1024 底，与 MAX_READ_BYTES 同源）", () => {
    // 33554432 = 32*1024*1024，是 src-tauri 里 MAX_READ_BYTES 的值。十进制 1000 底会
    // 打成 33.6 MB，跟设置页对用户报的 32 MiB 对不上 —— 这条断言把两个数字钉死同口径。
    expect(formatFileSize(33554432)).toBe("32 MB");
  });

  it("越界的输入（负数 / 非有限）不崩，落到 0 B", () => {
    expect(formatFileSize(-5)).toBe("0 B");
    expect(formatFileSize(NaN)).toBe("0 B");
    expect(formatFileSize(Infinity)).toBe("0 B");
  });
});

describe("F-12 bytes: 逐字节等价 TextEncoder（落盘口径不是第二套数）", () => {
  it("混合 / 辅助平面 / 落单代理的输入，measureDoc().bytes 恒等于 TextEncoder", () => {
    const samples = [
      "这是一段中文，用来验证字数统计是否正确。",
      "Hello world, this is a test.",
      "𠀋𠀌𠮷 super",
      "ab\ud800cd", // 落单代理半区：TextEncoder 替换成 U+FFFD（3 字节）
      "# 标题\n\n- **粗体** 与 `code`",
      "",
    ];
    for (const s of samples) {
      expect(measureDoc(s).bytes, JSON.stringify(s)).toBe(new TextEncoder().encode(s).length);
    }
  });
});

describe("F-12 性能：测量跑在每次击键的路径上", () => {
  /** 《00》§7.5 的输入预算是 P95 ≤ 30 ms，测量必须只占其中很小一部分。 */
  const KEYSTROKE_BUDGET_MS = 3;
  const doc = "这是一段中文，用来验证字数统计是否正确。\n\nSome english words and 混排。\n";
  const big = doc.repeat(2600); // ≈ 8 万字符，与 m4-bench 的「8 万字符文档」同量级

  it("8 万字符文档的单次测量留足输入预算", () => {
    expect(big.length).toBeGreaterThan(50_000);
    const run = () => measureDoc(big);
    run();
    run();
    const started = performance.now();
    const iterations = 5;
    for (let i = 0; i < iterations; i++) run();
    const ms = (performance.now() - started) / iterations;
    console.log(`[bench] measureDoc over ${big.length} chars: ${ms.toFixed(2)}ms`);
    expect(ms).toBeLessThan(KEYSTROKE_BUDGET_MS);
  });

  it("典型文档长度（8k 字符）远低于预算", () => {
    const typical = big.slice(0, 8000);
    const run = () => measureDoc(typical);
    run();
    const started = performance.now();
    const iterations = 50;
    for (let i = 0; i < iterations; i++) run();
    const ms = (performance.now() - started) / iterations;
    console.log(`[bench] measureDoc over ${typical.length} chars: ${ms.toFixed(3)}ms`);
    expect(ms).toBeLessThan(1);
  });
});
