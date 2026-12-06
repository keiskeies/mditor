/**
 * FR-ed-11 + FR-file-13 + FR-tab-01 拖拽换序 (B63) — the design doc is the source
 * of truth (ruling 19, applied to every M7 slice since B58).
 *
 * This slice is different from the previous ones in one way that the contract has
 * to carry: three FR rows were open not because UI was missing but because **the
 * drag events never reached the page**. Tauri's default `dragDropEnabled: true`
 * makes wry own the window's OLE `IDropTarget`, so every HTML5 drag feature in the
 * app — CodeMirror's selection drag, the drop caret, tab reorder, drop-to-insert-a-
 * link — was silently dead. A contract that only greps source files would have
 * passed while all of it was broken. So the config value itself is checked by
 * parsing it, and §7.4.7's eight numbered rules are checked as *counted* prose.
 *
 * What this suite pins:
 *   - §4.4's FR-ed-11 row (whose 验收 column used to be a bare "—") names the real
 *     seam (`EditorView.clipboardInputFilter`), the real caret (`dropCursor`), the
 *     real config flip and the real command id;
 *   - §4.1's FR-file-13 row names the capture-phase window handler and the
 *     `preventDefault` requirement that keeps a drop from navigating the window;
 *   - §4.2's FR-tab-01 row keeps the priority column untouched and points at the
 *     already-tested `reorder` reducer rather than at a new one;
 *   - `src-tauri/tauri.conf.json` really says `false` (JSON-parsed, not grepped);
 *   - `kernel.ts` really wires the three facets, and `tabs.tsx` really refuses to
 *     put `text/plain` on a tab drag;
 *   - the trim command stays **accel-less** because 附录 A freezes the chord table
 *     (ruling 41), and it therefore must not appear in 附录 A either;
 *   - the doc's §11 row quotes the *measured* case counts of the three suites,
 *     each counted from the suite sources rather than restated from memory.
 *
 * Same convention as every other `*-contract` suite: everything is read with
 * `?raw`, so a contract failure is a documentation failure and no DOM/App mount is
 * involved. `css:false` means a `.css?raw` import resolves to "" — the TabItem
 * state list is therefore asserted against the class name the *component* writes.
 */
import { describe, it, expect } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import confSrc from "../src-tauri/tauri.conf.json?raw";
import kernelSrc from "../src/editor/kernel.ts?raw";
import dropLinksSrc from "../src/editor/dropLinks.ts?raw";
import modelSrc from "../src/editor/frEd11Model.ts?raw";
import mdFormatSrc from "../src/editor/mdFormat.ts?raw";
import editCmdSrc from "../src/editor/editCommands.ts?raw";
import tabsSrc from "../src/panels/tabs.tsx?raw";
import menuSrc from "../src/panels/menuBar.tsx?raw";
import appSrc from "../src/App.tsx?raw";
import i18nSrc from "../src/i18n/index.ts?raw";
// the three suites are read as text so the doc's case counts can be checked against
// the sources rather than restated from memory (`?raw` never evaluates them)
import modelSuiteSrc from "./m7-ed11.test.ts?raw";
import domSuiteSrc from "./m7-ed11-dom.test.tsx?raw";
import selfSrc from "./m7-ed11-contract.test.ts?raw";

const lines = (s: string): string[] => s.split(/\r\n|\n/);

const row = (id: string): string => {
  const r = lines(doc).find((l) => l.startsWith(`| ${id} |`));
  if (!r) throw new Error(`design doc has no ${id} row`);
  return r;
};

/** a table cell, with the undefined case made explicit (strict mode has no index sugar) */
const cell = (rowText: string, idx: number): string => {
  const c = rowText.split("|")[idx];
  if (c === undefined) throw new Error(`row has no cell ${idx}: ${rowText.slice(0, 40)}`);
  return c.trim();
};

const frEd11 = row("FR-ed-11");
const frFile13 = row("FR-file-13");
const frTab01 = row("FR-tab-01");
const m7Row = row("M7");

