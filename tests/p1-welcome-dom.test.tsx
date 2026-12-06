/**
 * F-09 渲染契约 —— 空状态在真实 `<App/>` 里长什么样（《01》§3.3 F-09 / 《02》artboard 1）。
 *
 * 数字与判定函数在 `tests/p1-welcome-contract.test.ts`（`css:false`，只能读文本）。这里补的
 * 是只有真挂载才能证明的四件事：
 *
 *  1. **「一个名字只有一个控件」**。`sidebar-toggle` 同时是标签栏汉堡键、欢迎页的「显示侧栏」
 *     和开始卡的 ✕ —— F-09 每隐藏一条横条，就把开关搬到另一个面上。三种会话形态里任何时刻
 *     它都只能出现一次，否则辅助技术的名字解析和 `p0-aria` 的断言同时失效。
 *  2. **空会话不显示无用页签**（F-09 第 2 条），但「在文件里查找」这类显式请求仍能拿回页签条。
 *  3. **「最近」只有一份**（F-09 第 4 条）。两个面读同一个 `useRecentDocs`，改一次 store 两处
 *     一起变；真正打开一次文件也要落进这张表（写路径在 `fs/docs.ts`，不在组件里）。
 *  4. **快捷键提示真的印在 DOM 上**，拼写跟着平台走（§5.6「按平台格式化」）。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { useUi, useTabs, useMode } from "../src/app/stores";
import { useRecentDocs } from "../src/app/recents";
import { openFile, useWorkspace, __resetRecentCache, type RecentEntry } from "../src/fs/docs";
import { primeChordPlatform, getCachedChordPlatform } from "../src/app/chordPlatform";
import { WELCOME_WIDE_MIN_PX, relativeTime } from "../src/app/welcomeLayout";
import { BRAND_NAME } from "../src/app/brand";
import { t } from "../src/i18n";

const DOC = "# Alpha\n";
const HOUR = 3_600_000;

/**
 * A recording `ResizeObserver`. `tests/setup.ts` installs an inert stub, so the only
 * measurement `useElementWidth` ever makes is the one inside its effect; recording the
 * callback lets a test change the measured width and re-run that measurement. That is what
 * the `data-band` contract is about — the stylesheet folds on the attribute instead of
 * owning a second breakpoint, so the attribute has to be observable and correct.
 */
type Observer = { el: Element; cb: (entries: ResizeObserverEntry[]) => void };
let observers: Observer[] = [];
const realResizeObserver = globalThis.ResizeObserver;

function resizeTo(el: Element, width: number): void {
  el.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: width, bottom: 0, width, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const entry = { target: el } as unknown as ResizeObserverEntry;
  for (const o of observers.filter((x) => x.el === el)) o.cb([entry]);
}

beforeEach(() => {
  __resetSessionGate();
  observers = [];
  globalThis.ResizeObserver = class {
    private el: Element | null = null;
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      this.el = el;
      observers.push({ el, cb: this.cb as (entries: ResizeObserverEntry[]) => void });
    }
    unobserve() {
      observers = observers.filter((o) => o.el !== this.el);
    }
    disconnect() {
      this.unobserve();
    }
  } as unknown as typeof ResizeObserver;

  setBridge(
    createWebBridge({
      seed: { "alpha.md": DOC, "beta.md": DOC, "notes/old.md": DOC, "legacy.md": DOC, "skip.png": "x" },
    }),
  );
  localStorage.clear();
  __resetRecentCache();
  useRecentDocs.setState({ files: [], folders: [], loaded: false });
  useTabs.getState().closeAll();
  useWorkspace.getState().setRoot(null);
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useUi.setState({
    sidebarOpen: true,
    sidebarRevealed: null,
    sidebarTab: "files",
    quickPanel: null,
    menuOpen: null,
    toasts: [],
  });
  primeChordPlatform(null);
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = realResizeObserver;
  primeChordPlatform(null);
});

async function mount(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
}

/** Mount, then open a document — the session where the shell keeps its furniture. */
async function mountWithDoc(path = "/Root/alpha.md"): Promise<void> {
  await mount();
  await openFile(path);
  await waitFor(() => expect(screen.getByTestId("tabbar")).toBeTruthy());
}

