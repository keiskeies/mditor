/**
 * M9 slice 2 contract — the design doc is the source of truth (ruling 19).
 *
 * §7.4.9's eight rules are prose the code must actually satisfy; the counts it
 * quotes must be the counts the sibling suites really contain, counted from
 * source so the doc cannot quietly overstate the coverage.
 */
import { describe, expect, it } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import modelSrc from "../src/editor/imagePasteModel.ts?raw";
import adapterSrc from "../src/editor/imagePaste.ts?raw";
import sessionsSrc from "../src/editor/sessions.ts?raw";
import settingsSrc from "../src/panels/settings.tsx?raw";
import tauriSrc from "../src/bridge/tauri.ts?raw";
import rustFsSrc from "../src-tauri/src/commands/fs.rs?raw";
import rustLibSrc from "../src-tauri/src/lib.rs?raw";
import modelSuite from "./m9-imagepaste.test.ts?raw";
import appSuite from "./m9-imagepaste-app.test.ts?raw";
import selfSrc from "./m9-imagepaste-contract.test.ts?raw";

const lines = (s: string): string[] => s.split(/\r?\n/);
const caseCount = (src: string): number => (src.match(/^\s*(?:it|test)\(/gm) ?? []).length;

const modelCases = caseCount(modelSuite);
const appCases = caseCount(appSuite);

describe("M9 slice 2 contract: §7.4.9 image paste ↔ implementation", () => {
  it("the doc has moved past v1.0.21 and §11 keeps exactly one row for it", () => {
    const header = lines(doc).find((l) => l.startsWith("| 文档版本 |"));
    // a floor, not an equality: later slices bump the header, and only a slice
    // that *rewrites* this section should have to touch this test
    expect(header, "header must stay on the v1.0.x line").toMatch(/v1\.0\.(\d+)（/);
    expect(Number(/v1\.0\.(\d+)（/.exec(header!)![1])).toBeGreaterThanOrEqual(21);
    const rows = lines(doc).filter((l) => /^\| 2026-10-26 \| v1\.0\.21 \|/.test(l));
    expect(rows.length, "exactly one v1.0.21 changelog row").toBe(1);
    expect(rows[0]).toContain("（M9 切片 2）");
    expect(rows[0]).toContain("§7.4.9");
    // history must survive: a patch that rewrites §11 is indistinguishable from
    // one that never happened
    for (const v of ["v1.0.19", "v1.0.20"]) {
      expect(lines(doc).filter((l) => l.includes(`| ${v} |`)).length, `${v} row intact`).toBe(1);
    }
  });

  it("FR-ed-10 is closed as implemented and names the real seams", () => {
    const row = lines(doc).find((l) => l.startsWith("| FR-ed-10 |"));
    if (!row) throw new Error("FR-ed-10 row vanished");
    expect(row, "FR-ed-10 must no longer be a bare promise").toContain("**已实装（v1.0.21，M9 切片 2）**");
    for (const needle of [
      "clipboardInputFilter",
      "editor/imagePasteModel.ts",
      "write_binary",
      "§7.4.9",
      "text/html",
    ]) {
      expect(row, `the row must name ${needle}`).toContain(needle);
    }
    // the priority column is frozen — a slice may fill 验收 but may not downgrade
    expect(row).toContain("| P1 |");
  });

  it("§7.4.9 exists, is named after FR-ed-10, and carries its eight rules", () => {
    const heading = lines(doc).find((l) => l.startsWith("#### 7.4.9 "));
    if (!heading) throw new Error("§7.4.9 missing");
    expect(heading).toContain("FR-ed-10");
    expect(heading).toContain("v1.0.21");
    const all = lines(doc);
    const at = all.indexOf(heading);
    // bound by the next heading, not a fixed window: later slices append their
    // own sections and a fixed slice would start counting their rules
    const nextHeading = all.findIndex((l, i) => i > at && /^#{3,4} /.test(l));
    const body = all.slice(at + 1, nextHeading > at ? nextHeading : at + 60);
    const numbered = body.filter((l) => /^\d+\. \*\*/.test(l));
    expect(numbered.length, "eight numbered rules, none silently merged").toBe(8);
    const prose = numbered.join("\n");
    // the facts that cost the most debugging time must be in prose, not memory
    expect(prose).toContain("clipboardInputFilter");
    expect(prose).toContain("write_binary");
    expect(prose).toContain("text/html");
    expect(prose).toContain("images/");
  });

  it("the kernel really uses a capture-phase paste listener, not the text filter", () => {
    // the seam the doc names must be the seam the code has
    expect(adapterSrc).toContain('dom.addEventListener("paste", onPaste, true)');
    expect(adapterSrc).toContain("e.preventDefault()");
    expect(adapterSrc).toContain("e.stopPropagation()");
    // and the text filter must NOT be asked to handle images: it takes a string
    expect(modelSrc).toContain("IMAGE_MIME_EXT");
  });

  it("the adapter is installed and disposed with the view, never leaked", () => {
    expect(sessionsSrc).toContain("installImagePaste(view, id)");
    expect(sessionsSrc).toContain("pasteDisposer");
    // detach must call the disposer, or every tab switch stacks another listener
    const detach = sessionsSrc.slice(sessionsSrc.indexOf("detach(id: string)"));
    expect(detach.slice(0, 400)).toContain("s.pasteDisposer?.()");
  });

  it("binary writes have their own Rust command and never reuse the text path", () => {
    // a PNG through write_file would have its newlines rewritten and a BOM
    // possibly prepended — both are corruption, so the command must be separate
    expect(rustFsSrc).toContain("pub fn write_binary");
    expect(rustFsSrc).toContain("pub(crate) fn write_bytes_impl");
    expect(rustLibSrc).toContain("commands::write_binary");
    // and the page must reach it through the bridge
    expect(tauriSrc).toContain('"write_binary"');
    expect(tauriSrc).toContain("writeBinary");
  });

  it("the Rust writer keeps the atomic tmp→rename discipline", () => {
    const body = rustFsSrc.slice(rustFsSrc.indexOf("pub(crate) fn write_bytes_impl"));
    expect(body.slice(0, 1200)).toContain(".mditor.tmp");
    expect(body.slice(0, 1200)).toContain("fs::rename");
    expect(body.slice(0, 1200)).toContain("sync_all");
  });

  it("the setting is a live control now, and its fallback is not a font sentinel", () => {
    // the row must be a text control in the files group, not a "coming soon" row
    const row = settingsSrc.slice(settingsSrc.indexOf('key: "imagePasteDir"') - 260, settingsSrc.indexOf('key: "imagePasteDir"') + 400);
    expect(row).toContain('kind: "text"');
    expect(row).toContain('group: "files"');
    expect(row).toContain('fallback: "images"');
    expect(row).not.toContain('kind: "later"');
    // the hard-coded "auto" fallback was the bug this slice had to fix: it is the
    // font-family sentinel and must never be written into a directory setting
    expect(settingsSrc).not.toContain('|| "auto"');
  });

  it("the doc's quoted case counts are the counts the suites really contain", () => {
    // counted from source, not trusted from the prose
    expect(modelCases).toBeGreaterThanOrEqual(15);
    expect(appCases).toBeGreaterThanOrEqual(12);
    const row = lines(doc).find((l) => l.startsWith("| 2026-10-26 | v1.0.21 |"));
    expect(row, "v1.0.21 row must quote the measured counts").toContain(`\`tests/m9-imagepaste.test.ts\` ${modelCases}`);
    expect(row).toContain(`\`tests/m9-imagepaste-app.test.ts\` ${appCases}`);
    // and the Rust count is quoted too
    expect(row).toContain("38 → **43**");
  });

  it("the rules the doc states are the rules the model enforces", () => {
    // rule 4: local timestamp + bounded dedupe
    expect(modelSrc).toContain("timestampStem");
    expect(modelSrc).toContain("getFullYear");
    expect(modelSrc).toContain("i <= 99");
    // rule 5: the link is relative to the document
    expect(modelSrc).toContain("linkPath");
    expect(modelSrc).toContain("relDir");
    // rule 6: text wins when the clipboard carries text too — the check lives in
    // the adapter because only the event knows
    expect(adapterSrc).toContain('x === "text/plain"');
    expect(adapterSrc).toContain('x === "text/html"');
    // rule 7: untitled is refused, not invented
    expect(modelSrc).toContain('reason: "untitled"');
    // rule 8: a failed write must not produce a link
    expect(adapterSrc).toContain("if (!r.ok)");
  });

  it("the contract suite's own cases are counted like the others", () => {
    // self-verification: this file's tests are part of the quoted discipline
    expect(caseCount(selfSrc)).toBeGreaterThanOrEqual(10);
  });
});
