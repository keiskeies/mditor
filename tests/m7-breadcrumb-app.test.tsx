/**
 * FR-nav-02 面包屑 — component-level tests (design doc §4.2 状态栏, §7.4.2).
 *
 * The pure model has its own suite (`m7-breadcrumb.test.ts`). What only a mounted
 * App can prove is the *wiring*:
 *   - the row consumes the Outline store, so 大纲 / 面包屑 / 同步滚动 keep one truth
 *     (§7.4.2): every writer of that store — the scroll follower, the palette,
 *     Go-to-Heading, an in-text TOC link — moves the breadcrumb without the
 *     breadcrumb knowing any of them exist;
 *   - clicking a crumb goes through `gotoHeadingItem`, which opens the jump
 *     suppression window; a crumb that only called `setActiveAnchor` would be torn
 *     off by the scroll the jump itself causes (B60 裁决 25 → B62-1);
 *   - the row follows the *active tab*: switching to a heading-less document must
 *     remove it, not leave the previous document's sections on screen.
 *
 * Two B62 lessons, kept here because they each cost a red suite:
 *   1. **Never write `activeAnchorId` by hand in a mounted App.** The FR-nav-01
 *      follower is alive in every test and re-measures the viewport ~80 ms later,
 *      so a hand-set anchor silently reverts — which looks exactly like the
 *      breadcrumb dropping levels. Drive the anchor the way a user does: a scroll
 *      or `gotoHeadingItem`.
 *   2. **Open the file before mounting `<App>`** (the harness `m7-outline-follow-app`
 *      uses). Opening after mount leaves a window where the tab exists in the store
 *      but its CodeMirror view is not attached yet, so a scroll finds no view.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App, __resetSessionGate } from "../src/App";
import { useTabs, useUi, useMode, useOutline } from "../src/app/stores";
import { useSettings } from "../src/app/settings";
import { openFile, useWorkspace } from "../src/fs/docs";
import { editorSessions } from "../src/editor/sessions";
import { gotoHeadingItem } from "../src/app/goto";
import { OUTLINE_FOLLOW_DEBOUNCE_MS, OUTLINE_FOLLOW_JUMP_SUPPRESS_MS } from "../src/editor/md/outlineFollow.js";

// headings land on lines 1 / 5 / 9 / 13 / 17
const DOC = "# Chapter One\n\nbody text\n\n## Section A\n\naaa\n\n### Sub A1\n\nbbb\n\n## Section B\n\nccc\n\n# Chapter Two\n\nddd\n";
// same document, but with four preamble lines *before* the first heading, so a
// viewport at the very top measures no section at all (deterministic "no chain")
const LEAD = "\n\n\n\n" + DOC;
const PLAIN = "no headings here\n\njust a paragraph\n";
// a document whose first paragraph links at a later heading: the only in-app path
// that jumps *from* the preview, so the editor stays at the top and the mark can
// only have come from the preview's own anchor handling
const TOC_DOC = "# Top\n\n[go to Beta](#mdh-1)\n\n## Beta\n\nend\n";
// an eight-deep chain, only to prove the row trims at the *outer* end
const NEST = ["# H1", "## H2", "### H3", "#### H4", "##### H5", "###### H6", "# H7", "## H8"].join("\n");

// jsdom lays out one line per fake 16px rect (tests/setup.ts). The follower measures
// the viewport *top*, so these are the edges m7-outline-follow-app already proved
// for the same line structure: 70 -> line 5, 126 -> line 9, +4 lines -> 190 -> 13.
const AT_A = 70; // top line 5  -> Section A
const AT_SUB = 126; // top line 9  -> Sub A1
const AT_B = 190; // top line 13 -> Section B

function activeTabId(): string {
  const id = useTabs.getState().activeId;
  if (!id) throw new Error("no active tab");
  return id;
}

/**
 * Move the real editor viewport without touching the selection (as FR-nav-01 does).
 * Retried through `waitFor` because the CodeMirror view attaches a commit after the
 * tab appears in the store.
 */
