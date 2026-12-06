/**
 * M9 slice 4 — FR-file-09 compare: the conflict-bar "对比" button now opens a real
 * side-by-side diff instead of a "coming soon" toast. The design doc records this
 * under §7.4.11 (v1.0.23). This contract test pins down that the doc really
 * describes the implementation and that the implementation really exists:
 *
 *   - the doc has a §7.4.11 section with the frozen rules
 *   - the `diffLines` model exports the exact row shape the doc claims
 *   - i18n compare keys exist in both locales
 *   - the doc's version floor covers v1.0.23
 *   - §7.4.10 export rules are still intact (slice 3 regression guard)
 */
import { describe, expect, it } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";

const modelSrc = await import("../src/fs/diffLines.js");
const i18n = await import("../src/i18n/index.js");

/** the §N section, if present */
function section(num: string): string {
  const start = doc.indexOf(`§${num}`);
  if (start < 0) return "";
  return doc.slice(start, start + 4000);
}

describe("M9 slice 4 contract: FR-file-09 compare is really implemented", () => {
  it("the doc has a §7.4.11 with the compare rules", () => {
    const sec = section("7.4.11");
    expect(sec.length).toBeGreaterThan(0);
    expect(sec).toMatch(/diffLines|对比|compare/i);
  });

  it("the diffLines model exports the row shape the doc claims", () => {
    expect(typeof modelSrc.diffLines).toBe("function");
    expect(typeof modelSrc.diffChangeCount).toBe("function");
    const rows = modelSrc.diffLines("a\nb\n", "a\nc\n");
    expect(rows.every((r: { type: string }) => ["same", "add", "del"].includes(r.type))).toBe(true);
  });

  it("the i18n compare keys exist in both locales", () => {
    const keys = [
      "conflict.compareTitle",
      "conflict.compareLocal",
      "conflict.compareDisk",
      "conflict.compareEmpty",
      "conflict.compareChanges",
      "conflict.compareReadFailed",
      "conflict.compareUntitled",
    ];
    const { zh, en } = i18n.dictKeys();
    for (const k of keys) {
      expect(zh).toContain(k);
      expect(en).toContain(k);
    }
  });

  it("the doc's version floor covers v1.0.23 (this slice's marker)", () => {
    const header = doc.match(/v1\.0\.(\d+)（/);
    expect(header).not.toBeNull();
    const minor = Number(header![1]);
    expect(minor).toBeGreaterThanOrEqual(23);
  });

  it("the §7.4.10 export rules are still intact (slice 3 regression guard)", () => {
    // The §7.4.10 header must still be present; the §7.4.11 insert must not have
    // swallowed or clobbered it.
    expect(doc.includes("#### 7.4.10 导出 HTML 规则")).toBe(true);
    expect(doc.includes("#### 7.4.11 冲突对比视图规则")).toBe(true);
    // §7.4.10 should appear BEFORE §7.4.11
    const i10 = doc.indexOf("#### 7.4.10");
    const i11 = doc.indexOf("#### 7.4.11");
    expect(i10).toBeGreaterThan(-1);
    expect(i11).toBeGreaterThan(i10);
  });
});