/** Reveal the sidebar from the empty session and hand back the 开始 card. */
async function revealSidebar(): Promise<HTMLElement> {
  await mount();
  fireEvent.click(screen.getByTestId("sidebar-toggle"));
  await waitFor(() => expect(screen.getByTestId("sidebar-start")).toBeTruthy());
  return screen.getByTestId("sidebar");
}

const chip = (command: string): HTMLElement => document.querySelector(`.chord[data-command="${command}"]`) as HTMLElement;
const toggles = (): HTMLElement[] => screen.queryAllByTestId("sidebar-toggle");

/**
 * Seed 「最近」 *after* the boot read has settled. `wireRecentStore()` refreshes from
 * `recent.json` on mount, and that write arrives a microtask later — seeding before it
 * would be overwritten, and the failure would look like a rendering bug. `loaded` is the
 * store's own "the first read finished" flag, so waiting on it is not a magic tick count.
 */
async function seedRecents(items: readonly RecentEntry[]): Promise<void> {
  await waitFor(() => expect(useRecentDocs.getState().loaded).toBe(true));
  useRecentDocs.getState().setFiles(items);
}

/* ------------------------------------------------------------------ */
/* F-09 第 1 条：欢迎页占满主区，且只说一次状态                          */
/* ------------------------------------------------------------------ */

