/**
 * F-12 —— 文档长度口径（《01》§3.2 F-12 / §7 P1「中文文档显示字数」 / 《02》 画板 2）。
 *
 * 旧实现是 `text.match(/[\w\u4e00-\u9fff]+/g)`：`+` 把一整段连续中文吃成一个匹配，于是
 * 三千字的中文文档显示成「18 词」。这不是精度问题，是量纲错了 —— 中文的计量单位是字。
 * 《02》 画板 2 定案的就是这一格：「状态栏显示『1,204 字』而非中文按空格切出的『词』」。
 *
 * 三条口径，都是为了让这个数字能回答「有多长」（§4 原则 2「状态可解释」）：
 *
 *  1. **汉字逐字计，拉丁词逐个计**。假名/谚文同理 —— 这些文字的排版单位就是字，没有词间
 *     空格可切。数字与拉丁字母一起算词，因为它们同样按空格走。
 *  2. **标点、空白与 Markdown 语法都不算**。`#`、`*`、`|`、`>` 是语法不是正文，算进去会让
 *     「多一个列表符号」也改变读数；中英文标点同样不算 —— F-12 的症状是「连续中文被当成
 *     一个词」，量纲修正靠的是逐字计，不需要把 `，` 也算一个字来凑数。
 *  3. **主口径按字幅占比判定，不比较两个计数的大小**。`chars` 与 `words` 是两个单位的计数，
 *     比大小等于比「字多还是词多」：一个四字中文词是 4 字 / 1 词，永远判成中文为主。判据
 *     改到同一量纲下 —— 汉字字幅 vs 拉丁字幅。字幅相等时取字数（产品默认语言是中文）。
 *
 * 两个计数都留在 store 里：状态栏按主口径显示一格，`title` 同时给出 `1,204 字 · 127 词`
 * （《01》F-12 的第二个方案），混合文档仍能看到另一口径，只是不占常驻宽度。
 */

/**
 * 汉字 + 假名 + 谚文：逐字计长的文字。**不带 `g`** —— 逐字符调用 `test()` 时，全局正则的
 * `lastIndex` 会停在 1，下一个单字符输入就从末尾开始匹配从而恒返回 false（第一个字符对、
 * 之后隔一个错一个）。`u` 属性转义自 ES2018 起可用，运行时是 WebView。
 */
const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** 拉丁字母与数字：按空格分组的「词」。同样不带 `g`，理由同上。 */
const LATIN_LETTER = /[A-Za-z0-9\u00c0-\u024f]/u;

/** `settings.countUnit` 的取值：`auto` 走字幅判定，另两项钉死口径。 */
export type CountUnit = "auto" | "chars" | "words";

export interface DocLength {
  /** 字数：CJK 字符逐字计数。 */
  chars: number;
  /** 词数：拉丁字母/数字的连续段计数。 */
  words: number;
  /** 中文为主 ⇒ 自动口径取字数。见文件头第 3 条。 */
  cjkDominant: boolean;
  /**
   * §5.8「文件大小（可选）」：缓冲区内容的 UTF-8 字节数，即落盘 payload 的大小。
   * 与 chars/words 同源（同一次遍历算出），所以状态栏看到的「多大」永远和「多长」
   * 来自同一份内容 —— 而不是另发一次磁盘 stat 读到的一份可能已经过期的快照。
   */
  bytes: number;
}

/** Exported so store resets and the empty-document case share one object. */
export const EMPTY_DOC_LENGTH: DocLength = { chars: 0, words: 0, cjkDominant: false, bytes: 0 };

/**
 * 分类结果按码元记忆。
 *
 * 逐字符 `regex.test()` 是对同一段 Unicode 属性的重复查询：8 万字符的中文文档实测 1.7 ms，
 * 而 `measureDoc` 挂在 `EditorArea` 的 `onDocChanged` 上，每次击键都要跑一遍（《00》§7.5 的
 * 输入预算是 P95 ≤ 30 ms，其中大部分属于语法着色与预览增量）。查表后同一文档 0.1 ms。
 *
 * 表不是第二份口径，只是缓存：`bumpKind`/`supKind` 首次遇到某个码元时仍然问一遍上面两条
 * 属性类规则，之后复用答案。`tests/p1-doc-length` 逐个码点比对「朴素规则」与本实现，所以
 * 这张表算错任何一个码点都会红。代理区（0xD800–0xDFFF）不进表 —— 它们不是码点，由
 * `measureDoc` 自己配对处理。
 */
const OTHER = 0;
const IS_CJK = 1;
const IS_LATIN = 2;
const UNCLASSIFIED = 255;
const BMP_KIND = new Uint8Array(0x10000).fill(UNCLASSIFIED);
/** 辅助平面按码点记（键是代理对算出的 codePoint，数量有限：扩展汉字/假名兼容区就那么几段）。 */
const SUP_KIND = new Map<number, number>();

function bmpKind(unit: number): number {
  const cached = BMP_KIND[unit]!;
  if (cached !== UNCLASSIFIED) return cached;
  const ch = String.fromCharCode(unit);
  const kind = CJK_LETTER.test(ch) ? IS_CJK : LATIN_LETTER.test(ch) ? IS_LATIN : OTHER;
  BMP_KIND[unit] = kind;
  return kind;
}

