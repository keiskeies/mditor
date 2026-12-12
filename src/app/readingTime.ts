/**
 * C-13 —— 阅读时长（《04》§3 C-13 / §5.8 / 裁决 58）。
 *
 * `docLength.ts` 已经按「汉字逐字计、拉丁按词计」分类计数（F-12），这里只差一步：
 * 「按字数 ÷ 速度 = 分钟」（《04》§3 C-13 对本仓证据的原话）。§3 C-13 另外写明
 * 「已有分类计数，直接复用，不新增扫描」—— 本模块因此一律收 `DocLength` 而不是文本：
 * 状态栏拿到的 `length` 就是 `EditorArea` 在 `onDocChanged` 里调 `measureDoc(text)`
 * 算出的那份（`stores.ts` editorInfoSlice），除法发生在**同一次** measureDoc 的结果上，
 * 不重扫，也不给 DocLength 加新字段。
 */
import { t } from "../i18n/index.js";
import type { DocLength } from "./docLength.js";

/** 中文阅读速度：《04》§5.8「中文 300–500 字/分取中值」。 */
export const CJK_PER_MIN = 350;
/** 拉丁阅读速度：《04》§5.8「拉丁 200–250 词/分取中值」。 */
export const LATIN_WPM = 220;

/**
 * `han / CJK_PER_MIN + latinWords / LATIN_WPM`（《04》§5.8 的公式原文）。
 *
 * 两个分母充任 han / latinWords 的裁决：《04》§3 C-13 要求「分别累加[中文字数 / 拉丁词数]
 * 各自除以各自速度后求和」，而 `DocLength.chars` = 汉字 + 假名 + 谚文 —— 假名/谚文与汉字
 * 同为「逐字」脚本，按 350/分不是错误口径，且在中文用户文档里占比可忽略；`DocLength.words`
 * 就是拉丁字母/数字的连续段，即 `latinWords` 的直接来源。两个分母必须来自同一次
 * `measureDoc` 的 chars/words —— 不新增扫描，也不给 DocLength 加字段。
 */
export function readingMinutes(len: DocLength): number {
  return len.chars / CJK_PER_MIN + len.words / LATIN_WPM;
}

/**
 * 纯分钟格式（《04》§5.8 原话：「不足 1 分钟显示『<1 分钟』，不显示 0」）。
 *
 * - `< 1`（含 0：空文档与极短文档走同一个文案，不单独造空态）→ 「<1 分钟」。
 * - `>= 1` 向下取整显示整数：阅读时长是「约数」不是精确计时（Typora 显示整数分钟），
 *   保留小数（如 `1.9 分钟`）会给人「精确到秒」的错觉，`1 分钟` 才是「约一分钟」的口吻
 *   （裁决 58）。
 */
export function readingMinutesLabel(minutes: number): string {
  return minutes < 1 ? t("status.readingUnderMin") : t("status.readingMin", { n: Math.floor(minutes) });
}

/**
 * 状态栏那一格（C-13）的显示形态：带动词前缀的「阅读 {n} 分钟」（英文 `~{n} min read`），
 * 说明这一格是「读这份文档要多久」，而不是又一个计数。不足 1 分钟沿用同一个「<1 分钟」
 * 文案（裁决同上：不显示 0，也不另造空态）。
 */
export function readingLabel(minutes: number): string {
  return minutes < 1 ? t("status.readingUnderMin") : t("status.reading", { n: Math.floor(minutes) });
}

/**
 * 格子的 hover 第二口径（与 `lengthTitle` 同一种形态，见 statusbar.tsx）：格子给一个
 * 总分钟数，hover 解释「这分钟数是怎么来的」——中文部分读多久、拉丁部分读多久。
 *
 * 只用「各自脚本的分钟」，不把 `CJK_PER_MIN` / `LATIN_WPM` 原样摊进 UI 文案：那会把
 * §5.8 的速度常量复制成 UI 字面量，将来把阅读速度做成用户可设（竞品表里 Typora 就是
 * 可设的）时，UI 字符串会悄悄过期；而「中 4 分钟 · 英 1 分钟」是不需要知道常量的用户
 * 口径。为让 hover 与格子的总和永不打架，两者都来自**同一次** `readingMinutes(len)`。
 */
export function readingSplitMinutes(len: DocLength): { cjk: number; latin: number; total: number } {
  const cjk = len.chars / CJK_PER_MIN;
  const latin = len.words / LATIN_WPM;
  return { cjk, latin, total: cjk + latin };
}

/**
 * hover 文案（title 与 aria-label 共用）：`4 分钟 · 中文 3 分钟 · 英文 1 分钟`。
 * 与 `lengthTitle` 同一条门控——单一脚本的文档（英文文案、中文日志）里只有一半有内容，
 * 「0 分钟」是噪音而不是第二口径，所以只有两种脚本都有内容时才展示分割。
 */
export function readingSplitLabel(len: DocLength): string {
  const { cjk, latin } = readingSplitMinutes(len);
  const parts = [readingMinutesLabel(cjk + latin)];
  if (len.chars > 0 && len.words > 0) {
    parts.push(`${t("status.cjkMin", { n: Math.floor(cjk) })} · ${t("status.latinMin", { n: Math.floor(latin) })}`);
  }
  return parts.join(" · ");
}