async function scrollEditorTo(px: number): Promise<void> {
  await waitFor(() => {
    const attached = editorSessions.withView(activeTabId(), (view) => {
      Object.defineProperty(view.scrollDOM, "scrollTop", { value: px, writable: true, configurable: true });
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    if (!attached) throw new Error("session not attached");
  });
}

function crumbs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".breadcrumb__crumb"));
}

function crumbTexts(): string[] {
  return crumbs().map((e) => e.textContent ?? "");
}

function row(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".breadcrumb");
}

function pathText(): string {
  return screen.getByTestId("status-path").textContent ?? "";
}

async function settle(ms = OUTLINE_FOLLOW_DEBOUNCE_MS + 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** open `name` first, then mount — see B62 lesson 2 in the header */
async function mount(name: string): Promise<void> {
  await openFile("/Root/" + name);
  render(<App />);
  await screen.findByTestId("app-shell");
  await waitFor(() => expect(useOutline.getState().items.length).toBeGreaterThanOrEqual(0));
}

beforeEach(() => {
  cleanup();
  __resetSessionGate();
  setBridge(
    createWebBridge({ seed: { "deep.md": DOC, "lead.md": LEAD, "plain.md": PLAIN, "nest.md": NEST, "toc.md": TOC_DOC } }),
  );
  localStorage.clear();
  useTabs.getState().closeAll();
  useWorkspace.setState({ rootPath: null });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({ quickPanel: null, menuOpen: null, sidebarTab: "files", toasts: [], sidebarOpen: true });
  useOutline.getState().clear();
});

describe("FR-nav-02 the breadcrumb lives in the status bar's left group", () => {
  it("a heading-less document shows the path only and no crumb row at all", async () => {
    await mount("plain.md");
    await waitFor(() => expect(useOutline.getState().items).toEqual([]));
    // nothing to say => no nav element, not an empty one
    expect(row()).toBeNull();
    expect(screen.queryByTestId("breadcrumb")).not.toBeInTheDocument();
    expect(crumbs()).toEqual([]);
    expect(pathText()).toBe("Root › plain.md");
  });

  it("with no document open the row reads 未命名 and no crumb row", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(pathText()).toBe("未命名");
    expect(row()).toBeNull();
  });

  it("the left group is save state, logo, then path, then the heading chain — in that order", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A"]));
    const left = document.querySelector(".statusbar__left")!;
    expect(Array.from(left.children).map((el) => el.className)).toEqual([
      "statusbar__cell statusbar__save",
      "statusbar__logo",
      "statusbar__path",
      "breadcrumb",
    ]);
    // the path is the folder answer, the chain the section answer; DOM order is the
    // reading order and the path must never move behind the chain
    expect(
      left.querySelector(".statusbar__path")!.compareDocumentPosition(left.querySelector(".breadcrumb")!),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("the row is a labelled landmark, so a screen reader can ask where it is", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(row()).not.toBeNull());
    const nav = screen.getByTestId("breadcrumb");
    expect(nav.tagName).toBe("NAV");
    expect(nav.getAttribute("aria-label")).toBe("文档位置");
    expect(nav.hasAttribute("aria-hidden")).toBe(false);
  });

  it("the whole chain survives as the row title, so a trimmed row hides nothing", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A", "Sub A1"]));
    expect(row()!.getAttribute("title")).toBe("Chapter One › Section A › Sub A1");
    expect(screen.getByTestId("crumb-mdh-2").getAttribute("title")).toBe("Sub A1");
  });
});

