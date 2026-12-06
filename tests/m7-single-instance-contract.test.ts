/**
 * FR-tab-04 单实例 (B61) — the design doc is the source of truth (ruling 19, applied
 * unchanged from B58/B59/B60), so the row's claims are parsed and compared against the
 * shipped implementation rather than paraphrased:
 *
 *   - §13's FR-tab-04 row promises 「聚焦已有窗口**并打开该文件**」 with a 桌面手动清单
 *     verdict — i.e. this feature is *only* verifiable on a packaged desktop build, so
 *     the test here can only pin the wiring, and the exe smoke carries the proof;
 *   - §7.4.2 / appendix C name `plugin-single-instance` as the mechanism, so the
 *     dependency must actually be declared (a doc that mandates a plugin the manifest
 *     does not carry is exactly the drift this suite family exists to catch);
 *   - the window label the shell focuses must be the label the config creates — the
 *     two live in different files and nothing else ties them together;
 *   - the wake-up event must stay payload-free (ruling 29), because the queue is the
 *     single authority; a future "helpful" refactor that put the path back in the
 *     payload would reintroduce the dropped-during-startup bug;
 *   - `file.open` must keep honouring `ctx.path` (B61's defect) and restore must await
 *     the drain (ruling 31) — both are one-line edits that are easy to undo.
 *
 * Reading these files with `?raw` (same convention as the other *-contract suites): no
 * Node-only APIs, because this project's tsconfig deliberately has no @types/node.
 */
import { describe, it, expect } from "vitest";
import doc from "../docs/design/00-设计需求文档.md?raw";
import cargoToml from "../src-tauri/Cargo.toml?raw";
import libRs from "../src-tauri/src/lib.rs?raw";
import commandsRs from "../src-tauri/src/commands/mod.rs?raw";
import stateRs from "../src-tauri/src/state.rs?raw";
import conf from "../src-tauri/tauri.conf.json?raw";
import bridgeTypes from "../src/bridge/index.ts?raw";
import tauriBridge from "../src/bridge/tauri.ts?raw";
import appSrc from "../src/App.tsx?raw";
import docsSrc from "../src/fs/docs.ts?raw";
import navGateSrc from "../src/bridge/navGate.ts?raw";
import appTsx from "../src/App.tsx?raw";
import webBridge from "../src/bridge/web.ts?raw";

const lines = (s: string): string[] => s.split(/\r\n|\n/);
const row = (id: string): string => {
  const l = lines(doc).find((x) => new RegExp(`^\\|\\s*${id}\\s*\\|`).test(x));
  if (!l) throw new Error(`design doc has no ${id} row`);
  return l;
};

const frRow = row("FR-tab-04");

