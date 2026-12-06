/**
 * F-16 品牌层 — the one wordmark (《01》 §6.3 「字标、强调色、标题规则、空状态插画」,
 * §7 验收「品牌字标与空状态视觉统一」).
 *
 * Before this there were three of them, each deciding for itself what the product is
 * called: Welcome drew a literal `M` beside `t("welcome.title")`, the status bar printed
 * the literal `MDitor`, and 关于 handed the literal to the host dialog. `BRAND_NAME` is
 * the answer now, so renaming the product is a one-line change again.
 *
 * The tile is optional because the two hosts ask different questions: Welcome is a first
 * impression and wants the mark, the status bar is 24px of chrome where 《00》 §4.2 promises
 * 「logo+路径面包屑」 as accent text. `tile={false}` is that call site saying so in the DOM
 * rather than a `display:none` hiding a node nobody asked for.
 *
 * The wordmark inherits its type size, so each host sets the type once in its own rule
 * (`.welcome__brand .brandmark__name`) instead of a size prop threading through JSX.
 */
import { BRAND_GLYPH, BRAND_NAME } from "../app/brand.js";

export function BrandMark({ tile = true }: { tile?: boolean }) {
  return (
    <span className="brandmark">
      {tile && (
        <span className="brandmark__tile" aria-hidden>
          <span className="brandmark__glyph">{BRAND_GLYPH}</span>
        </span>
      )}
      <span className="brandmark__name">{BRAND_NAME}</span>
    </span>
  );
}
