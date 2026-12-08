/**
 * 《03》 R-14 / 裁决 53 —— 编码读数必须是真的。
 *
 * A statusbar cell that always printed `LF` would be worse than no cell: FR-file-15
 * 「LF/CRLF 检测并保存时保持原样式」 is a promise the user can now check, and a
 * readout that cannot be wrong tells them nothing. So the contract has three layers:
 *
 *  1. the web bridge detects the same way Rust does (the dominance rule is copied from
 *     `read_file_impl`, fs.rs:310-315 — this bridge is the reference implementation the
 *     Harmony shell is written against, so a divergence would be a three-way bug);
 *  2. writing back keeps it, i.e. the node records the bytes it would be re-read as;
 *  3. the cell prints those facts, including the BOM, and disappears with tier 2.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { render, screen, within, waitFor, cleanup, fireEvent } from "@testing-library/react";
import rustFs from "../src-tauri/src/commands/fs.rs?raw";
import harmonyFileModel from "../platform/harmony/entry/src/main/ets/model/FileModel.ets?raw";
import WEB_SRC from "../src/bridge/web.ts?raw";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { openFile, useWorkspace } from "../src/fs/docs";
import { runCommand } from "../src/app/commands";
import { encodingLabel, encodingTooltip, ENCODING_NAME } from "../src/app/encodingLabel";
import { STATUS_DETAIL_MAX_PX } from "../src/app/breakpoints";

const ORIGINAL_WIDTH = window.innerWidth;

function setWidth(width: number): void {
  window.innerWidth = width;
}

function cell(): HTMLElement {
  return within(screen.getByTestId("statusbar")).getByTestId("status-encoding");
}

describe("R-14 web bridge encoding facts", () => {
  it("detects a CRLF seed instead of flattening it to LF", async () => {
    const b = createWebBridge({ seed: { "win.md": "one\r\ntwo\r\n" } });
    const r = await b.readFile("/Root/win.md");
    expect(r.eol).toBe("crlf");
    expect(r.hadBom).toBe(false);
    // the *buffer* stays canonical LF: what a file contains and how it is written are
    // separate facts (see MemNode.eol). Search, sizing and the editor read this.
    expect(r.text).toBe("one\ntwo\n");
  });

  it("detects a BOM and keeps it out of the buffer", async () => {
    const b = createWebBridge({ seed: { "bom.md": String.fromCodePoint(0xfeff) + "# hi\n" } });
    const r = await b.readFile("/Root/bom.md");
    expect(r.hadBom).toBe(true);
    expect(r.eol).toBe("lf");
    expect(r.text).toBe("# hi\n");
  });

  it("resolves a mixed file the way fs.rs does (crlf * 2 >= lf_total && crlf > 0)", async () => {
    // 2 CRLF + 1 lone LF → 2*2 >= 3 → crlf. 1 CRLF + 2 lone LF → 2 >= 2 is true but the
    // Rust test is on `lf_total`, which counts the CRs' own newlines, so 2*1 >= 3 is
    // false → lf. Both halves pin the *ratio*, not "any CRLF wins".
    const b = createWebBridge({ seed: { "mostly-crlf.md": "a\r\nb\r\nc\n", "mostly-lf.md": "a\r\nb\nc\n" } });
    expect((await b.readFile("/Root/mostly-crlf.md")).eol).toBe("crlf");
    expect((await b.readFile("/Root/mostly-lf.md")).eol).toBe("lf");
  });

  it("a plain LF document is reported as LF without a BOM (the untouched default)", async () => {
    const b = createWebBridge({ seed: { "a.md": "# hi\n" } });
    const r = await b.readFile("/Root/a.md");
    expect(r.eol).toBe("lf");
    expect(r.hadBom).toBe(false);
  });

  it("keeps CRLF + BOM through a save, so re-reading reports what was written", async () => {
    const b = createWebBridge({ seed: { "a.md": "# hi\n" } });
    await b.writeFile("/Root/a.md", "# hi\n\nthere\n", "crlf", true);
    const r = await b.readFile("/Root/a.md");
    expect(r.eol).toBe("crlf");
    expect(r.hadBom).toBe(true);
    expect(r.text).toBe("# hi\n\nthere\n");
  });

  it("a save that says LF really produces LF, even over a CRLF file", async () => {
    const b = createWebBridge({ seed: { "win.md": "one\r\ntwo\r\n" } });
    await b.writeFile("/Root/win.md", "one\ntwo\n", "lf", false);
    const r = await b.readFile("/Root/win.md");
    expect(r.eol).toBe("lf");
    expect(r.hadBom).toBe(false);
  });

  it("mirrors fs.rs for a newline-free document: eol crlf on disk still reads back LF", async () => {
    // Not an accident to fix: `write_file_impl` converts '\n' → "\r\n", so a document
    // with no newline at all gains no CR byte and the next read has nothing to detect.
    // Asserting it here keeps the web bridge faithful rather than *nicer* than the exe.
    const b = createWebBridge({ seed: { "one.md": "just a line" } });
    await b.writeFile("/Root/one.md", "just a line", "crlf", false);
    expect((await b.readFile("/Root/one.md")).eol).toBe("lf");
  });
});

describe("R-14 encodingLabel model", () => {
  it("prints the line ending, appends the BOM, and never claims a variable charset", () => {
    expect(encodingLabel({ eol: "lf", bom: false })).toBe("LF");
    expect(encodingLabel({ eol: "crlf", bom: false })).toBe("CRLF");
    expect(encodingLabel({ eol: "lf", bom: true })).toBe("LF · BOM");
    expect(encodingLabel({ eol: "crlf", bom: true })).toBe("CRLF · BOM");
    expect(encodingTooltip({ eol: "crlf", bom: true })).toBe(`${ENCODING_NAME} · CRLF · BOM`);
    // FR-file-15 「统一 UTF-8 读写」: the charset is a constant, so the cell stays short
    // and the constant lives in the hover text.
    expect(ENCODING_NAME).toBe("UTF-8");
  });
});

describe("R-14 statusbar 编码 cell", () => {
  beforeEach(async () => {
    cleanup();
    __resetSessionGate();
    setWidth(1440);
    useTabs.setState({ tabs: [], activeId: null, untitledCounter: 1 });
    useUi.setState({ sidebarOpen: true, sidebarTab: "files", quickPanel: null, toasts: [], menuOpen: null });
    useSettings.getState().reset();
    useSettings.setState({ loaded: true });
    useWorkspace.setState({ rootPath: null });
    localStorage.clear();
  });

  afterEach(() => setWidth(ORIGINAL_WIDTH));

  it("reads LF for a plain document, with UTF-8 in the hover text", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/a.md");
    expect(cell().textContent).toBe("LF");
    expect(cell().getAttribute("title")).toBe("UTF-8 · LF");
    expect(cell().getAttribute("aria-label")).toBe("编码 LF");
  });

  it("reads CRLF · BOM for a Windows document with a BOM", async () => {
    setBridge(
      createWebBridge({
        seed: { "win.md": String.fromCodePoint(0xfeff) + "one\r\ntwo\r\n" },
      }),
    );
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/win.md");
    expect(cell().textContent).toBe("CRLF · BOM");
    expect(cell().getAttribute("title")).toBe("UTF-8 · CRLF · BOM");
  });

  it("keeps CRLF through Ctrl+S — the readout and the bytes cannot drift", async () => {
    // This is FR-file-15 「保存时保持原样式」 in the browser host. Before R-14, writeFile
    // discarded its eol/bom arguments, so saving a Windows document silently rewrote it as
    // LF: the cell went on saying CRLF while the file underneath had changed. The cell and
    // the bytes are now the same record, so a save cannot lie about either.
    const bridge = createWebBridge({ seed: { "win.md": "one\r\ntwo\r\n" } });
    setBridge(bridge);
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/win.md");
    expect(cell().textContent).toBe("CRLF");
    await runCommand("file.save");
    expect(cell().textContent).toBe("CRLF");
    expect((await bridge.readFile("/Root/win.md")).eol).toBe("crlf");
  });

  it("an untitled buffer says LF, which is a promise about its first save", async () => {
    // Not a placeholder: a new tab's eol/bom are the defaults, and `saveActive` passes
    // exactly those two fields to `writeFile`, so 「LF」 here means 「saving this writes
    // LF without a BOM」. A blank cell would be the dishonest option — the reader would
    // not know whether the app had detected nothing or detected LF.
    setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await screen.findByTestId("app-shell");
    await runCommand("file.new");
    expect(cell().textContent).toBe("LF");
    expect(useTabs.getState().tabs[0]!.path).toBeNull();
  });

  it("drops with tier 2, together with 字数 and 语言", async () => {
    setBridge(createWebBridge({ seed: { "a.md": "# hi\n" } }));
    useWorkspace.getState().setRoot("/Root");
    render(<App />);
    await screen.findByTestId("app-shell");
    await openFile("/Root/a.md");
    expect(cell()).toBeInTheDocument();
    // one px past the tier-2 ceiling: 编码 is 二级 exactly like 字数/语言, so a new
    // breakpoint would be the bug, not the fix.
    setWidth(STATUS_DETAIL_MAX_PX);
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(within(screen.getByTestId("statusbar")).queryByTestId("status-encoding")).not.toBeInTheDocument());
    expect(within(screen.getByTestId("statusbar")).queryByTestId("status-words")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("statusbar")).getByTestId("status-cursor")).toBeInTheDocument();
  });
});

/**
 * The three hosts must answer the same question with the same arithmetic.
 *
 * This is not tidiness: the 编码 cell prints whatever `readFile` reports, so a host that
 * disagrees is a readout that changes when the user changes OS. The ArkTS host did exactly
 * that before R-14 — it compared CRLF against the *lone* LF count (`crlf > lf - crlf`, i.e.
 * a strict majority) where Rust requires only half (`crlf * 2 >= lfTotal`), **and** it
 * returned the raw CRLF buffer instead of a normalised one. The second half was the worse
 * bug: `writeFileSync` re-adds CRs, so a save-and-reload doubled every `\r` in a Windows
 * document. Detecting an encoding is only half of FR-file-15; the other half is that the
 * buffer handed to the editor is the canonical LF one the write path expects.
 */
