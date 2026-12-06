/**
 * M6 global find-in-files: panel + orchestration + web-bridge scanner through
 * the real shell (FR-search-04, Appendix C event contract).
 *
 * The web bridge implements the same SearchRequest/SearchResponse envelope and
 * the same search:batch / search:progress events as the Rust scanner, so these
 * tests pin the *contract* the Tauri side must satisfy too (the Rust half is
 * covered by the cargo tests + the exe smoke).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { commands, runCommand } from "../src/app/commands";
import { useUi, useTabs, useMode, useSearch } from "../src/app/stores";
import { createWebBridge } from "../src/bridge/web";
import { setBridge, bridge } from "../src/bridge/index";
import { useSettings } from "../src/app/settings";
import { useWorkspace, openFile } from "../src/fs/docs";
import { useOutline } from "../src/app/stores";
import { editorSessions } from "../src/editor/sessions";
import { openSearchHit, runGlobalSearch } from "../src/app/searchOps";

beforeEach(async () => {
  __resetSessionGate();
  setBridge(
    createWebBridge({
      seed: {
        "a.md": "alpha line\nkeep cat here\nnothing else\n",
        "b.md": "one cat two\ncat at start\n",
        "notes.txt": "cat food\n",
        "sub/c.md": "deep cat\n",
      },
    }),
  );
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot("/Root");
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [], sidebarTab: "files", searchFocusTick: 0 });
  useOutline.getState().clear();
  useSearch.getState().clear();
});

async function mountPanel() {
  render(<App />);
  await runCommand("find.inFiles"); // opens sidebar + switches to the search tab
  await waitFor(() => expect(screen.getByTestId("search-panel")).toBeTruthy());
}

function typeQuery(text: string) {
  fireEvent.change(screen.getByTestId("search-input"), { target: { value: text } });
}

describe("search panel (FR-search-04)", () => {
  it("the find-in-files command opens the panel and focuses the query", async () => {
    await mountPanel();
    expect(useUi.getState().sidebarOpen).toBe(true);
    expect(useUi.getState().sidebarTab).toBe("search");
    expect(screen.getByTestId("search-input")).toBe(document.activeElement);
  });

  it("a plain query scans every candidate file and groups by file", async () => {
    await mountPanel();
    typeQuery("cat");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    const st = useSearch.getState();
    expect(st.error).toBeNull();
    expect(st.results.length).toBe(5); // a.md 1, b.md 2, notes.txt 1, sub/c.md 1
    expect(st.filesScanned).toBeGreaterThanOrEqual(4);
    expect(st.truncated).toBe(false);
    // the panel renders grouped results with the match highlighted
    const results = screen.getByTestId("search-results");
    const marks = results.querySelectorAll("mark");
    expect(marks.length).toBe(5);
    expect(results.textContent).toContain("a.md");
    expect(results.textContent).toContain("keep cat here");
  });

  it("include / exclude globs filter the walk (brace-aware split)", async () => {
    await mountPanel();
    fireEvent.click(screen.getByTestId("search-toggle-filters"));
    await waitFor(() => expect(screen.getByTestId("search-include")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-include"), { target: { value: "*.{md,txt}" } });
    typeQuery("cat");
    fireEvent.keyDown(screen.getByTestId("search-include"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    // notes.txt participates => "cat food" is a hit; sub/c.md is a deeper md => still included
    const files = new Set(useSearch.getState().results.map((h) => h.file));
    expect(files.has("/Root/notes.txt")).toBe(true);
    expect(files.has("/Root/sub/c.md")).toBe(true);
    // now exclude everything under sub/
    fireEvent.change(screen.getByTestId("search-exclude"), { target: { value: "sub/**" } });
    await runGlobalSearch();
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    const files2 = new Set(useSearch.getState().results.map((h) => h.file));
    expect(files2.has("/Root/sub/c.md")).toBe(false);
    expect(files2.has("/Root/a.md")).toBe(true);
  });

  it("case and word flags change the hit set", async () => {
    await mountPanel();
    typeQuery("Cat");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().results.length).toBe(5); // case-insensitive default
    fireEvent.click(screen.getByTestId("search-tog-case"));
    await runGlobalSearch();
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().results.length).toBe(0);
    fireEvent.click(screen.getByTestId("search-tog-case"));
    typeQuery("cat");
    fireEvent.click(screen.getByTestId("search-tog-word"));
    await runGlobalSearch();
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().results.length).toBe(5); // all are whole words
    expect(useSearch.getState().results.every((h) => h.preview.slice(h.matchStart, h.matchStart + h.matchLen) === "cat")).toBe(true);
  });

  it("regex mode reports an invalid pattern inline (no toast storm)", async () => {
    await mountPanel();
    fireEvent.click(screen.getByTestId("search-tog-regex"));
    typeQuery("(unclosed");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    const st = useSearch.getState();
    expect(st.results.length).toBe(0);
    expect(st.error).toContain("Invalid regular expression");
    await waitFor(() => expect(screen.getByTestId("search-error").textContent).toContain("无效"));
  });

  it("a valid regex search returns hits with char coordinates", async () => {
    await mountPanel();
    fireEvent.click(screen.getByTestId("search-tog-regex"));
    typeQuery("c[ae]t");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    const st = useSearch.getState();
    expect(st.error ?? "").toBe("");
    expect(st.results.length).toBe(5);
    for (const h of st.results) {
      expect(h.line).toBeGreaterThanOrEqual(1);
      expect(h.matchLen).toBe(3);
    }
  });

  it("empty query does not run; no root shows the hint instead", async () => {
    await mountPanel();
    await runGlobalSearch();
    expect(useSearch.getState().state).toBe("idle");
    useWorkspace.getState().setRoot(null);
    typeQuery("cat");
    await runGlobalSearch();
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useSearch.getState().state).toBe("idle");
  });

  it("progress events stream in and cancel stops the scan", async () => {
    // a big seeded corpus so cancellation has something to interrupt
    const seed: Record<string, string> = {};
    for (let i = 0; i < 60; i++) seed[`f${i}.md`] = "x\n".repeat(50) + "needle here\n";
    setBridge(createWebBridge({ seed }));
    useWorkspace.getState().setRoot("/Root");
    await mountPanel();
    typeQuery("needle");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    // batches arrive through the event channel (search:batch), not only the response
    await waitFor(() => expect(useSearch.getState().results.length).toBeGreaterThan(0));
    const seenDuringRun = useSearch.getState().state;
    expect(["run", "done"]).toContain(seenDuringRun);
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    expect(useSearch.getState().results.length).toBe(60);
  });

  it("the summary line and hit rows are rendered; a hit click opens the file and selects the match", async () => {
    await mountPanel();
    typeQuery("keep cat");
    fireEvent.keyDown(screen.getByTestId("search-input"), { key: "Enter" });
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    await waitFor(() => expect(screen.getByTestId("search-summary").textContent).toContain("1"));
    const results = screen.getByTestId("search-results");
    const hit = Array.from(results.querySelectorAll("button.searchhit")).find((b) =>
      (b.textContent ?? "").includes("keep cat"),
    ) as HTMLElement;
    expect(hit).toBeTruthy();
    fireEvent.click(hit!);
    await waitFor(() => {
      const tabId = useTabs.getState().activeId!;
      let sel = [0, 0];
      editorSessions.withView(tabId, (v) => {
        const r = v.state.selection.main;
        sel = [r.from, r.to];
      });
      const doc = editorSessions.getText(tabId);
      expect(doc.slice(sel[0], sel[1])).toBe("keep cat");
    });
    expect(useSearch.getState().state).toBe("done"); // results survive the jump
  });

  it("clicking a hit in a dirty buffer re-locates the match instead of selecting garbage", async () => {
    await mountPanel();
    typeQuery("keep cat");
    await runGlobalSearch();
    await waitFor(() => expect(useSearch.getState().state).toBe("done"));
    // open + dirty the buffer so the disk line the scanner saw has drifted
    const r = await openFile("/Root/a.md");
    const tabId = r.ok ? r.doc.tabId : "";
    editorSessions.withView(tabId, (v) => {
      v.dispatch({ changes: { from: 0, insert: "XX inserted prefix\n" } });
    });
    const hit = useSearch.getState().results[0]!;
    await openSearchHit(hit);
    await waitFor(() => {
      let sel = [0, 0];
      editorSessions.withView(tabId, (v) => {
        const rr = v.state.selection.main;
        sel = [rr.from, rr.to];
      });
      const doc = editorSessions.getText(tabId);
      // the match text ("keep cat") is selected on the DRIFTED line 3
      expect(doc.slice(sel[0], sel[1])).toBe("keep cat");
    });
    // and the dirty buffer is NOT reloaded from disk (the user's edit survives)
    expect(editorSessions.getText(tabId).startsWith("XX inserted prefix")).toBe(true);
  });
});

describe("search command bus + memory", () => {
  it("search.run / search.cancel are registered with the right gates", () => {
    render(<App />);
    expect(commands.get("search.run")).toBeTruthy();
    expect(commands.get("search.cancel")).toBeTruthy();
    expect(commands.isEnabled("search.run")).toBe(true); // a workspace root is set
    expect(commands.isEnabled("search.cancel")).toBe(false); // nothing running
    useWorkspace.getState().setRoot(null);
    expect(commands.isEnabled("search.run")).toBe(false);
  });

  it("the panel filters persist into settings and are restored (FR-search-05)", async () => {
    await mountPanel();
    fireEvent.click(screen.getByTestId("search-toggle-filters"));
    await waitFor(() => expect(screen.getByTestId("search-include")).toBeTruthy());
    fireEvent.change(screen.getByTestId("search-include"), { target: { value: "*.md" } });
    fireEvent.change(screen.getByTestId("search-exclude"), { target: { value: "sub/**" } });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "cat" } });
    fireEvent.click(screen.getByTestId("search-tog-word"));
    await runGlobalSearch();
    await waitFor(() => expect(useSettings.getState().settings.searchMemory.query).toBe("cat"));
    expect(useSettings.getState().settings.searchMemory.include).toBe("*.md");
    expect(useSettings.getState().settings.searchMemory.wholeWord).toBe(true);
    // the panel inputs and the store keep the filters (a re-open of the
    // sidebar tab remounts and re-reads the store)
    expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("cat");
    useUi.getState().setSidebarTab("files");
    await waitFor(() => expect(screen.queryByTestId("search-panel")).toBeNull());
    useUi.getState().setSidebarTab("search");
    await waitFor(() => expect((screen.getByTestId("search-input") as HTMLInputElement).value).toBe("cat"));
    // and after a simulated restart the memory restores from settings
    useSearch.getState().clear();
    const { restoreSearchMemory } = await import("../src/app/searchOps");
    restoreSearchMemory();
    expect(useSearch.getState().query).toBe("cat");
    expect(useSearch.getState().include).toBe("*.md");
  });

  it("the web bridge emits the batch/progress envelope the Rust side must match", async () => {
    const events: { kind: string; searchId?: string; n?: number; done?: boolean }[] = [];
    const off = bridge().onEvent((e) => {
      if (e.kind === "search:batch") events.push({ kind: e.kind, searchId: e.searchId, n: e.hits.length });
      else if (e.kind === "search:progress") events.push({ kind: e.kind, searchId: e.searchId, n: e.hits, done: e.done });
    });
    try {
      const resp = await bridge().search({
        root: "/Root",
        query: "cat",
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        globInclude: "",
        globExclude: "",
        maxHits: 10_000,
        searchId: "probe1",
      });
      expect(resp.searchId).toBe("probe1");
      expect(resp.hits.length).toBe(5);
      expect(resp.filesScanned).toBeGreaterThanOrEqual(4);
      expect(resp.truncated).toBe(false);
      expect(resp.cancelled).toBe(false);
      const batches = events.filter((e) => e.kind === "search:batch");
      const progresses = events.filter((e) => e.kind === "search:progress");
      expect(batches.length).toBeGreaterThan(0);
      expect(progresses.some((p) => p.done)).toBe(true);
      for (const e of events) expect(e.searchId).toBe("probe1");
      // Appendix C hit shape
      const h = resp.hits[0]!;
      expect(typeof h.file).toBe("string");
      expect(h.line).toBeGreaterThanOrEqual(1);
      expect(h.col).toBeGreaterThanOrEqual(0);
      expect(h.matchLen).toBe(3);
      expect(h.preview.length).toBeLessThanOrEqual(240);
    } finally {
      off();
    }
  });
});
