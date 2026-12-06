/**
 * M9 slice 1 contract — the autosave design section and the code must not drift.
 *
 * Same discipline as every other `*-contract` suite: read the design doc as raw
 * text (Vite `?raw`), assert that the numbers and names the doc promises are the
 * ones the implementation actually has. A doc that quotes a stale test count is
 * the failure mode this catches, because the count is derived here from the
 * sibling suite's source, not hard-coded twice.
 */
import { describe, expect, it } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import modelSrc from "../src/fs/autosaveModel.ts?raw";
import adapterSrc from "../src/fs/autoSave.ts?raw";
import panelSrc from "../src/panels/settings.tsx?raw";
import appSrc from "../src/App.tsx?raw";
import suiteSrc from "./m9-autosave.test.ts?raw";
import appSuiteSrc from "./m9-autosave-app.test.ts?raw";

/** count `it(`/`test(` declarations in a suite source */
function countTests(src: string): number {
  return (src.match(/^\s*(?:it|test)\(/gm) ?? []).length;
}

describe("M9 slice 1 contract: design doc §7.4.8 vs code", () => {
  it("the doc has moved past v1.0.20 and carries the new section", () => {
    // pinned as a *floor*, not an equality: every later slice bumps the header,
    // and a slice that renames §7.4.8 would still have to change this test
    const header = doc.split(/\r?\n/).find((l) => l.startsWith("| 文档版本 |"));
    expect(header, "the doc header must still be on the v1.0.x line").toMatch(/v1\.0\.(\d+)（/);
    const minor = Number(/v1\.0\.(\d+)（/.exec(header!)![1]);
    expect(minor, "the doc must be at least v1.0.20").toBeGreaterThanOrEqual(20);
    expect(doc).toContain("#### 7.4.8 自动保存触发与拒绝表（FR-set-02，v1.0.20，M9）");
  });

  it("the doc's quoted test counts match the suites", () => {
    const model = countTests(suiteSrc);
    const adapter = countTests(appSuiteSrc);
    expect(doc, `doc must quote the model count ${model}`).toContain(`\`tests/m9-autosave.test.ts\` ${model}`);
    expect(doc, `doc must quote the adapter count ${adapter}`).toContain(`\`tests/m9-autosave-app.test.ts\` ${adapter}`);
  });

  it("every skip reason the doc enumerates exists in the model", () => {
    // the doc spells them as skip:"<name>"; item 5 of the section repeats
    // `in-flight` when describing the re-entrancy gate, so compare the *set*
    const docReasons = [...new Set([...doc.matchAll(/`skip:"([a-z-]+)"`/g)].map((m) => m[1]))];
    expect(docReasons.sort()).toEqual(["clean", "conflict", "disabled", "in-flight", "no-session", "untitled"]);
    for (const r of docReasons) {
      expect(modelSrc, `model must define skip reason ${r}`).toContain(`"${r}"`);
    }
  });

  it("the interval the doc quotes is the constant the code exports", () => {
    expect(modelSrc).toContain("export const AUTOSAVE_INTERVAL_MS = 5_000");
    expect(doc).toContain("AUTOSAVE_INTERVAL_MS = 5 000");
  });

  it("the doc's 'only saveTab writes' rule is true of the adapter", () => {
    // the adapter must import saveTab and must not reach for the bridge directly
    expect(adapterSrc).toContain('from "./docs.js"');
    expect(adapterSrc).toMatch(/saveTab\(/);
    expect(adapterSrc, "autosave must not grow a second writer").not.toContain("bridge()");
    expect(adapterSrc).not.toContain("writeFile");
  });

  it("the panel exposes autoSave as a live enum with the doc's three modes", () => {
    expect(panelSrc).toMatch(/kind:\s*"enum",\s*\n\s*key:\s*"autoSave"/);
    expect(panelSrc).toContain('{ value: "off"');
    expect(panelSrc).toContain('{ value: "5s"');
    expect(panelSrc).toContain('{ value: "focusout"');
    // and the future-work row is gone
    expect(panelSrc).not.toMatch(/kind:\s*"later",\s*\n\s*key:\s*"autoSave"/);
  });

  it("the app installs the autosave effect", () => {
    expect(appSrc).toContain('from "./fs/autoSave"');
    expect(appSrc).toContain("useEffect(() => installAutoSave(), [])");
  });

  it("the doc's claim that focusout owns no timer is true", () => {
    expect(modelSrc).toContain("export function autosavePeriodMs");
    expect(modelSrc).toContain('mode === "5s" ? AUTOSAVE_INTERVAL_MS : null');
  });
});