describe("R-14 跨主机一致性（Rust / ArkTS / web 同一判定）", () => {
  it("三个主机都把缓冲区规整成 LF 再交给页面", () => {
    expect(rustFs, "Rust must normalise before handing the buffer over").toContain('let text = raw.replace("\\r\\n", "\\n");');
    expect(harmonyFileModel, "ArkTS must normalise too").toContain("text.replace(/\\r\\n/g, '\\n')");
    // the web bridge is asserted behaviourally above; this pins that it still *has* the step
    expect(WEB_SRC).toContain('body.replace(/\\r\\n/g, "\\n")');
  });

  it("Rust 与 ArkTS 的判定式同形：一半即胜，且至少要有一个 CRLF", () => {
    expect(rustFs).toMatch(/let eol = if crlf \* 2 >= lf_total && crlf > 0/);
    expect(harmonyFileModel).toMatch(/if \(crlfCount > 0 && crlfCount \* 2 >= lfCount\) eol = 'crlf'/);
  });

  it("ArkTS 的分母是全量换行，不是「孤立 LF」——那正是修掉的偏差", () => {
    const lfDecl = harmonyFileModel.match(/const lfCount = [^\n]+/)![0];
    expect(lfDecl, "lfCount must count every newline").toContain("(text.match(/\\n/g) || []).length");
    expect(lfDecl, "subtracting the CRLFs would demand a strict majority").not.toContain("- crlfCount");
  });

  it("写回两侧都按 eol 补 CR、按 bom 补前缀，所以读数与字节同源", () => {
    expect(rustFs).toMatch(/if eol == "crlf" \{\s*\n\s*text\.replace\('\\n', "\\r\\n"\)/);
    expect(harmonyFileModel).toMatch(/if \(eol === 'crlf'\) out = out\.replace\(\/\\n\/g, '\\r\\n'\)/);
    expect(harmonyFileModel).toMatch(/if \(bom\) out = '\\uFEFF' \+ out/);
  });
});

afterAll(() => setWidth(ORIGINAL_WIDTH));