/**
 * 一次遍历拿到全部四个数：状态栏每敲一键都要重算，不能扫多遍。
 *
 * `bytes` 也在这一遍里累计 —— 单独跑 `new TextEncoder().encode(text)` 会为每次击键
 * 分配一份编码结果，正是本模块要避免的（见文件头）。累计的算法与 `TextEncoder` 逐字节
 * 一致：BMP 码点 1/2/3 字节、代理对 4 字节、落单的代理半区按替换字符 U+FFFD 计 3 字节，
 * 所以它算出的数恒等于 `TextEncoder().encode(text).length`（`tests/p1-doc-length` 用同一段
 * 文本比对两条路径）。
 *
 * 用 `charCodeAt` 而不是 `for…of`：后者的迭代器协议在热路径上更贵，但两者的**语义必须完全
 * 一致** —— 代理对算一个码点，落单的代理半区算「非字母」（既不是字也不是词，并且断开词）。
 */
export function measureDoc(text: string): DocLength {
  if (!text) return EMPTY_DOC_LENGTH;
  let chars = 0;
  let latinChars = 0;
  let words = 0;
  let bytes = 0;
  let inLatin = false;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0xd800 || unit > 0xdfff) {
      bytes += utf8Len(unit);
      const kind = bmpKind(unit);
      if (kind === IS_CJK) {
        chars += 1;
        inLatin = false;
      } else if (kind === IS_LATIN) {
        latinChars += 1;
        if (!inLatin) words += 1;
        inLatin = true;
      } else {
        inLatin = false;
      }
      continue;
    }
    const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    const isPair = unit < 0xdc00 && next >= 0xdc00 && next <= 0xdfff;
    if (!isPair) {
      bytes += 3; // 落单的代理半区：TextEncoder 会把它替换成 U+FFFD（3 字节）
      inLatin = false;
      continue;
    }
    i += 1;
    bytes += 4;
    const cp = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
    let kind = SUP_KIND.get(cp);
    if (kind === undefined) {
      kind = CJK_LETTER.test(String.fromCodePoint(cp)) ? IS_CJK : OTHER;
      SUP_KIND.set(cp, kind);
    }
    if (kind === IS_CJK) chars += 1;
    inLatin = false;
  }
  return { chars, words, cjkDominant: chars > 0 && chars >= latinChars, bytes };
}

/**
 * 一个 BMP 码点的 UTF-8 字节数：U+007F 以下 1 字节，U+07FF 以下 2 字节，其余 3 字节。
 * 代理码点不从这里进来（走上面的 4 字节分支），所以 0xd800 以上一律按 3 字节。
 */
function utf8Len(unit: number): number {
  return unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
}

/** 状态栏那一个数与那一格的单位，由同一条规则决定（不会一个说字一个说词）。 */
export function primaryCount(
  len: DocLength,
  unit: CountUnit,
): { value: number; unitKey: "status.chars" | "status.words" } {
  // `words === 0` 也算「该说字数」：空文档与纯标点文档两个计数都是 0，此时「0 词」是一句
  // 废话，而产品默认语言是中文 —— 显示「0 字」才是同一种口吻。有拉丁词可数时才换词。
  const byChars = unit === "chars" || (unit === "auto" && (len.cjkDominant || len.words === 0));
  return byChars ? { value: len.chars, unitKey: "status.chars" } : { value: len.words, unitKey: "status.words" };
}

/**
 * `1,204` —— 《02》 画板 2 的写法。不用 `toLocaleString()`：状态栏的数字会被逐字符断言，
 * 而分组结果是运行环境 locale 的函数（同一份测试在 en-US 与根 locale 下会得到 `1,204` 与
 * `1.204` 两种字符串）。
 */
export function groupThousands(n: number): string {
  const digits = String(Math.trunc(Math.abs(n)));
  return (n < 0 ? "-" : "") + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * §5.8「文件大小（可选）」: a statusbar readout of `DocLength.bytes` in a compact,
 * locale-independent form (`1.2 KB`, `32 MB`, `512 B`).
 *
 * Two deliberate choices:
 *  - **1024 base, not 1000.** The app's own size cap is 32 MiB (`MAX_READ_BYTES`,
 *    `src-tauri/src/commands/fs.rs`), so `33554432` bytes must read as `32 MB`, the
 *    number the user already sees in 设置. A decimal-1000 formatter would print
 *    `33.6 MB` and the two would disagree.
 *  - **Literal `B`/`KB`/`MB`/`GB`/`TB` symbols, not i18n.** The statusbar's numbers are
 *    asserted character-for-character in jsdom, and `toLocaleString`'s grouping is a
 *    function of the host locale (the `groupThousands` note above). Unit symbols are the
 *    one thing that is the same in every language, so they stay out of the dictionaries.
 *
 * Precision mirrors `groupThousands`'s compactness: bytes are whole; a scaled unit keeps
 * one decimal only when it is not itself whole, so `1024` is `1 KB` (not `1.0 KB`) and
 * `12345` is `12 KB`.
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const UNITS = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(bytes)} B`;
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} ${UNITS[unit]}`;
}