describe("F-09 the empty session gives the welcome page the window", () => {
  it("has no tab bar, no sidebar, and no second statement of the same state", async () => {
    await mount();
    expect(screen.getByTestId("welcome")).toBeTruthy();
    expect(screen.queryByTestId("tabbar")).toBeNull();
    expect(screen.queryByTestId("sidebar")).toBeNull();
    // F-09 现象：「侧栏、空白标签栏、居中欢迎卡三处同时出现」. With both strips gone the
    // 「还没有打开文件夹」 card cannot be on screen either — stating the empty session is the
    // welcome page's job alone. (The string was `sidebar.noRoot`; F-16 gave the sidebar tree's
    // empty state the same copy as the card, so the card's own title is the probe now.)
    expect(screen.queryByText(t("start.title"))).toBeNull();
  });

  it("accents the keyword instead of restating the product name", async () => {
    await mount();
    const page = screen.getByTestId("welcome");
    expect(page.textContent).toContain(BRAND_NAME);
    const h1 = within(page).getByRole("heading", { level: 1 });
    // 《02》 「标题 … 关键词使用 accent」 — the emphasised run is a real element, so the
    // stylesheet can recolour one word rather than the whole sentence.
    expect(h1.querySelector("em")!.textContent).toBe(t("welcome.headline.em"));
    expect(h1.textContent).toContain(t("welcome.headline.a"));
  });

  it("offers one primary action and two quiet ones, in the artboard's order", async () => {
    await mount();
    const btns = Array.from(screen.getByTestId("welcome-inner").querySelectorAll<HTMLElement>(".welcome__btn"));
    expect(btns.map((b) => b.getAttribute("data-testid"))).toEqual([
      "welcome-open-folder",
      "welcome-open-file",
      "welcome-new-file",
    ]);
    // 《02》 「主行动只剩 1 个：打开文件夹」 — the accent-filled button has to be the one
    // that starts a workspace, not one of three lookalikes.
    const primary = btns.filter((b) => b.classList.contains("welcome__btn--primary"));
    expect(primary.map((b) => b.getAttribute("data-testid"))).toEqual(["welcome-open-folder"]);
    expect(primary[0]!.textContent).toContain(t("welcome.openFolder"));
  });

  it("carries the drag hint and the three-mode explainer with their chords", async () => {
    await mount();
    expect(screen.getByTestId("welcome-drop").textContent).toContain(t("welcome.drop.strong"));
    for (const id of ["source", "split", "live"]) {
      const row = screen.getByTestId(`welcome-mode-${id}`);
      expect(row.querySelector(".welcome__mode-ico")).toBeTruthy();
      expect(row.textContent).toContain(t(`mode.${id}`));
      expect(row.querySelector(".chord__key")).toBeTruthy();
    }
    // Artboard 1's tip names both entry points, each with its own live chord.
    expect(chip("view.commandPalette").textContent).toBeTruthy();
    expect(chip("view.quickOpen").textContent).toBeTruthy();
  });

  it("draws every glyph at the shared 14px, the same box the file tree uses", async () => {
    await mount();
    // F-13 replaced the page's private icon with the shell-wide `Icon`; the size moved from
    // the call site into the component, so only a mount can show it survived the move.
    const icons = Array.from(screen.getByTestId("welcome").querySelectorAll<SVGElement>(".welcome__ico"));
    expect(icons.length).toBeGreaterThanOrEqual(7);
    expect(new Set(icons.map((s) => s.getAttribute("width")))).toEqual(new Set(["14"]));
    expect(new Set(icons.map((s) => s.getAttribute("height")))).toEqual(new Set(["14"]));
    // Stroked, decorative, one grid — the reason the emoji could never join the system.
    expect(new Set(icons.map((s) => s.getAttribute("viewBox")))).toEqual(new Set(["0 0 24 24"]));
    expect(icons.every((s) => s.hasAttribute("aria-hidden"))).toBe(true);
    // The mode rows keep their own glyph, so the card still reads as three different things.
    const glyphs = ["source", "split", "live"].map(
      (id) => screen.getByTestId(`welcome-mode-${id}`).querySelector(".welcome__mode-ico svg")?.getAttribute("data-glyph"),
    );
    expect(glyphs).toEqual(["code", "columns", "eye"]);
  });

  it("explains an empty 「最近」 instead of hiding it", async () => {
    await mount();
    // F-16: the state is the shared `EmptyState`, whose testid sits on the title alone, so
    // the two strings are read apart — the same reason the settings body does it.
    const title = screen.getByTestId("welcome-recent-empty");
    expect(title.textContent).toBe(t("welcome.recentEmpty.title"));
    expect(title.closest(".emptystate")?.textContent).toContain(t("welcome.recentEmpty.desc"));
    expect(screen.queryByTestId("welcome-recent")).toBeNull();
  });

  it("publishes its layout numbers as inline custom properties", async () => {
    await mount();
    const inner = screen.getByTestId("welcome-inner");
    // ruling 19: the component owns the number and publishes it, so the stylesheet's copy
    // is a fallback. Reading it back off `style` proves the publish step actually ran.
    expect(inner.style.getPropertyValue("--welcome-title-px")).toBe("35px");
    expect(inner.style.getPropertyValue("--welcome-btn-h")).toBe("38px");
    expect(inner.style.getPropertyValue("--welcome-recent-row-h")).toBe("34px");
  });

  it("folds to one column when the measured width drops below the band", async () => {
    await mount();
    const welcome = screen.getByTestId("welcome");
    const inner = screen.getByTestId("welcome-inner");
    // jsdom has no layout: an unmeasured panel keeps the two-column form rather than
    // collapsing content away before the first real measurement arrives.
    expect(inner.getAttribute("data-band")).toBe("wide");
    resizeTo(welcome, WELCOME_WIDE_MIN_PX - 1);
    await waitFor(() => expect(inner.getAttribute("data-band")).toBe("narrow"));
    resizeTo(welcome, WELCOME_WIDE_MIN_PX);
    await waitFor(() => expect(inner.getAttribute("data-band")).toBe("wide"));
  });
});

/* ------------------------------------------------------------------ */
/* 「显示侧栏」：一个名字始终只有一个控件                                */
/* ------------------------------------------------------------------ */

