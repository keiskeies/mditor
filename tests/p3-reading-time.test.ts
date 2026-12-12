/**
 * C-13 —— 阅读时长（《04》§3 C-13 / §5.8 / 裁决 58 / 验收清单第 9 条）。
 *
 * 规格核心：`CJK_PER_MIN = 350`（中文 300–500 字/分取中值）、`LATIN_WPM = 220`
 * （拉丁 200–250 词/分取中值），公式 `minus = han / CJK_PER_MIN + latinWords / LATIN_WPM`；
 * 展示不足 1 分钟显示「<1 分钟」不显示 0；`docLength.ts` 已有分类计数，直接复用不新增扫描。
 *
 * 验收原文（§7 第 9 条）：「阅读时长：纯中文、纯英文、中英混排三 fixture，数字与手算一致」。
 * 所有 fixture 一律先 `measureDoc` 量出 chars/words，再喂给 `readingMinutes` —— 断言的是
 * 「按同一次遍历的口径算出多少分钟」，而不是绕过测量手写一个 DocLength（那测不出「复用
 * measureDoc」这一半）。
 */
import { describe, it, expect } from "vitest";
import { measureDoc, EMPTY_DOC_LENGTH } from "../src/app/docLength";
import {
  CJK_PER_MIN,
  LATIN_WPM,
  readingMinutes,
  readingLabel,
  readingMinutesLabel,
  readingSplitLabel,
  readingSplitMinutes,
} from "../src/app/readingTime";

describe("C-13 常量（《04》§5.8，裁决 19：数字必须带理由）", () => {
  it("CJK_PER_MIN = 350：中文 300–500 字/分取中值", () => {
    expect(CJK_PER_MIN).toBe(350);
  });

  it("LATIN_WPM = 220：拉丁 200–250 词/分取中值", () => {
    expect(LATIN_WPM).toBe(220);
  });
});

describe("C-13 readingMinutes：公式 = chars/350 + words/220，分母来自同一次 measureDoc", () => {
  it("纯中文 700 字 → 2 分钟（700 ÷ 350）", () => {
    const len = measureDoc("中".repeat(700));
    expect(len.chars).toBe(700);
    expect(len.words).toBe(0);
    // 手算：700 / 350 + 0 / 220 = 2
    expect(readingMinutes(len)).toBe(2);
  });

  it("纯中文 350 字 → 1 分钟（公式的可整除下界）", () => {
    const len = measureDoc("文".repeat(350));
    expect(readingMinutes(len)).toBe(1);
  });

  it("纯英文 440 词 → 2 分钟（440 ÷ 220）", () => {
    const len = measureDoc(Array.from({ length: 440 }, (_, i) => `w${i}`).join(" "));
    expect(len.chars).toBe(0);
    expect(len.words).toBe(440);
    // 手算：0 / 350 + 440 / 220 = 2
    expect(readingMinutes(len)).toBe(2);
  });

  it("中英混排 350 汉字 + 220 词 → 2 分钟（两种速度分别除再求和）", () => {
    const len = measureDoc("汉".repeat(350) + " " + Array.from({ length: 220 }, (_, i) => `w${i}`).join(" "));
    expect(len.chars).toBe(350);
    expect(len.words).toBe(220);
    // 手算：350 / 350 + 220 / 220 = 1 + 1 = 2。混排的数字与手算一致，说明分母分开算
    expect(readingMinutes(len)).toBe(2);
  });

  it("数字与拉丁字母同样按词计，进不了 chars 那一栏（口径与 docLength 同源）", () => {
    // 220 个纯数字段：words = 220、chars = 0，算出来的也是纯拉丁口径
    const len = measureDoc(Array.from({ length: 220 }, (_, i) => String(i)).join(" "));
    expect(len.words).toBe(220);
    expect(readingMinutes(len)).toBe(1);
  });
});

describe("C-13 格式化：不足 1 分钟显示「<1 分钟」，不显示 0", () => {
  it("readingMinutesLabel 的边界：0.99 → <1；1.0 → 1；1.01 → 1", () => {
    expect(readingMinutesLabel(0.99)).toBe("<1 分钟");
    expect(readingMinutesLabel(1.0)).toBe("1 分钟");
    expect(readingMinutesLabel(1.01)).toBe("1 分钟");
  });

  it("100 字（≈0.29 分钟）与空文档都走「<1 分钟」，不显示 0，也不另造空态", () => {
    const short = measureDoc("文".repeat(100));
    expect(readingMinutes(short)).toBeLessThan(1);
    expect(readingLabel(readingMinutes(short))).toBe("<1 分钟");
    // 空文档：0 / 350 + 0 / 220 = 0，同样落在 <1 分支 —— 空态不需要单独的文案
    expect(readingMinutes(EMPTY_DOC_LENGTH)).toBe(0);
    expect(readingLabel(EMPTY_DOC_LENGTH.chars / CJK_PER_MIN + EMPTY_DOC_LENGTH.words / LATIN_WPM)).toBe("<1 分钟");
  });

  it("≥1 分钟向下取整显示整数（阅读时长是约数，不是精确计时），带单位", () => {
    // 1.99 分钟 → 1，不是「2.0」也不是「1.9」：Typora 也是整数分钟
    expect(readingMinutesLabel(1.99)).toBe("1 分钟");
    expect(readingMinutesLabel(2.5)).toBe("2 分钟");
    expect(readingMinutesLabel(3.0)).toBe("3 分钟");
  });
});

describe("C-13 状态栏那一格的显示形态（裁决：带动词前缀的「阅读 {n} 分钟」）", () => {
  it("≥1 分钟：阅读 {n} 分钟", () => {
    expect(readingLabel(2)).toBe("阅读 2 分钟");
    expect(readingLabel(1.01)).toBe("阅读 1 分钟");
  });

  it("不足 1 分钟：阅读 <1 分钟（同一个 <1 文案，规格不显示 0）", () => {
    expect(readingLabel(0.9)).toBe("<1 分钟");
  });
});

describe("C-13 hover 第二口径：readingSplitMinutes / readingSplitLabel（与 lengthTitle 同形态）", () => {
  it("分脚本分钟 = 各自 chars/words ÷ 各自速度，总和 = readingMinutes", () => {
    const len = measureDoc("汉".repeat(350) + " " + Array.from({ length: 220 }, (_, i) => `w${i}`).join(" "));
    const split = readingSplitMinutes(len);
    expect(split.cjk).toBe(1); // 350 ÷ 350
    expect(split.latin).toBe(1); // 220 ÷ 220
    expect(split.total).toBe(readingMinutes(len));
  });

  it("hover 文案的总标签是 readingMinutesLabel，双脚本分割只在两种脚本都有内容时出现", () => {
    const mixed = measureDoc("汉".repeat(350) + " " + Array.from({ length: 220 }, (_, i) => `w${i}`).join(" "));
    expect(readingSplitLabel(mixed)).toBe("2 分钟 · 中文 1 分钟 · 英文 1 分钟");

    // 纯中文：分割不出现（「0 分钟」是噪音，同 lengthTitle 的 chars>0&&words>0 门控）
    const zh = measureDoc("中".repeat(700));
    expect(readingSplitLabel(zh)).toBe("2 分钟");
  });

  it("混排但各自 <1 分钟：主标签 <1 分钟，分割对各自向下取整为 0", () => {
    const len = measureDoc("中".repeat(9) + " five five five five five"); // 9 字 + 5 词
    expect(readingSplitMinutes(len).total).toBeLessThan(1);
    expect(readingSplitLabel(len)).toBe("<1 分钟 · 中文 0 分钟 · 英文 0 分钟");
  });
});