describe("FR-tab-04 contract: design doc ↔ implementation", () => {
  it("the FR-tab-04 row promises focus *and* open, with a desktop manual verdict", () => {
    expect(frRow).toContain("单实例");
    expect(frRow).toContain("聚焦已有窗口");
    // 「并打开该文件」 is the half that a focus-only implementation would drop
    expect(frRow).toContain("打开该文件");
    expect(frRow).toMatch(/\bP1\b/);
    expect(frRow).toContain("桌面手动清单");
  });

  it("the doc names the single-instance plugin and the manifest declares it", () => {
    const docNamesIt = /plugin-single-instance|single[- ]instance/i.test(doc);
    expect(docNamesIt, "design doc must name the mechanism for FR-tab-04").toBe(true);
    expect(cargoToml).toMatch(/^tauri-plugin-single-instance\s*=\s*"2/m);
    // and it must be declared exactly once — a duplicated key is a Cargo parse error
    const decls = lines(cargoToml).filter((l) => /^tauri-plugin-single-instance\s*=/.test(l));
    expect(decls).toHaveLength(1);
  });

  it("the shell focuses the window label the config actually creates", () => {
    const cfgLabel = (JSON.parse(conf) as { app: { windows: Array<{ label: string }> } })
      .app.windows[0]?.label;
    expect(cfgLabel, "tauri.conf.json must create a window").toBeTruthy();
    const constRow = lines(libRs).find((l) => /^const MAIN_WINDOW_LABEL: &str = /.test(l));
    if (!constRow) throw new Error("lib.rs has no MAIN_WINDOW_LABEL constant");
    const declared = constRow.match(/=\s*"([^"]+)"/)![1]!;
    expect(declared, "the label the shell focuses must equal the label the config creates").toBe(cfgLabel);
  });

  it("the plugin is registered, focuses the window, and queues rather than only emits", () => {
    expect(libRs).toContain("tauri_plugin_single_instance::init");
    // unminimize + focus is FR-tab-04's observable half (a background second launch
    // that silently opens a tab is not「聚焦已有窗口」)
    expect(commandsRs).toContain("window.unminimize()");
    expect(commandsRs).toContain("window.set_focus()");
    // the queue is the authority, and the sandbox grant must ride with it (§7.2)
    expect(commandsRs).toContain("st.add_root(p.clone())");
    expect(commandsRs).toContain("st.queue_open(p.clone())");
    expect(stateRs).toContain("pending_opens: Mutex<Vec<PathBuf>>");
  });

  it("argv is filtered to absolute existing files, in one testable function", () => {
    // argv[0] is the executable; relative paths, missing paths and directories are
    // not openable files, and a *directory* argument must never silently replace the
    // live workspace root (ruling 30: FR-tab-04 asks for file open, not folder open).
    // the definition *and* the call site that feeds the plugin closure
    expect(libRs).toMatch(/fn openable_paths\(argv: &\[String\]\)/);
    expect(libRs).toMatch(/openable_paths\(&argv\)/);
    // slice from the `fn` line to the column-0 closing brace that ends it
    const start = libRs.indexOf("fn openable_paths(");
    if (start < 0) throw new Error("lib.rs has no openable_paths");
    const end = libRs.indexOf("\n}\n", start);
    if (end < 0) throw new Error("openable_paths body never closes at column 0");
    const body = libRs.slice(start, end);
    expect(body).toContain(".skip(1)");
    expect(body).toContain("is_absolute()");
    expect(body).toContain("canonicalize");
    expect(body).toContain("is_file()");
    // and canonicalization is what makes the queued paths comparable to the sandbox roots
    expect(stateRs).toContain("pub fn authorize");
  });

  it("the wake-up stays payload-free: the queue is the single authority (ruling 29)", () => {
    // page side: the event kind carries no path
    expect(bridgeTypes).toContain('| { kind: "app:file-open" }');
    expect(bridgeTypes).not.toContain('{ kind: "app:file-open"; path: string }');
    // shell side: the emit carries no path either
    expect(commandsRs).toMatch(/emit\("app:file-open",\s*\(\)\)/);
    // and the drain ignores any payload
    expect(tauriBridge).toMatch(/listen<unknown>\("app:file-open", \(\) =>/);
    expect(docsSrc).toContain("await bridge().takePendingOpens()");
  });

  it("the queue drains exactly-once and the page never re-reads a delivered path", () => {
    expect(stateRs).toContain("pub fn take_opens");
    expect(stateRs).toContain("std::mem::take(&mut *self.pending_opens.lock().unwrap())");
    // single-flight on the page: restore awaits the drain instead of racing it
    expect(docsSrc).toContain("if (drainInFlight) return drainInFlight;");
    expect(appSrc).toContain("await drainFileOpenQueue();");
    // ruling 31: an external open outranks the remembered active tab
    expect(appSrc).toContain("lastExternallyOpenedPath()");
  });

  it("file.open keeps honouring a delivered path (B61's defect must not return)", () => {
    const reg = docsSrc.slice(docsSrc.indexOf('id: "file.open"'));
    expect(reg, "the registration must pass its ctx through").toMatch(/run: \(ctx\)/);
    expect(reg).toContain("ctx?.path");
    // and the dialog path must remain the default (palette / menus / keymap pass no ctx)
    expect(docsSrc).toContain("path ? await openFile(path, { forceReloadIfClean: true }) : await openFileDialog()");
    // no call site may route a delivered path back through the dialog-shaped command
    expect(appSrc).not.toContain('runCommand("file.open", { path');
  });

  it("the FIRST launch seeds the same queue (B61-2: file association is the same FR)", () => {
    // The single-instance callback never runs in the process that owns the mutex, so a
    // cold `mditor some.md` (Explorer file association, or the CLI's first run) would
    // open nothing while a *second* launch opened the same file — an asymmetry inside
    // one FR. Same filter, same queue, no emit and no focus (nothing to focus yet).
    const run = libRs.slice(libRs.indexOf("pub fn run()"));
    const beforeManage = run.slice(0, run.indexOf(".manage(app_state)"));
    if (beforeManage.length < 10) throw new Error("no code before .manage(app_state)");
    expect(beforeManage).toContain("std::env::args()");
    expect(beforeManage).toContain("openable_paths(&cold_argv)");
    expect(beforeManage).toContain("app_state.add_root(p.clone())");
    expect(beforeManage).toContain("app_state.queue_open(p)");
    // B61-2's actual failure mode: the webview's IPC is not gated on the event loop, so
    // seeding inside `setup` let the page drain an empty queue first. The seed must land
    // before any window (and therefore before any IPC) exists.
    expect(beforeManage, "seeding must precede the builder, not the setup hook")
      .not.toContain("builder = builder.setup");
    expect(run.slice(run.indexOf("builder = builder.setup("))).not.toContain("queue_open(");
    // the hot path stays the only thing that focuses / emits
    const hot = libRs.slice(libRs.indexOf("tauri_plugin_single_instance::init"));
    expect(hot.slice(0, 400)).toContain("deliver_file_open");
  });

  it("the doc states the delivery depends on the document surviving (B61-3, 7.4.6 item 8)", () => {
    const row = lines(doc).find((l) => l.startsWith("| FR-tab-04 "))!;
    // the FR row must carry the root cause, not just the symptom: the row used to
    // read as if argv/queue were the only moving parts, while the shipped build lost
    // the cold-start file to a page reload
    expect(row).toContain("文档还会活着");
    expect(row).toContain("configure_webview");
    expect(row).toContain("src/bridge/navGate.ts");
    // and the two consequences the code has to keep
    expect(row).toContain("1500");
    expect(row).toContain("setActive");

    const item8 = lines(doc).find((l) => l.startsWith("8. **文档生命周期闸门**"));
    expect(item8, "7.4.6 lost its gate item").toBeTruthy();
    expect(item8).toContain("unknown / keep / navigating");
    expect(item8).toContain("window.location.reload()");
    // the deadline must be justified in the doc, not just present in the code
    expect(item8).toContain("期限不是装饰");
    expect(item8).toContain("deferred");
    const item9 = lines(doc).find((l) => l.startsWith("9. **投递的完成态是"));
    expect(item9, "7.4.6 lost its focus item").toBeTruthy();
    expect(item9).toContain("FR-file-09");
    // §7.2 is where the sandbox/queue contract lives; the gate belongs to it
    const ipc = lines(doc).find((l) => l.includes("排空与恢复都受 `src/bridge/navGate.ts`"));
    expect(ipc, "§7.2 must state that the queue hand-off is gated").toBeTruthy();
  });

  it("the gate, not an ordering gamble, protects the queue hand-off", () => {
    // the shipped-build failure mode: `configure_webview` applies the WebView2
    // accelerator hand-over, that needs a navigation, so the bridge reloads the page
    // once — after a drain had already emptied the host queue. The fix is a decision
    // the page must wait for, so these assertions pin the *shape* of the handshake:
    // (a) the adapter answers through the shared gate, (b) it answers before it
    // navigates, (c) both page-side consumers wait, (d) only `keep` unlocks the queue.
    expect(navGateSrc).toContain('export type NavState = "unknown" | "keep" | "navigating"');
    expect(navGateSrc).toContain("export function decideAccelReload");
    expect(navGateSrc).toContain("export function mayDrainOpens");
    expect(navGateSrc).toContain('gate.state() === "keep"');

    // (a)+(b): decision published first, navigation second, and never a bare reload
    expect(tauriBridge).toContain("decideAccelReload(gate, applied, alreadyReloaded)");
    const nav = tauriBridge.indexOf("window.location.reload()");
    expect(nav).toBeGreaterThan(-1);
    expect(tauriBridge.slice(0, nav)).toContain("decideAccelReload");
    // the deadline is what keeps session restore reachable if the host never answers
    expect(tauriBridge).toMatch(/setTimeout\(\(\) => gate\.decide\("keep"\), ACCEL_DEADLINE_MS\)/);

    // (c): both consumers wait — the drain and the session restore
    expect(docsSrc).toContain("await getNavGate().settled();");
    expect(docsSrc).toContain("if (!mayDrainOpens()) return 0;");
    const take = docsSrc.indexOf("bridge().takePendingOpens()");
    expect(docsSrc.indexOf("await getNavGate().settled()")).toBeLessThan(take);
    expect(appTsx).toContain("await getNavGate().settled();");
    // a document on its way out must not consume the session either, or it persists an
    // empty window over the real session file
    const restore = appTsx.slice(appTsx.indexOf("async function restoreSession()"));
    expect(restore.slice(0, 900)).toContain("if (!mayDrainOpens()) return;");
    expect(restore.indexOf("await getNavGate().settled()")).toBeLessThan(
      restore.indexOf("session.json"),
    );

    // (d): a bridge that never navigates answers immediately, or dev/tests would hang
    // the adapter is reached through its own `?raw` module, like every other source
    // here: the test project is browser-shaped and has no node fs
    expect(webBridge).toContain('getNavGate().decide("keep")');
  });

  it("a delivered file ends up visible, not merely present in the tab list", () => {
    // B61-3 (exe smoke): the delivered path was already open in a background tab, the
    // FR-file-09 reload branch deliberately keeps focus where it was, and the user was
    // left looking at another document. The FR promises 「打开该文件」, so the drain —
    // not `openFile`, whose other two callers must keep their semantics — activates.
    expect(docsSrc).toContain("useTabs.getState().setActive(r.doc.tabId);");
    const act = docsSrc.indexOf("useTabs.getState().setActive(r.doc.tabId);");
    const rec = docsSrc.indexOf("lastExternalOpen = p;");
    expect(act).toBeGreaterThan(rec); // activation follows a *successful* open
    // `openFile` itself must not have been weakened: the reload branch still exists
    expect(docsSrc).toContain("forceReloadIfClean");
    const row = lines(doc).find((l) => l.startsWith("| FR-tab-04 "))!;
    expect(row).toContain("投递的完成态是「该文件可见」");
  });

  it("the doc's progress row records the slice and its gate numbers", () => {
    const m7 = lines(doc).find((l) => /^\|\s*M7\s*\|/.test(l));
    if (!m7) throw new Error("design doc has no M7 progress row");
    // the row must record this slice by its batch id, and must no longer name
    // FR-tab-04 among the *remaining* M7 work
    expect(m7).toMatch(/B61/);
    expect(m7).toContain("FR-tab-04");
    const tail = m7.slice(m7.lastIndexOf("\u4f59"));
    expect(tail.length, "the row must carry a remaining-list clause").toBeGreaterThan(0);
    expect(tail, "FR-tab-04 must not stay in the remaining list").not.toContain("FR-tab-04");
  });
});
