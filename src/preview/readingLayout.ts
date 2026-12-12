/**
 * F-06 / F-07 — 预览阅读排版的数字与字体（《01》§3.2 F-06 / F-07 / §5.2.2 / §5.3.2）。
 *
 * Ruling 19 says a layout number belongs in TypeScript, because vitest runs with
 * `css:false` and a figure that only exists in a stylesheet drifts silently. These
 * are the published source, and they travel to CSS where CSS can read them:
 * `exportHtmlModel.builtinCss()` interpolates all of them into the exported sheet,
 * and `src/theme/tokens.css` declares the font stack as `--font-read`.
 *
 * The app's own `preview.css` cannot import them — a `@container` condition rejects
 * `var()` — so the stylesheet repeats the thresholds and the heading sizes as
 * literals and `tests/p1-preview-reading-contract.test.ts` proves the mirror by
 * reading the stylesheet text, the same way `tests/p1-preview-toolbar-contract.test.ts`
 * pins the 32px bar height. Runtime computed styles stay with §6.5 (Playwright).
 */

/**
 * 《01》§5.3.2 「行宽 | 正文 `max-width: 40em` | — | ≈80 拉丁字符 / 40 汉字，满足 WCAG 1.4.8」.
 * `em` on purpose: it tracks the reader's own `A−/A+` scale, so the *character* count
 * WCAG constrains stays constant while the absolute width grows with the type.
 */
export const READING_MEASURE_EM = 40;

/**
 * 《01》§5.2.2 「预览正文：默认最大宽度 `40em` 居中（≈80 拉丁字符 / 40 汉字），容器窄于
 * 520px 时取消居中并减小内边距」. Below this the gutters shrink; the measure stays
 * declared, because under 520px the pane is already narrower than 40em of our own type
 * (16px × 40 = 640px), so the cap is inert there by arithmetic rather than by override.
 * That is also why the switch that owns centring is never silently turned off by width.
 */
export const READING_WIDE_MIN_PX = 520;

/**
 * 《01》§5.2.2 「表格：包裹 `.table-scroll`，保留横向滚动；容器 <480px 时切换为堆叠行
 * （每行显示“列名：值”），避免逐字换行」.
 */
export const TABLE_STACK_MAX_PX = 480;

/**
 * F-07 — 《01》§5.3.2 「预览正文 | `"Source Han Sans SC", "Noto Sans CJK SC",
 * "Microsoft YaHei", system-ui, sans-serif` | 16 / 1.7 | 阅读态；可选衬线主题」.
 *
 * The stack is a *reading* stack, deliberately not `--font-ui`: F-07 is the complaint
 * that the preview was painted with the chrome font, so a document read in the preview
 * and read in the exported file should not look like two different documents. It is a
 * primitive (theme-invariant, like `--font-ui` / `--font-mono`) because a palette switch
 * changes ink, not typeface — the token contract asserts light.css never restyles it.
 *
 * 字体边界（《04》§5.3「字体问题单列」）：栈首的思源黑体 / Noto Sans CJK 在 Windows
 * **默认不预装**（Designer 假设的「思源阅读体验」在主力平台从未发生），真实用户机器
 * 上实际落到 Microsoft YaHei —— 一款没有为中西混排调过的字体。不随包分发字体
 * （+40–80MB 体积不在评估范围），接受系统回退并在此写明：阅读字体的保证边界是
 * 「栈与导出一致、两阅读面字形相同」，不是「某一款特定字体一定出现」。tokens.css
 * 的 `--font-read` 注释与此一致。
 *
 * Declared in `src/theme/tokens.css` as `--font-read`, and interpolated verbatim into
 * the exported sheet, which has no theme layer to inherit from.
 */
export const READING_FONT_STACK =
  '"Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';

/**
 * F-07 — 《01》§5.3.2 「预览标题 | 阅读字体 | h1 1.9em / h2 1.5em / h3 1.25em / h4 1.1em |
 * 600 字重」。H5/H6 continue the scale at the body size；字号级差在 h4 之后收尾，六级靠
 * 颜色继续分级（h5 → `--fg-dim`、h6 → `--fg-faint`，C-03《04》§3）：步长前三级是大三度
 * （1.25）的近似、h3 以下压平——16px 正文下 h4（1.1em）只比正文大 1.6px、与 h5 也只差
 * 1.6px，低于一眼可辨的阈值，所以 h4 之后颜色是诚实的区分手段。颜色本身属样式表层
 * （preview.css 的 h5/h6 规则与 builtinCss 的单档弱墨），这就是本文件不声明墨色的原因。
 *
 * The scale is `em` against the preview body size, so it follows `A−/A+`
 * (`--preview-font-scale`) instead of being re-measured per step. Live mode keeps its
 * own monospace heading metrics on purpose: 《01》§5.2.3 freezes the live body onto the
 * CodeMirror grid, and §6.3 puts live reading typography behind the Phase-2
 * 「光标/选区不跳」 experiment.
 */