describe("FR-nav-02 the chain reads the Outline store, whatever wrote it (§7.4.2)", () => {
  it("with the viewport above the first heading there is nothing to name, so no row", async () => {
    await mount("lead.md");
    // headings start at line 5; the follower has measured line 1 and found no
    // section, and the breadcrumb does not invent one from the document structure
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.line)).toEqual([5, 9, 13, 17, 21]));
    expect(row()).toBeNull();
    await scrollEditorTo(AT_A + 64); // 4 lines lower -> line 9 -> Section A (mdh-1 here)
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    expect(crumbTexts()).toEqual(["Chapter One", "Section A"]);
  });

  it("a scroll that never moves the caret moves the breadcrumb (same source as the sidebar)", async () => {
    await mount("deep.md");
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(5));
    await scrollEditorTo(AT_A);
    await settle();
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    expect(crumbTexts()).toEqual(["Chapter One", "Section A"]);
    // one truth, two surfaces, same frame: the outline panel marks the same heading
    const marked = document.querySelectorAll(".outline__row--active");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.getAttribute("data-outline")).toBe("mdh-1");
  });

  it("deeper sections extend the chain outer-to-inner, with one separator between pairs", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A", "Sub A1"]));
    expect(document.querySelectorAll(".breadcrumb__sep")).toHaveLength(2);
    // exactly one crumb is marked current, and it is the store's own active id
    const current = document.querySelectorAll(".breadcrumb__crumb--current");
    expect(current).toHaveLength(1);
    expect(current[0]!.getAttribute("data-testid")).toBe("crumb-" + useOutline.getState().activeAnchorId);
  });

  it("each crumb carries its own anchor id and source line (what a click jumps to)", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbs()).toHaveLength(3));
    expect(screen.getByTestId("crumb-mdh-0").getAttribute("data-line")).toBe("1");
    expect(screen.getByTestId("crumb-mdh-1").getAttribute("data-line")).toBe("5");
    expect(screen.getByTestId("crumb-mdh-2").getAttribute("data-line")).toBe("9");
    expect(screen.getByTestId("crumb-mdh-2").getAttribute("data-level")).toBe("3");
    expect(screen.getByTestId("crumb-mdh-0").getAttribute("data-level")).toBe("1");
  });

  it("a palette / Go-to-Heading jump moves the chain too — the store has one writer path", async () => {
    await mount("deep.md");
    gotoHeadingItem({ line: 13, anchorId: "mdh-3" });
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section B"]));
    expect(row()!.getAttribute("title")).toBe("Chapter One › Section B");
  });

  it("an in-text TOC link clicked in the preview moves the breadcrumb too", async () => {
    // the third writer of the store (m7-outline-follow-app proves it for the
    // outline marker); the breadcrumb must follow it without knowing it exists
    await openFile("/Root/toc.md");
    render(<App />);
    await screen.findByTestId("app-shell");
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.anchorId)).toEqual(["mdh-0", "mdh-1"]));
    // the real path into Split mode: the status-bar mode button (FR-ui-02)
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-body")).toBeTruthy());
    const link = screen.getByTestId("preview-doc").querySelector('a[href="#mdh-1"]')!;
    expect(link).not.toBeNull();
    fireEvent.click(link);
    await waitFor(() => expect(useOutline.getState().activeAnchorId).toBe("mdh-1"));
    await waitFor(() => expect(crumbTexts()).toEqual(["Top", "Beta"]));
  });
});

describe("B62-1 a crumb click jumps through the suppression window (B60 裁决 25)", () => {
  it("clicking an outer crumb answers for that section, not for the one below it", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A", "Sub A1"]));
    fireEvent.click(screen.getByTestId("crumb-mdh-1"));
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A"]));
    expect(useOutline.getState().activeAnchorId).toBe("mdh-1");
    // the caret actually moved: line 5 is where Section A starts
    editorSessions.withView(activeTabId(), (view) => {
      expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(5);
    });
  });

  it("the click opened the jump window, so the jump's own scroll cannot tear the mark off", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbs()).toHaveLength(3));
    expect(useOutline.getState().getFollowSuppression()).toBe(0);

    fireEvent.click(screen.getByTestId("crumb-mdh-0"));

    // the whole difference between B62 and a naive setActiveAnchor: without the
    // window the follower re-picks ~80 ms later and the click silently undoes
    // itself — the exact bug B60 closed in the sidebar.
    const until = useOutline.getState().getFollowSuppression();
    expect(until).toBeGreaterThan(0);
    const room = until - Date.now();
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThanOrEqual(OUTLINE_FOLLOW_JUMP_SUPPRESS_MS);

    // and past the follower's debounce the mark is still where the user put it
    await settle();
    expect(useOutline.getState().activeAnchorId).toBe("mdh-0");
    expect(crumbTexts()).toEqual(["Chapter One"]);
  });

  it("clicking the current crumb re-centres the caret instead of doing nothing", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_B);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section B"]));
    // move the caret away by hand, then click the crumb naming the current section
    editorSessions.withView(activeTabId(), (view) => {
      view.dispatch({ selection: { anchor: 0 } });
    });
    fireEvent.click(screen.getByTestId("crumb-mdh-3"));
    await waitFor(() =>
      editorSessions.withView(activeTabId(), (view) => {
        expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(13);
      }),
    );
    expect(useOutline.getState().getFollowSuppression()).toBeGreaterThan(0);
  });
});

