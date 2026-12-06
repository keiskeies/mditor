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
 * Declared in `src/theme/tokens.css` as `--font-read`, and interpolated verbatim into
 * the exported sheet, which has no theme layer to inherit from.
 */
export const READING_FONT_STACK =
  '"Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';

/**
 * F-07 — 《01》§5.3.2 「预览标题 | 阅读字体 | h1 1.9em / h2 1.5em / h3 1.25em / h4 1.1em |
 * 600 字重」。H5/H6 continue the scale at the body size (h6 dims to `--fg-dim`, which is
 * a colour decision and therefore belongs to the stylesheet).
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