export const HEADING_SCALE_EM = {
  h1: 1.9,
  h2: 1.5,
  h3: 1.25,
  h4: 1.1,
  h5: 1,
  h6: 1,
} as const;

/** 《01》§5.3.2 「600 字重」 — a heading is weight + size, never the accent hue (§5.3.5). */
export const HEADING_WEIGHT = 600;

/**
 * F-16 标题规则 — 《01》§5.3.5 「h1/h2 可加 2px accent 左规则」, the brand's heading
 * signature: body ink + weight, plus a short accent rule on h1/h2 only. It replaces the
 * pre-F-06 `border-bottom`, whose underline read as a link affordance on the biggest text
 * on the page (§3.2 F-06 「h1/h2 又有下边框」).
 *
 * 2px is 《01》's number, not 《02》:121's 3px — 《02》 states no matching CSS of its own, so
 * its own precedence rule sends the decision back to 《01》, and F-06 separately objects to a
 * 3px bar reading as a caret inside the heading. The rule stops at h2 because four stacked
 * bars is a rail, not an emphasis.
 *
 * 《00》§6.4 still calls the live heading 「行内联字号 1.6em 加粗 accent 色」; 《01》§5.3.5
 * 「标题不再等于链接色」 is the later ruling and 《02》:106 agrees 「不再使用链接蓝」, so accent
 * is a rule, never the ink of a heading.
 */
export const HEADING_RULE_PX = 2;

/**
 * The gap between the accent rule and the heading text, in `em` so it scales with the
 * heading instead of drifting on `A−/A+`. Belongs in TypeScript for the same reason as
 * the rest of this file: the exported sheet is string-interpolated, and until it was
 * published the two surfaces spelled the same figure two ways (`0.4em` / `.4em`).
 */
export const HEADING_RULE_INDENT_EM = 0.4;

/**
 * 垂直节奏（块间 / 标题 / 分隔线 / 页面内边距）——《04》§5.1（C-01，竞品对标的垂直节奏
 * 收敛）。C-01 是裁决 19（排版数字必须进 TypeScript，样式表读不到）的未完成部分：
 * `preview.css` 与 `builtinCss()` 曾经各写一套间距（上/左右内边距甚至互换），本组常量
 * 把它们收回这里，预览与导出插值同一组数。`preview.css` 无法 import 常量（`@container`
 * 条件拒绝 `var()`），故在样式表里保留字面量镜像——那条镜像由
 * `tests/p1-preview-reading-contract.test.ts` 读样式表文本 + 读本文件导出的常量交叉钉死。
 */

/**
 * 块间节奏：0.9 来自现行预览，1em 来自现行导出——收敛值取 1em，
 * 因为它同时是「段距」与「块距」，少一个特例就少一处漂移。
 * WCAG 1.4.8 的段距条款属 AAA，产品只承诺 AA，故此值不追 1.5×行距（见 C-02）。
 */
export const BLOCK_GAP_EM = 1;

/**
 * 标题上方留白。取 2em 与预览 1.2em 之间的 1.6em：标题的「归属感」靠上大下小，
 * 1.6 : 0.6 的下上比 ≈ 2.7，接近 Obsidian `--heading-spacing` 默认的 2.5 倍段距。
 */
export const HEADING_MARGIN_TOP_EM = 1.6;
export const HEADING_MARGIN_BOTTOM_EM = 0.6;

/** 分隔线；取导出侧 2em 与预览侧 1.4em 的中间偏上，理由同 HEADING_MARGIN_TOP。 */
export const HR_MARGIN_EM = 1.75;

/**
 * 页面内边距，四向各自成数：上 24 下 96（底部大留白是阅读态惯例），左右 48。
 * 现行导出把上/左右写反（3rem/1.5rem），此处以预览为准。
 */
export const DOC_PADDING = { top: 24, x: 48, bottom: 96 } as const;

/* ------------------------------------------------------------------ */
/* C-04 打印/PDF 排版——《04》§5.2（C-04 + 裁决 54）。                      */
/* ------------------------------------------------------------------ */