describe("F-09 the way back to the sidebar is unambiguous", () => {
  it("the welcome page owns it while both strips are gone", async () => {
    await mount();
    expect(toggles()).toHaveLength(1);
    const btn = toggles()[0]!;
    expect(btn.closest('[data-testid="welcome"]')).toBeTruthy();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe(t("cmd.toggleSidebar"));
    // 《02》 「按 Ctrl/⌘+B 仍可随时打开侧栏」 — the name is printed and so is the key.
    expect(btn.textContent).toContain(t("welcome.showSidebar"));
    expect(btn.textContent).toContain("Ctrl");
  });

  it("revealing the sidebar moves the control into the 开始 card, never duplicating it", async () => {
    await revealSidebar();
    const card = screen.getByTestId("sidebar-start");
    expect(within(card).getByTestId("sidebar-toggle")).toBeTruthy();
    expect(toggles()).toHaveLength(1);
    expect(within(card).getByTestId("sidebar-toggle").getAttribute("aria-expanded")).toBe("true");
    // …and closing it hands the control back to the welcome page.
    fireEvent.click(within(card).getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.queryByTestId("sidebar")).toBeNull());
    expect(toggles()).toHaveLength(1);
    expect(toggles()[0]!.closest('[data-testid="welcome"]')).toBeTruthy();
  });

  it("with a document open the tab bar keeps the only copy", async () => {
    await mountWithDoc("/Root/beta.md");
    expect(toggles()).toHaveLength(1);
    expect(toggles()[0]!.closest('[data-testid="tabbar"]')).toBeTruthy();
    expect(screen.queryByTestId("sidebar-start")).toBeNull();
  });

  it("the keyboard path reveals the card without rewriting the persisted preference", async () => {
    await mount();
    const before = useSettings.getState().settings.showSidebar;
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("sidebar-start")).toBeTruthy());
    // F-09's 「默认隐藏」 is per-session; 「显示侧栏」 must keep describing what the user
    // chose for a real workspace (FR-set-01 would otherwise lie about the next start).
    expect(useSettings.getState().settings.showSidebar).toBe(before);
  });
});

/* ------------------------------------------------------------------ */
/* F-09 第 2 条：开始卡里没有不能用的页签                                */
/* ------------------------------------------------------------------ */

