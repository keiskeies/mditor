/**
 * B64 contract (user report 2026-10-27): the preview pane's split floor.
 *
 * The split-layout numbers live in TypeScript, not in `preview.css`, and travel to CSS
 * as an inline style — the `minimapGeometry.ts` pattern from §5.1, and the reason
 * ruling 19 exists: vitest runs with `css:false`, so a number that only appears in a
 * stylesheet has no test coverage at all and silently drifts.
 *
 * `tests/m4-lazy.test.tsx` asserts the same floor as a *literal* on the mounted pane
 * (that file must not import the preview subtree outside the `lazy.ts` seam, or its
 * chunk-budget assertions stop meaning anything). The two files together pin both ends:
 * the published value here, and the value actually reaching the DOM there.
 */
import { describe, it, expect } from "vitest";
import {
  PREVIEW_MIN_WIDTH_PX,
  PREVIEW_MIN_WIDTH_PCT,
  PREVIEW_MIN_WIDTH_CSS,
  PREVIEW_STYLE,
} from "../src/preview/previewLayout";

describe("preview split floor (B64)", () => {
  it("combines an absolute and a relative bound, never one alone", () => {
    // Absolute: narrow enough to fit the widest toolbar labels on one line, wide enough
    // that the bar cannot squeeze a CJK label into a vertical glyph stack.
    // Relative: on a phone or a 600px tablet the host is smaller than 320px of its own
    // width, and a hard pixel floor would then push the *editor* off the left wall.
    expect(PREVIEW_MIN_WIDTH_CSS).toBe(`min(${PREVIEW_MIN_WIDTH_PX}px, ${PREVIEW_MIN_WIDTH_PCT}%)`);
    expect(PREVIEW_STYLE).toEqual({ minWidth: PREVIEW_MIN_WIDTH_CSS });
  });

  it("stays inside the band the toolbar and the breakpoints allow", () => {
    // 300px is the shortest measure at which 「居中排版」 + 「复制 HTML」 + the two font
    // steps fit on one row at the default 13px UI font; below it the overflow scrolls.
    expect(PREVIEW_MIN_WIDTH_PX).toBeGreaterThanOrEqual(300);
    // 50% of the split host is the editor's own minimum share (§6.3 splitRatio floor
    // 0.2 => the preview may take at most 0.8, and half the host is the point past which
    // the *text* pane starts losing usable width).
    expect(PREVIEW_MIN_WIDTH_PCT).toBeLessThanOrEqual(50);
    expect(PREVIEW_MIN_WIDTH_PCT).toBeGreaterThan(0);
  });

  it("leaves the editor a usable half at the smallest desktop split width", () => {
    // §5.5: the tablet range starts at 600px and keeps Split side-by-side. There the
    // relative bound is what bites (45% of 600 = 270px, below the absolute one), and the
    // text pane must still have room for real editing after the minimap (90px + 1px
    // border) and the 6px divider take their share.
    const host = 600;
    const floor = Math.min(PREVIEW_MIN_WIDTH_PX, (host * PREVIEW_MIN_WIDTH_PCT) / 100);
    const editor = host - floor - 90 - 1 - 6;
    expect(floor).toBeLessThan(PREVIEW_MIN_WIDTH_PX);
    expect(editor).toBeGreaterThanOrEqual(200);
  });
});