/**
 * 打印页纸张尺寸：《04》§5.2「`@page { size: A4; margin: 20mm 18mm; }`」。
 *
 * §5.2 的目标句是「A4 默认、页边距、避免中断」——A4 是裁决 54 定的**默认**纸型，
 * 不是「用户可选后的某一次选择」：这是一份单页内联样式表，没有设置层可谈。
 *
 * 发射为 ISO 216 定义的毫米数（A4 = 210×297mm）而非 `size: A4` 关键字：
 *   1. 裁决 19 要求数字在 TypeScript（`css:false` 让只在样式表里的数字对 vitest 不可见），
 *      发射关键字会让本常量的两个数变成装饰品；
 *   2. 关键字语义靠引擎翻译（关键词表是引擎内部映射），数值直写绕开那层翻译；
 *      P-4（《04》§4）「规范可用 ≠ 子特性可用」的探针侧照量媒体框换算毫米，
 *      两侧都以毫米对齐，探针与商品语言一致。
 *   3. 用 mm 而非 pt/in：A4 的惯用门槛就是毫米（ISO 216 以 mm 定义），§5.2 也以 mm
 *      书写；一个读物很少去的地方（打印）不值得引入第二套单位。
 */
export const PAGE_SIZE_A4_MM = { width: 210, height: 297 } as const;

/**
 * 打印页边距：《04》§5.2「`margin: 20mm 18mm`」——上下 20mm、左右 18mm。
 *
 * 不对称是**有意**的、按 §5.2 原值执行：上下 20mm 是无装订阅读页的传统留白（拇指
 * 持握不遮字、行首行尾呼吸），左右压到 18mm 是装订方向（书脊位）的既有惯例——侧边
 * 距收窄一档，把水平空间留给正文行（40em 行长在 A4 上本就吃紧，见 READING_MEASURE_EM
 * 的注释），而 20mm 与 18mm 的 2mm 差 < 一个行高，视觉上不构成「上下行不对齐」的
 * 观感。§5.2 把这条写死为裁决 54 的交付值，本文件不改数（改数 = 改裁决）。
 */
export const PAGE_MARGIN_MM = { top: 20, right: 18, bottom: 20, left: 18 } as const;

/**
 * 打印断行/孤行门槛：《04》§5.2「`p, li { orphans: 2; widows: 2; }`」。
 *
 * `orphans`（段首留在页底的行数）与 `widows`（段尾带到下一页的行数）各取 2，是
 * 中文排版「段不孤、行不单」的最低门槛（clreq §4.2 避头尾原则的段落侧应用）；取 2
 * 而非更大的 3 是因为正文行高 1.7（见头部 F-07 注释），三行孤行在 A4 上会白占近半
 * 页边距高度。§5.2 原值，不改数。
 */
export const PAGE_ORPHANS = 2;
export const PAGE_WIDOWS = 2;

/**
 * 标题不与正文拆页：《04》§5.2「`h1,h2,h3,h4 { break-after: avoid; }`」。
 *
 * `break-after: avoid` 表示「本元素之后不允许断页」，即标题落在一页**最后一行**时
 * 会把标题推到下一页——这正是注释「标题不落在页尾孤立」的机制：挂在页尾的标题与
 * 其正文分离，是阅读上比孤儿行更糟的断裂（标题是段落组的锚，见 HEADING_MARGIN_BOTTOM
 * 「上大下小归属感」的同源理由）。
 *
 * 深度取到 h4（不取 h5/h6）是 §5.2 的选择，保持原样：h5/h6 与正文同字号
 * （HEADING_SCALE_EM 中 h5/h6 = 1，仅靠颜色分级——C-03），视觉上已是正文一行，
 * 「标题孤立在页尾」的比例感不成立，为其设置断页约束反而给引擎更多重排约束。
 */
export const PAGE_BREAK_AFTER_AVOID_HEADINGS = ["h1", "h2", "h3", "h4"] as const;

/**
 * 整体块不拆页：《04》§5.2「`pre, blockquote, table, figure { break-inside: avoid; }`」。
 *
 * 现代属性是 `break-inside`；`page-break-inside` 是 CSS 2.1 时代的别名（Paged Media
 * Level 3 未重叠），Chromium 对别名的支持是「继续翻译」，两写并存只会多一份漂移。
 * 这里**只声明 `break-inside`**——裁决（记录在以本常量注释为锚的这份裁决里，p3
 * 测试对代码面断言）：旧引擎兼容性不是这个终端用户场景的诉求（导出 HTML 的接收端是
 * 2024 后的浏览器/WebView2，Chromium 158），而 `tests/m9-export-contract.test.ts` 的
 * 规则 8 与 `tests/m9-export.test.ts`、`tests/p2-print-entry.test.tsx` 断言的是「打印
 * 规则随文件交付」这一意图，不是 `page-break-inside` 这个拼写——断言随本裁决更新
 * （见该三处）。注意：builtinCss() 的行内注释**刻意不提** `page-break-inside` 字样，
 * 防旧拼写以任何形式（含注释）回流代码面。
 *
 * 为什么 table 必须 here：F-06 的表格走 `display:block` + `overflow:auto`（builtinCss
 * 注释），`overflow` 非 `visible` 会切断 `break-inside` 的一部分（`overflow` 元素内
 * 的拆页以盒边界为限，table→两侧是 auto 滚动，拆页点在代码页内仍生效）——但跨页拆
 * 开一张滚动表正是 §5.2 注释「块不拆页」要禁止的观感，故保留声明（探针负控可证）。
 */