describe("F-09 the 开始 card has no dead tabs", () => {
  it("replaces the whole 文件/大纲/搜索 strip", async () => {
    const bar = await revealSidebar();
    expect(within(bar).queryByRole("tablist")).toBeNull();
    for (const k of ["files", "outline", "search"]) expect(screen.queryByTestId(`sidebar-tab-${k}`)).toBeNull();
    // What is left is the state, the two direct paths, and the way back.
    expect(screen.getByTestId("sidebar-no-root").textContent).toBe(t("start.title"));
    expect(screen.getByTestId("start-open-folder")).toBeTruthy();
    expect(screen.getByTestId("start-open-file")).toBeTruthy();
    expect(screen.getByTestId("sidebar-start").textContent).toContain(t("start.desc.a"));
    expect(screen.getByTestId("start-open-folder").textContent).toContain("Ctrl");
  });

  it("an explicit request for a panel gets the strip back", async () => {
    await revealSidebar();
    useUi.getState().openSearchPanel();
    await waitFor(() => expect(screen.getByTestId("sidebar-tab-search")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-start")).toBeNull();
    // …and the card is what the *default* body looks like again.
    useUi.getState().setSidebarTab("files");
    await waitFor(() => expect(screen.getByTestId("sidebar-start")).toBeTruthy());
    expect(screen.queryByTestId("sidebar-tab-search")).toBeNull();
  });

  it("a session with a document keeps 大纲 reachable (《00》 FR-nav-01)", async () => {
    await mountWithDoc();
    fireEvent.click(screen.getByTestId("sidebar-tab-outline"));
    // The panel itself, not just the tab: F-09's card must not swallow the outline for a
    // session that has a document to outline.
    await waitFor(() =>
      expect(screen.queryByTestId("outline-list") ?? screen.queryByTestId("outline-empty")).toBeTruthy(),
    );
    expect(screen.queryByTestId("sidebar-start")).toBeNull();
    expect(screen.getByTestId("sidebar-tab-outline").getAttribute("aria-selected")).toBe("true");
  });
});

/* ------------------------------------------------------------------ */
/* F-09 第 4 条 + artboard 1：一份列表、一个时间列                       */
/* ------------------------------------------------------------------ */

describe("F-09 the recents list is one list", () => {
  it("both surfaces change from a single write", async () => {
    await revealSidebar();
    const at = Date.now() - 3 * HOUR;
    await seedRecents([{ path: "/Root/notes/old.md", t: at }, { path: "/Root/legacy.md" }]);
    const inWelcome = screen.getByTestId("welcome-recent-item-old.md");
    const inCard = screen.getByTestId("start-recent-item-old.md");
    expect(inWelcome.textContent).toContain("old.md");
    expect(inCard.textContent).toContain("old.md");
    // The 时间 column is one computation shared by both surfaces, not two formatters.
    const stamp = inWelcome.querySelector(".welcome__file-time")!.textContent!;
    expect(stamp.replace(/\s+/g, "")).toBe(inCard.querySelector(".welcome__file-time")!.textContent!.replace(/\s+/g, ""));
    expect(stamp.replace(/\s+/g, "")).toBe(relativeTime(at, Date.now()).replace(/\s+/g, ""));
    // The directory is printed too, so two `notes/old.md` from different roots stay tellable.
    expect(inWelcome.querySelector(".welcome__file-dir")!.textContent).toBe("/Root/notes");
  });

  it("legacy entries without a timestamp still open, just without the column", async () => {
    // `recent.json` written before F-09 held a bare path per entry.
    localStorage.setItem(
      "mditor:recent.json",
      JSON.stringify({ recentFiles: ["/Root/legacy.md", { path: "/Root/notes/old.md", t: Date.now() - 2 * HOUR }] }),
    );
    await mount();
    const legacy = await waitFor(() => screen.getByTestId("welcome-recent-item-legacy.md"));
    expect(legacy.querySelector(".welcome__file-time")).toBeNull();
    const stamped = screen.getByTestId("welcome-recent-item-old.md");
    expect(stamped.querySelector(".welcome__file-time")!.textContent).toBeTruthy();
  });

  it("opening a file lands in the list the next empty session shows", async () => {
    // The write path, not the store seam: `fs/docs.ts` owns every open, the surfaces read.
    await mountWithDoc("/Root/beta.md");
    useTabs.getState().closeAll();
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    await waitFor(() => expect(screen.getByTestId("start-recent-item-beta.md")).toBeTruthy());
    expect(screen.getByTestId("welcome-recent-item-beta.md")).toBeTruthy();
  });

  it("clicking a row reopens that file and ends the empty state", async () => {
    await mount();
    await seedRecents([{ path: "/Root/notes/old.md", t: Date.now() }]);
    fireEvent.click(screen.getByTestId("welcome-recent-item-old.md"));
    await waitFor(() => expect(screen.getByTestId("editor-input")).toBeTruthy());
    expect(useTabs.getState().tabs.map((x) => x.path)).toEqual(["/Root/notes/old.md"]);
    expect(screen.queryByTestId("welcome")).toBeNull();
    expect(screen.getByTestId("tabbar")).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* §5.6：印出来的快捷键是本平台当前绑定的那一个                          */
/* ------------------------------------------------------------------ */

describe("F-09 the printed chords are the live ones for this platform", () => {
  it("prints Ctrl-style chips and stamps the platform", async () => {
    await mount();
    const c = chip("file.openFolder");
    expect(c.getAttribute("data-platform")).toBe(getCachedChordPlatform());
    expect(c.getAttribute("aria-label")).toBe("Ctrl + Shift + O");
    expect(Array.from(c.querySelectorAll(".chord__key")).map((k) => k.textContent)).toEqual(["Ctrl", "Shift", "O"]);
    expect(chip("view.toggleSidebar").getAttribute("aria-label")).toBe("Ctrl + B");
  });

  it("a mac host gets the glyph cluster instead", async () => {
    // `primeChordPlatform` is the cache the shell fills from `bridge().appInfo()` at boot.
    primeChordPlatform("macos");
    await mount();
    expect(chip("file.openFolder").getAttribute("data-platform")).toBe("macos");
    expect(chip("file.openFolder").textContent).toBe("⌘⇧O");
    expect(chip("view.modeSource").textContent).toBe("⌥⌘1");
  });
});
