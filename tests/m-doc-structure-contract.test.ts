/**
 * Doc-structure contract — the blind spot B67 walked into.
 *
 * The other doc tests (m7-minimap-contract, m1-tabcap, m7-palette, keymap) parse
 * numbers *inside* table rows. None of them asserts that a section heading still
 * exists, and during this round a changelog edit replaced the "## 附录 A" heading
 * outright, then a repair attempt merged two changelog rows, then a PowerShell
 * `Split("`r`n")` (char-array overload) double-spaced the whole file. Every one of
 * those survived a green test run. So the invariants that would have caught them
 * are pinned here, in the one language whose encoding we control.
 */
import { describe, expect, it } from "vitest";
import designRaw from "../docs/design/00-设计需求文档.md?raw";
import reportRaw from "../docs/test-reports/FUNCTIONAL.md?raw";

const doc = designRaw as string;
const report = reportRaw as string;

/** CRLF-only, no BOM, no trailing-LF oddity: returns the lines the file claims to have. */
function assertCrlfOnly(text: string, label: string) {
  expect(text.charCodeAt(0), `${label}: must not start with a BOM`).not.toBe(0xfeff);
  const cr = (text.match(/\r/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length;
  // the double-spacing bug turned one CRLF into CR LF pairs everywhere; an unequal
  // count is also what a mixed-ending file looks like
  expect(cr, `${label}: CR count must equal LF count (no lone CR / lone LF)`).toBe(lf);
  expect(/\r\n/.test(text), `${label}: expected CRLF line endings`).toBe(true);
}

function maxBlankRun(lines: string[]): number {
  let best = 0;
  let run = 0;
  for (const l of lines) {
    if (l === "") {
      run += 1;
      if (run > best) best = run;
    } else run = 0;
  }
  return best;
}

describe("design doc structure (what the numeric doc-contract tests do not cover)", () => {
  const lines = doc.split("\r\n");

  it("keeps the file CRLF-only and free of a BOM", () => {
    assertCrlfOnly(doc, "design doc");
  });

  it("has no double-spaced stretch (the char-array Split accident shape)", () => {
    // markdown never needs more than one blank line between blocks, and the file's
    // own style uses at most one; the damage produced runs of 2 for *every* blank
    expect(maxBlankRun(lines)).toBeLessThanOrEqual(2);
  });

  it("still has exactly one copy of each appendix heading", () => {
    const heads = lines.filter((l) => l.startsWith("## 附录"));
    expect(heads.length, `appendix headings: ${JSON.stringify(heads)}`).toBe(3);
    for (const letter of ["A", "B", "C"]) {
      const hits = lines.filter((l) => /^## 附录 [A-Z]/.test(l) && l.includes(`${letter}.`));
      expect(hits.length, `appendix ${letter} appears once`).toBe(1);
    }
  });

  it("keeps every '## ' heading unique, and puts the appendices after the ledger", () => {
    const heads = lines.filter((l) => l.startsWith("## "));
    expect(new Set(heads).size, "no duplicated '## ' heading").toBe(heads.length);
    const lastRow = lines.reduce((acc, l, i) => (/^\| 2026-\d\d-\d\d \| v1\.0\.\d+ \|/.test(l) ? i : acc), -1);
    expect(lastRow, "changelog rows exist").toBeGreaterThan(0);
    const firstAppendix = lines.findIndex((l) => l.startsWith("## 附录"));
    expect(firstAppendix, "appendices come after the changelog table").toBeGreaterThan(lastRow);
  });

  it("keeps the changelog table one row per version, in date order", () => {
    const rows = lines.filter((l) => /^\| 2026-\d\d-\d\d \| v1\.0\.\d+ \|/.test(l));
    const pairs = rows
      .map((l) => /^\| (\d{4}-\d\d-\d\d) \| (v1\.0\.\d+) \|/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ date: m[1] as string, version: m[2] as string }));
    expect(pairs.length, "every changelog row matches the shape").toBe(rows.length);
    expect(new Set(pairs.map((p) => p.version)).size, "one row per version").toBe(pairs.length);
    // dates must not go backwards down the file; a merged / torn row breaks the shape
    pairs.forEach((p, i) => {
      const prev = pairs[i - 1];
      if (prev) expect(p.date.localeCompare(prev.date), `row ${i} date order`).toBeGreaterThanOrEqual(0);
    });
    // a heading swallowed into a row is exactly the damage from this round
    rows.forEach((r, i) => expect(r.includes("## "), `row ${i} swallowed a heading`).toBe(false));
  });

  it("declares a version that matches the last ledger row", () => {
    // the header is what a reader trusts; the ledger is what actually happened. Tearing
    // or merging a row leaves the header promising a version the table no longer has —
    // which is how the "merged two changelog rows" repair damage stayed invisible.
    const header = lines.filter((l) => /^\| 文档版本 \| v\d+\.\d+\.\d+（\d{4}-\d\d-\d\d） \|$/.test(l.trim()));
    expect(header.length, "exactly one 文档版本 row").toBe(1);
    const m = /^\| 文档版本 \| (v\d+\.\d+\.\d+)（(\d{4}-\d\d-\d\d)） \|$/.exec(header[0]!.trim());
    expect(m, "文档版本 row shape").not.toBeNull();
    const ledger = lines
      .filter((l) => /^\| 2026-\d\d-\d\d \| v1\.0\.\d+ \|/.test(l))
      .map((l) => /^\| (\d{4}-\d\d-\d\d) \| (v1\.0\.\d+) \|/.exec(l))
      .filter((x): x is RegExpExecArray => x !== null);
    const last = ledger[ledger.length - 1]!;
    expect(m![1], "header version == last ledger version").toBe(last[2]);
    expect(m![2], "header date == last ledger date").toBe(last[1]);
  });

  it("ends the document the way it always has", () => {
    // the sentinel is the last line and the file has no trailing newline (a repair
    // script that appends one must not also drop the sentinel)
    expect(lines[lines.length - 1]).toBe("—— 文档完 ——");
    expect(doc.endsWith("\n"), "no trailing newline after the sentinel").toBe(false);
  });
});

describe("test report structure", () => {
  const lines = report.split("\r\n");

  it("keeps the report CRLF-only and not double-spaced", () => {
    assertCrlfOnly(report, "FUNCTIONAL.md");
    expect(maxBlankRun(lines)).toBeLessThanOrEqual(2);
  });

  it("numbers the report's own sections without gaps", () => {
    const sections = lines
      .filter((l) => l.startsWith("### "))
      .map((l) => /^### (\d+(?:\.\d+)?)/.exec(l)?.[1])
      .filter((s): s is string => Boolean(s));
    expect(sections.length).toBeGreaterThan(0);
    // 10.x subsections must be sequential: a torn edit drops or duplicates one
    const tens = sections.filter((s) => s.startsWith("10."));
    expect(tens).toEqual(tens.map((_, i) => `10.${i + 1}`));
  });

  it("states one current suite count, in both documents", () => {
    // the design ledger and the test report both quote the suite size, and in the round
    // that added this test they drifted (1,501 in one place, 1,510 in the other) because
    // only one copy got updated. Historical counts for *earlier* rounds are legitimate,
    // so the comparison must cover this round's copies only — and "this round" is read
    // from the files (last ledger row, last 门禁 subsection) rather than hardcoded to a
    // version, or the guard silently keeps certifying an old pair and goes blind on the
    // very edit it exists to police.
    const claim = /\*\*(\d+) files \/ ([\d,]+) tests\*\*/g;
    const row = [...doc.split("\r\n")].reverse().find((l) => /^\| 2026-\d\d-\d\d \| v1\.0\.\d+ \|/.test(l)) ?? "";
    expect(row, "the changelog has a row").not.toBe("");
    const designClaims = Array.from(row.matchAll(claim), (m) => `${m[1]}/${m[2]}`);
    expect(designClaims.length, "the newest ledger row states exactly one suite count").toBe(1);

    // only the newest gate subsection: earlier rounds legitimately quote their own counts
    const rl = report.split("\r\n");
    const gates = rl
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => /^### \d+\.\d+.*门禁/.test(l));
    expect(gates.length, "the report has a 门禁 subsection").toBeGreaterThan(0);
    const from = gates[gates.length - 1]!.i;
    const to = rl.findIndex((l, i) => i > from && /^#{2,3} /.test(l));
    const end = to === -1 ? rl.length : to;
    const section = rl.slice(from, end).join("\r\n");
    const reportClaims = Array.from(section.matchAll(claim), (m) => `${m[1]}/${m[2]}`);
    expect(reportClaims.length, "the newest 门禁 subsection states exactly one suite count").toBe(1);
    expect(reportClaims[0], "the report agrees with the newest ledger row").toBe(designClaims[0]!);
  });

  it("has no dangling cross-reference into the numbered self-report list", () => {
    // this round the report cited "§10.7 item 6" while describing what item 7 records;
    // a reader following such a pointer lands on a different confession, which makes
    // the honest-registration section untrustworthy even though every item is real.
    const sec = report.split("\r\n");
    // collect only the numbered list inside the 10.7 (诚实登记) subsection
    let inHonest = false;
    const listItems: string[] = [];
    for (const l of sec) {
      if (l.startsWith("### ")) {
        inHonest = /^### 10\.\d.*诚实/.test(l);
        continue;
      }
      if (!inHonest) continue;
      const m = /^(\d+)\. /.exec(l);
      if (m) listItems.push(m[1] as string);
    }
    expect(listItems.length, "the honest self-report section has a numbered list").toBeGreaterThan(0);
    expect(listItems).toEqual(listItems.map((_, i) => `${i + 1}`));
    const refs = sec.flatMap((l) =>
      Array.from(l.matchAll(/§10\.7 第 (\d+) 条/g), (m) => m[1] as string),
    );
    expect(refs.length, "the report cross-references its own list at all").toBeGreaterThan(0);
    refs.forEach((r) => expect(listItems, `§10.7 item ${r} exists`).toContain(r));
  });
});