export const PAGE_BREAK_INSIDE_AVOID = ["pre", "blockquote", "table", "figure"] as const;

/* ------------------------------------------------------------------ */
/* C-05 CJK 排版三项——《04》§5.3（C-05 + 裁决 55）。                      */
/*                                                                      */
/* 裁决 55 的「探针通过才做」有三档：line-break 必做（无代价）；          */
/* text-autospace 由 scripts/autospace-probe.mjs 探针实证后才交付；     */
/* text-wrap: pretty 仅导出。三个值都经本文件发射——预览样式表读不到     */
/* 常量（@container 拒绝 var()），故在 preview.css 保留字面镜像，         */
/* 契约测试 tests/p10-cjk-page-css.test.ts 读两边文本互钉（与           */
/* BLOCK_GAP_EM / builtinCss 的 `margin:0 0 1em` 对钉同一模式）。        */
/* ------------------------------------------------------------------ */

/**
 * 中西文自动间距：《04》§5.3「`text-autospace: normal`（自动在中西文之间加间距）」，
 * 裁决 55 的拟裁决意见是「条件 autospace」——探针通过才做。
 *
 * `scripts/autospace-probe.mjs` 在本机 Chromium 158 实测 **PASS**：同一段「中文
 * English 中文」下，normal 相对 base 的 Latin 串 +2.00px、整段 +4.00px（clreq 建议
 * ≤¼em ≈ 4px/16px 量级），负控 `none` 归零（Latin +0px、整段 +0px），textContent
 * 逐字不变——间距是**字距**（布局效应），不是空格字符，不动源码。
 *
 * 边界（两个阅读面 vs 编辑器直出）：本值是字距，不改变字宽栅格，但把中西文混排的
 * 阅读面间距交还给了引擎；编辑器是 CodeMirror 自己的渲染，不吃这条 CSS（裁决 55：
 * 「只影响预览与导出两条阅读面」）。preview.css 以字面镜像声明于 `.preview-doc`，
 * 导出由 `builtinCss()` 从本常量插值到 `body`（导出正文即阅读正文，继承到段落）。
 */
export const CJK_AUTOSPACE_VALUE = "normal";

/**
 * 导出末行孤儿再平衡：《04》§5.3「`text-wrap: pretty` **仅用于导出**（一次性生成，
 * 性能无所谓），预览里不加」。官方明说 pretty 「favors better layout over speed」，
 * 所以预览（实时渲染）与编辑器直出都不承担它的重排成本，只有导出这一条一次性路径
 * 使用——「仅导出」本身就是裁决 55 钉死的边界，不是实现偷懒。
 *
 * `scripts/pretty-probe.mjs` 实测本机 Chromium 158 **PASS**：扫 240–760px 宽度带，
 * pretty 在 600px/620px 处确实把末行孤儿词再平衡（末行宽 32→48px、48→64.67px，
 * computed 解析为 `pretty`），「加了却量不到差异」不成立。
 *
 * 声明位：`body` 一条、继承到段落（导出正文即阅读正文）。探针同时断言导出侧带、
 * 预览侧（preview.css）**不带**——性能代价的反面由契约钉住，防日后有人把 pretty
 * 搬进预览。
 */
export const EXPORT_TEXT_WRAP_PRETTY = "pretty";

/**
 * 避头尾断行收紧：《04》§5.3「`line-break: strict`（更严格的避头尾）」——收紧 CJK
 * 禁则（行首禁标点悬挂、行尾禁开括号），这是裁决 55 里**必做、无代价**的一项：它
 * 不改变字宽、字号、行高、栅格，所以预览与直出编辑器都不受影响（编辑器是 CodeMirror
 * 自己的渲染，不吃这条 CSS），只影响预览与导出两条阅读面。
 *
 * 与 autospace 不同，line-break 属 CSS Text 的稳定部分（本机 Chromium 158 无 MDN
 * 星号悬疑），故不设探针、直接交付。preview.css 字面镜像 + 契约测试与 builtinCss
 * 互钉（同 BLOCK_GAP_EM 模式）。
 */
export const CJK_LINE_BREAK_VALUE = "strict";