describe("FR-nav-02 a long chain is trimmed at the outer end, never the inner one", () => {
  it("more than 5 sections collapse to the inner 5 plus an ellipsis marker", async () => {
    await mount("nest.md");
    await waitFor(() => expect(useOutline.getState().items).toHaveLength(8));
    gotoHeadingItem({ line: 6, anchorId: "mdh-5" });
    // the chain for H6 is H1 > H2 > H3 > H4 > H5 > H6: the outer H1 is what drops
    await waitFor(() => expect(crumbTexts()).toEqual(["H2", "H3", "H4", "H5", "H6"]));
    expect(document.querySelector(".breadcrumb__more")).not.toBeNull();
    expect(row()!.getAttribute("title")).toBe("H1 › H2 › H3 › H4 › H5 › H6");
    // the innermost section is still the marked one
    expect(document.querySelector(".breadcrumb__crumb--current")!.getAttribute("data-testid")).toBe("crumb-mdh-5");
  });

  it("a chain that fits shows no ellipsis marker", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_SUB);
    await waitFor(() => expect(crumbs()).toHaveLength(3));
    expect(document.querySelector(".breadcrumb__more")).toBeNull();
  });
});

describe("FR-nav-02 the row describes the active tab, never a stale document", () => {
  it("switching to a heading-less document removes the row instead of keeping the old chain", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A"]));
    await openFile("/Root/plain.md");
    await waitFor(() => expect(row()).toBeNull());
    expect(pathText()).toBe("Root › plain.md");
  });

  it("switching back republishes that document's outline and the row returns", async () => {
    await mount("deep.md");
    const deepId = activeTabId();
    await openFile("/Root/plain.md");
    await waitFor(() => expect(row()).toBeNull());
    useTabs.getState().setActive(deepId);
    await waitFor(() => expect(useOutline.getState().items.map((h) => h.line)).toEqual([1, 5, 9, 13, 17]));
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A"]));
  });

  it("renaming a heading renames the crumb in place (republished outline, same anchor)", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbTexts()).toEqual(["Chapter One", "Section A"]));
    editorSessions.withView(activeTabId(), (view) => {
      view.dispatch({ changes: { from: 2, to: 13, insert: "Renamed Head" } });
    });
    await waitFor(() => expect(crumbTexts()[0]).toBe("Renamed Head"), { timeout: 2000 });
    expect(useOutline.getState().activeAnchorId).toBe("mdh-1");
  });

  it("closing the last tab leaves no crumb behind", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbs()).toHaveLength(2));
    const { runCommand } = await import("../src/app/commands");
    await runCommand("tab.close");
    await waitFor(() => expect(row()).toBeNull());
    expect(pathText()).toBe("未命名");
  });

  it("hiding the status bar removes the row with it (FR-ui-03 switch, no orphan)", async () => {
    await mount("deep.md");
    await scrollEditorTo(AT_A);
    await waitFor(() => expect(crumbs()).toHaveLength(2));
    useUi.setState({ statusbarVisible: false });
    await waitFor(() => expect(screen.queryByTestId("statusbar")).not.toBeInTheDocument());
    expect(row()).toBeNull();
    useUi.setState({ statusbarVisible: true });
    await waitFor(() => expect(crumbs()).toHaveLength(2));
  });
});