/** count the cases vitest would actually run in a suite source */
const caseCount = (src: string): number => (src.match(/^\s*(?:it|test)\(/gm) || []).length;

const modelCases = caseCount(modelSuiteSrc);
const domCases = caseCount(domSuiteSrc);
const selfCases = caseCount(selfSrc);

describe("B63 contract: design doc ↔ drag-and-drop / paste / trim implementation", () => {
  it("the doc header has moved to at least v1.0.19 and §11 keeps exactly one v1.0.19 row", () => {
    const header = lines(doc).find((l) => l.startsWith("| 文档版本 |"));
    // The header advances with every slice, so it may not be pinned to one
    // version: what this suite owns is that v1.0.19 (B63) happened and that its
    // §11 row survives. A later slice moving the header forward is expected.
    const m = /v1\.0\.(\d+)（/.exec(header ?? "");
    expect(m, `header must carry a version, got: ${header}`).toBeTruthy();
    expect(Number(m![1]), `header must not go backwards from v1.0.19, got: ${header}`).toBeGreaterThanOrEqual(19);
    const rows = lines(doc).filter((l) => /^\| 2026-10-26 \| v1\.0\.19 \|/.test(l));
    expect(rows.length, "exactly one v1.0.19 changelog row").toBe(1);
    // the previous slice's row must survive untouched — a patch that rewrites
    // history in §11 is indistinguishable from one that never happened
    expect(lines(doc).filter((l) => /^\| 2026-10-26 \| v1\.0\.18 \|/.test(l)).length, "v1.0.18 row intact").toBe(1);
    expect(rows[0]).toContain("（B63）");
    expect(rows[0]).toContain("§7.4.7");
  });

  it("FR-ed-11 is closed as implemented and names the actual kernel seams", () => {
    expect(frEd11, "FR-ed-11 must no longer be a bare promise").toContain("**已实装（v1.0.19，B63）**");
    for (const needle of [
      "dragDropEnabled",
      "dropCursor",
      "EditorView.clipboardInputFilter",
      "edit.trimTrailingWhitespace",
      "§7.4.7",
    ]) {
      expect(frEd11, `the doc must name ${needle}`).toContain(needle);
    }
    // the priority column is frozen — a slice may fill 验收 but may not downgrade itself
    expect(cell(frEd11, 3), "priority column must stay P2/P0(粘贴)/P2").toBe("P2/P0(粘贴)/P2");
    // the paste seam is a *documented* one-seam-for-two-entries fact
    expect(frEd11).toContain("文本拖放");
    // and the honest reason the row was empty for so long
    expect(frEd11).toContain("从未收到过");
  });

  it("the kernel really wires dropCursor, the clipboard filter and the tab width", () => {
    for (const needle of ["dropCursor()", "EditorView.clipboardInputFilter.of", "transformPastedText"]) {
      expect(kernelSrc, `kernel must contain ${needle}`).toContain(needle);
    }
    // rule 5 / ruling 40: 4 columns, and it must be the *facet*, not a comment
    expect(kernelSrc, "tab width must be pinned through the facet").toContain("EditorState.tabSize.of(TAB_COLUMNS)");
    expect(modelSrc).toContain("export const TAB_COLUMNS = 4");
    // the facet is the only seam: nothing in the kernel may register its own paste handler
    expect(kernelSrc, "no second paste entry point").not.toContain("addEventListener(\"paste");
  });

  it("tauri.conf.json really disables the native drag-drop interception (parsed, not grepped)", () => {
    const conf = JSON.parse(confSrc) as { app: { windows: Array<Record<string, unknown> | undefined> } };
    const main = conf.app.windows[0];
    if (!main) throw new Error("the contract needs the main window object");
    expect(main.dragDropEnabled, "main window must set dragDropEnabled:false").toBe(false);
    // the config comment in the doc is quoted from tauri-utils; the value must match it
    expect(confSrc).toContain('"dragDropEnabled": false');
  });

  it("FR-file-13 names the capture-phase handler and the preventDefault that saves the session", () => {
    expect(frFile13).toContain("**已实装（v1.0.19，B63）**");
    expect(cell(frFile13, 3), "priority column must stay P2").toBe("P2");
    for (const needle of ["capture", "isExternalFileDrop", "preventDefault", "bridge().exists", "报告而不是猜"]) {
      expect(frFile13, `the doc must state ${needle}`).toContain(needle);
    }
    // the code must actually do what the row says
    expect(dropLinksSrc).toContain('window.addEventListener("dragover", onDragOver, true)');
    expect(dropLinksSrc).toContain('window.addEventListener("drop", onDrop, true)');
    expect(dropLinksSrc).toContain("isInternalTextDrag");
    expect(dropLinksSrc).toContain("isTabDrag");
    expect(appSrc, "the effect must be installed by App, not by a test helper").toContain("installWindowDropHandling()");
  });

  it("the three drag owners are mutually exclusive in the model and in the handler order", () => {
    for (const needle of ["export function isExternalFileDrop", "export function isInternalTextDrag", "export const TAB_DRAG_TYPE", "export function isTabDrag"]) {
      expect(modelSrc, `model must export ${needle}`).toContain(needle);
    }
    // §7.4.7 rule 2: the window handler yields to both other owners before claiming
    const order = [
      dropLinksSrc.indexOf("isTabDrag(p.types)"),
      dropLinksSrc.indexOf("isInternalTextDrag(p.types)"),
      dropLinksSrc.indexOf("isExternalFileDrop(p.types)"),
    ];
    expect(order.every((i) => i >= 0), "all three checks present in onDrop").toBe(true);
    expect(order, "tab / editor / external file, in that order").toEqual([...order].sort((a, b) => a - b));
  });

  it("FR-tab-01 keeps its priority column and points at the existing reorder reducer", () => {
    expect(frTab01).toContain("**已实装（v1.0.19，B63）**");
    expect(cell(frTab01, 3), "priority column must stay P0/P1(拖拽)").toBe("P0/P1(拖拽)");
    expect(frTab01).toContain("application/x-mditor-tab");
    expect(frTab01).toContain("tab--droptarget");
    expect(frTab01).toContain("useTabs.reorder");
    // the strip must never put text/plain on the transfer (it would reach the document)
    expect(tabsSrc).toContain("TAB_DRAG_TYPE");
    expect(tabsSrc).toContain('e.dataTransfer.setData(TAB_DRAG_TYPE, tab.id)');
    expect(tabsSrc, "a tab drag must not carry text/plain").not.toContain('"text/plain"');
    expect(tabsSrc).toContain("reorder(from, idx)");
    expect(tabsSrc).toContain("tab--droptarget");
    expect(tabsSrc).toContain("onDragEnd");
  });

  it("§5.3 no longer promises a drag ghost and states what was built instead", () => {
    const bullet = lines(doc).find((l) => l.startsWith("- **TabItem**"));
    if (!bullet) throw new Error("§5.3 TabItem bullet vanished");
    expect(bullet, "the ghost was ruled out (ruling 42): the strip renders an edge marker").toContain("不做拖拽幽灵");
    expect(bullet).toContain("tab--droptarget");
    // the classes the component writes are still the contract (css:false ⇒ ?raw of a
    // stylesheet is "" and can never be asserted)
    expect(tabsSrc).toContain(" tab--droptarget");
  });

  it("§7.4.7 exists, is named after the three rows it settles, and carries its eight rules", () => {
    const heading = lines(doc).find((l) => l.startsWith("#### 7.4.7 "));
    if (!heading) throw new Error("§7.4.7 missing");
    expect(heading).toContain("FR-ed-11");
    expect(heading).toContain("FR-file-13");
    expect(heading).toContain("FR-tab-01");
    const at = lines(doc).indexOf(heading);
    // Bound the body by the *next heading*, not a fixed window: later slices append
    // their own sections (§7.4.8 landed in M9) and a 20-line slice would silently
    // start counting the next section's numbered rules as this one's.
    const nextHeading = lines(doc).findIndex((l, i) => i > at && /^#{3,4} /.test(l));
    const body = lines(doc).slice(at + 1, nextHeading > at ? nextHeading : at + 21);
    const numbered = body.filter((l) => /^\d+\. \*\*/.test(l));
    expect(numbered.length, "eight numbered rules, none silently merged").toBe(8);
    // the two facts that cost the most debugging time must be in prose, not memory
    expect(numbered.join("\n")).toContain("RegisterDragDrop");
    expect(numbered.join("\n")).toContain("SetAllowExternalDrop");
    expect(numbered.join("\n")).toContain("clipboardInputFilter");
    expect(numbered.join("\n")).toContain("4 000 000");
  });

  it("the trim command reached the menu, the bus and i18n — without inventing a chord", () => {
    expect(editCmdSrc).toContain('"edit.trimTrailingWhitespace"');
    expect(mdFormatSrc).toContain("export function trimTrailingWhitespace");
    expect(menuSrc).toContain('command: "edit.trimTrailingWhitespace"');
    // ruling 41: 附录 A freezes the chord table ⇒ this item is deliberately accel-less
    const item = menuSrc.slice(menuSrc.indexOf('command: "edit.trimTrailingWhitespace"'));
    expect(item.slice(0, 80), "no accel on the trim item").not.toContain("accel");
    expect(i18nSrc).toContain('"cmd.trimTrailing"');
    // and it must not have leaked into the frozen chord table
    const appendix = lines(doc).slice(lines(doc).findIndex((l) => l.startsWith("## 附录 A")));
    expect(appendix.join("\n"), "附录 A gained no row for trim").not.toContain("trimTrailing");
  });

  it("the trim UI reports what it protected instead of calling a protected document clean", () => {
    for (const key of ["toast.trimmed", "toast.trimmedSelection", "toast.trimProtected", "toast.trimClean"]) {
      expect(i18nSrc, `i18n needs ${key}`).toContain(`"${key}"`);
    }
    expect(frEd11).toContain("被保护数");
    expect(mdFormatSrc).toContain("keptHardBreaks");
    expect(mdFormatSrc).toContain("keptFenceRuns");
    // rule 7: selection-scoped plans are slice-relative, so the adapter re-anchors
    expect(mdFormatSrc).toContain("const line = doc.line(e.line);");
    expect(mdFormatSrc).toContain("from: line.to - e.removed");
  });

  it("§9's M7 row records slice 6 and no longer lists 行尾空格 as remaining", () => {
    expect(m7Row).toContain("slice 6");
    expect(m7Row).toContain("B63");
    expect(m7Row).toContain("§1f");
    expect(m7Row, "FR-ed-11 is no longer a leftover").not.toContain("余行尾空格");
    // 附录 A's chord table and the keymap note must still be untouched by this slice
    expect(m7Row).toContain("M7 全部 FR 行已收口");
  });

  it("§11 quotes the measured case counts of all three suites, counted from sources", () => {
    const changeRow = lines(doc).find((l) => /^\| 2026-10-26 \| v1\.0\.19 \|/.test(l));
    if (!changeRow) throw new Error("v1.0.19 row vanished");
    // each suite's count must appear as printed by vitest for that file
    expect(changeRow, `model suite really has ${modelCases} cases`).toContain(
      `tests/m7-ed11.test.ts\` **${modelCases}**`,
    );
    expect(changeRow, `DOM suite really has ${domCases} cases`).toContain(
      `tests/m7-ed11-dom.test.tsx\` **${domCases}**`,
    );
    expect(changeRow, `this suite really has ${selfCases} cases`).toContain(
      `tests/m7-ed11-contract.test.ts\` **${selfCases}**`,
    );
    // and the gate total the row promises must be consistent with those numbers
    const gate = changeRow.match(/`test:unit` \*\*(\d+) files \/ (\d+) tests\*\*/);
    if (!gate) throw new Error("v1.0.19 row must state the test:unit gate totals");
    expect(Number(gate[1]), "file count includes the three new suites").toBeGreaterThanOrEqual(60);
    expect(Number(gate[2]), "total must cover the counted cases").toBeGreaterThanOrEqual(
      modelCases + domCases + selfCases + 1100,
    );
  });

  it("the report's B63 rulings are the eight §7.4.7 rules, not a parallel set", () => {
    const changeRow = lines(doc).find((l) => /^\| 2026-10-26 \| v1\.0\.19 \|/.test(l));
    if (!changeRow) throw new Error("v1.0.19 row vanished");
    const listed = ["裁决 36", "裁决 37", "裁决 38", "裁决 39", "裁决 40", "裁决 41", "裁决 42"].filter(
      (n) => frEd11.includes(n) || frFile13.includes(n) || frTab01.includes(n) || changeRow.includes(n),
    );
    expect(listed.length, "rulings 36–42 all surface in the doc").toBe(7);
    // ruling 36 is the load-bearing one: paste and text drop share the same seam
    expect(frEd11).toContain("dropText");
    expect(frEd11).toContain("L4958");
    expect(frEd11).toContain("L5142");
  });
});
