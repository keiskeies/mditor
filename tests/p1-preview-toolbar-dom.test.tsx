/**
 * F-05 渲染契约 — 预览工具条在三个宽度带里各自渲染什么。
 *
 * 《01》§3.2 F-05 的建议不是「把按钮做小一点」，而是「窄于 420px 时折叠为图标，窄于 320px
 * 收进 ⋯」—— 带位变化时*控件本身*会移动位置（标签进/出行、`0/21` 整块消失）。CSS 做不到
 * 把一个标签搬进另一个元素的弹层，所以这套断言只能在 DOM 层面证明；阈值算术与样式契约在
 * tests/p1-preview-toolbar-contract.test.ts。
 *
 * jsdom 没有排版：tests/setup.ts 装的 ResizeObserver 是空实现，`useElementWidth` 恒为 0
 * （= 未测量 = `wide`）。要驱动 icon / menu 带就得换一个「observe 时立刻回调」的假
 * observer，并把条子的 getBoundingClientRect 打桩 —— 单靠 rerender 不会重新测量，
 * 因为 `breakpoints.ts:166` 那个 effect 的 deps 是 `[ref]`。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within, act } from "@testing-library/react";

import { App, __resetSessionGate } from "../src/App";
import { setBridge } from "../src/bridge/index";
import { createWebBridge } from "../src/bridge/web";
import { useTabs, useMode, useUi, useOutline } from "../src/app/stores";
import { useSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { openFile } from "../src/fs/docs";
import { commands } from "../src/app/commands";
import { t } from "../src/i18n";
import { TOOLBAR_LABELS_MIN_PX, TOOLBAR_MENU_MAX_PX } from "../src/preview/previewToolbarLayout.js";

const DOC = "# Alpha\n\npara one\n\n- [ ] a\n- [x] b\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";

/** The no-op stub from tests/setup.ts, restored in afterEach. */
const StubRO = globalThis.ResizeObserver;

/** Push a new width into every live observer after mount (set by `fakeLayout`). */
let resizeBar: ((widthPx: number) => void) | null = null;

/**
 * Give the toolbar a measurable width.
 *
 * A browser fires the first ResizeObserver callback before paint, so an observer that
 * reports on `observe()` is closer to reality than the no-op stub — and it is the only
 * way to get a non-zero width here, since the measuring effect only runs on mount. The
 * stub is toolbar-specific: every other element keeps its real rect, so the minimap and
 * outline observers built in the same commit see their own boxes.
 */
function fakeLayout(initialWidthPx: number): void {
  let width = initialWidthPx;
  const live = new Map<object, () => void>();
  class LiveRO {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      const run = () => this.cb([{ target: el } as ResizeObserverEntry], this as unknown as ResizeObserver);
      live.set(el, run);
      run();
    }
    unobserve(el: Element) {
      live.delete(el);
    }
    disconnect() {
      live.clear();
    }
  }
  globalThis.ResizeObserver = LiveRO as unknown as typeof ResizeObserver;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
    if (this.getAttribute("data-testid") !== "preview-toolbar") return box;
    return { ...box, width, height: 32, right: width, bottom: 32 };
  });
  resizeBar = (widthPx: number) => {
    width = widthPx;
    for (const run of Array.from(live.values())) run();
  };
}

async function mountSplit(): Promise<void> {
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
  await openFile("/Root/alpha.md");
  await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
  fireEvent.click(screen.getByTestId("mode-split"));
  await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
}

beforeEach(() => {
  __resetSessionGate();
  setBridge(createWebBridge({ seed: { "alpha.md": DOC } }));
  localStorage.clear();
  useTabs.getState().closeAll();
  useMode.setState({ perDoc: {}, activeKey: null, mode: "source" });
  useSettings.getState().reset();
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS } });
  useOutline.getState().clear();
  useUi.setState({ quickPanel: null, menuOpen: null, toasts: [] });
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = StubRO;
  resizeBar = null;
  delete (globalThis as Record<string, unknown>).__mditor_lastCopy;
  vi.restoreAllMocks();
});

/** The counter text for a `done`/`total` pair, so the assertions stay locale-neutral. */
const renderedLabel = (done: number, total: number): string => t("preview.rendered", { done, total });

/* ------------------------------------------------------------------ */
/* wide band (jsdom's default: unmeasured ⇒ wide)                      */
/* ------------------------------------------------------------------ */

describe("F-05 wide band: labelled groups in a single 32px row", () => {
  it("publishes the band so CSS and tests read one source", async () => {
    await mountSplit();
    const bar = screen.getByTestId("preview-toolbar");
    expect(bar.getAttribute("data-band")).toBe("wide");
    expect(within(bar).getByTestId("preview-more").getAttribute("aria-expanded")).toBe("false");
  });

  it("renders the 《02》 artboard-3 row: 预览 · A− 100% A+ · switches", async () => {
    await mountSplit();
    const bar = within(screen.getByTestId("preview-toolbar"));
    expect(bar.getByTestId("preview-title").textContent).toBe(t("preview.pane"));
    expect(bar.getByTestId("preview-font-minus").textContent).toBe("A−");
    expect(bar.getByTestId("preview-font-plus").textContent).toBe("A+");
    expect(bar.getByTestId("preview-font-scale").textContent).toBe("100%");
    // Labels belong to this band; the switches drop them below 420px.
    expect(bar.getByTestId("preview-follow").textContent).toContain(t("preview.follow"));
    // 《01》's sketch writes the row as 「[✓] 跟随滚动  [ ] 居中」 — short word, full name
    // kept where it still fits: the tooltip.
    expect(bar.getByTestId("preview-narrow").textContent).toContain(t("preview.narrowShort"));
    expect(screen.getByTestId("preview-narrow").getAttribute("title")).toBe(t("preview.narrow"));
    // …and the groups are the named containers 《02》 lists, in reading order.
    const groups = Array.from(screen.getByTestId("preview-toolbar").querySelectorAll(".preview-pane__group"));
    expect(groups.map((g) => g.getAttribute("data-group"))).toEqual(["font", "switches"]);
  });

  it("labels the render counter instead of exposing a bare 0/21", async () => {
    await mountSplit();
    const stats = screen.getByTestId("preview-stats");
    const total = screen.getByTestId("preview-doc").querySelectorAll(".preview-block").length;
    expect(total).toBeGreaterThan(0);
    // A cache-hit pass reports `rendered: 0`, so the readout counts what is painted;
    // 「已渲染 0/N」 under a fully painted preview is the exe bug this replaces.
    await waitFor(() =>
      expect(stats.textContent).toBe(renderedLabel(total, total)),
    );
    const m = /(\d+)\/(\d+)/.exec(stats.textContent!);
    expect(Number(m![2])).toBe(total);
    // The compact form's tooltip is the labelled form, so the label survives the band.
    expect(stats.getAttribute("title")).toBe(renderedLabel(Number(m![1]), Number(m![2])));
  });

  it("gives each switch a tick box, so state is not colour alone (SC 1.4.1)", async () => {
    await mountSplit();
    const follow = screen.getByTestId("preview-follow");
    const narrow = screen.getByTestId("preview-narrow");
    expect(follow.querySelector(".preview-pane__box")).toBeTruthy();
    expect(narrow.querySelector(".preview-pane__box")).toBeTruthy();
    // 「开启」 used to be only `color: var(--accent)`, which is the single channel SC 1.4.1 bans.
    expect(follow.getAttribute("aria-pressed")).toBe(String(DEFAULT_SETTINGS.previewFollow));
    // F-06: 居中排版 defaults to on (《01》§5.2.2 「默认最大宽度 40em 居中」), so the pressed
    // state and the ticked box must both be right *at* the default, not only after a click.
    expect(narrow.getAttribute("aria-pressed")).toBe("true");
    expect(String(DEFAULT_SETTINGS.previewNarrow)).toBe("true");
    expect(narrow.className).toContain("is-on");

    const off = String(!DEFAULT_SETTINGS.previewNarrow);
    fireEvent.click(narrow);
    expect(screen.getByTestId("preview-narrow").getAttribute("aria-pressed")).toBe(off);
    expect(screen.getByTestId("preview-narrow").className).not.toContain("is-on");
    expect(useSettings.getState().settings.previewNarrow).toBe(!DEFAULT_SETTINGS.previewNarrow);
  });

  it("keeps 复制 HTML out of the row and inside ⋯ (no six groups in 32px)", async () => {
    await mountSplit();
    expect(screen.queryByTestId("preview-copy-html")).toBeNull();
    const more = screen.getByTestId("preview-more");
    // F-21: the trigger is the shared `dots` glyph, not the U+22EF character — a text
    // ellipsis renders from whatever font the platform happens to pick. The name moves
    // to `aria-label`, which is what §5.4 asks of an icon button (「aria-label+tooltip」).
    expect(more.querySelector("svg[data-glyph='dots']")).toBeTruthy();
    expect(more.getAttribute("aria-label")).toBe(t("preview.more"));
    expect(more.getAttribute("title")).toBe(t("preview.more"));
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // A dangling IDREF would announce a menu that is not in the tree.
    expect(more.getAttribute("aria-controls")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* the ⋯ popup                                                         */
/* ------------------------------------------------------------------ */

describe("F-05 ⋯ popup: rows, roles, and dismissal", () => {
  beforeEach(async () => {
    await mountSplit();
  });

  const openMenu = (): void => {
    fireEvent.click(screen.getByTestId("preview-more"));
  };

  it("opens a labelled menu holding 复制 HTML, 导出 HTML and 打印 / PDF", () => {
    openMenu();
    const menu = screen.getByTestId("preview-more-menu");
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("id")).toBe("preview-more-menu");
    expect(within(menu).getAllByRole("menuitem").map((r) => r.getAttribute("data-testid"))).toEqual([
      "preview-copy-html",
      "preview-export-html",
      "preview-print",
    ]);
    expect(screen.getByTestId("preview-more").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("preview-more").getAttribute("aria-controls")).toBe("preview-more-menu");
    // In the wide band the popup is not a copy of the bar; below 320px it becomes one.
    expect(within(menu).queryByTestId("preview-follow")).toBeNull();
  });

  it("copies the rendered HTML, toasts, and closes itself", async () => {
    openMenu();
    fireEvent.click(screen.getByTestId("preview-copy-html"));
    await waitFor(() =>
      expect(String((globalThis as Record<string, unknown>).__mditor_lastCopy ?? "")).toContain("<h1"),
    );
    expect(screen.getByTestId("toast-success")).toBeTruthy();
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();
  });

  it("closes on Escape, on a press outside it, and on a second ⋯ press", () => {
    openMenu();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();

    openMenu();
    fireEvent.mouseDown(screen.getByTestId("preview-doc"));
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();

    openMenu();
    fireEvent.mouseDown(screen.getByTestId("preview-more"));
    expect(screen.getByTestId("preview-more-menu")).toBeTruthy();
    fireEvent.click(screen.getByTestId("preview-more"));
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();
  });

  it("closes on a scroll, because a fixed popup does not travel with the bar", () => {
    // `.preview-more` is placed in viewport coordinates, so the first scroll of the pane would
    // otherwise leave the menu pointing at nothing. The listener is on the capture phase, which
    // is what lets an inner container's scroll — the bar's own sideways overflow, the doc body —
    // reach it without the component threading an `onScroll` through three elements.
    openMenu();
    // No `bubbles`: a real scroll event does not bubble, which is exactly why the hook listens
    // in the capture phase. Dispatching a bubbling one here would pass either way and prove
    // nothing about that choice.
    fireEvent.scroll(screen.getByTestId("preview-doc"));
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* the export row's availability                                       */
/* ------------------------------------------------------------------ */

describe("F-05 导出 HTML row follows the command's enabled()", () => {
  it("is marked unavailable for an untitled buffer (FR-nav-06)", async () => {
    // Its own mount: the row mirrors the *active* tab, so the untitled buffer has to be
    // the document the pane is showing (`enabled: () => active tab has a path`).
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    useTabs.getState().openUntitled();
    await waitFor(() => expect(screen.getByTestId("editor-input").querySelector(".cm-editor")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mode-split"));
    await waitFor(() => expect(screen.getByTestId("preview-toolbar")).toBeTruthy());
    // anti-vacuity: the row is only interesting if the command really is unavailable
    expect(commands.isEnabled("view.exportHtml")).toBe(false);
    fireEvent.click(screen.getByTestId("preview-more"));
    // 裁决 18 / FR-nav-03: the greyed 「导出 HTML」 explains *why* it is greyed, so it stays a
    // focus stop — `aria-disabled`, never the HTML attribute, exactly as the menu bar, the
    // tree's and the tab strip's popups mark theirs. `.disabled` would delete the row from
    // the walk this popup's own hook performs.
    const exportRow = screen.getByTestId("preview-export-html");
    expect(exportRow.getAttribute("aria-disabled")).toBe("true");
    expect((exportRow as HTMLButtonElement).disabled).toBe(false);
    expect(exportRow.getAttribute("tabindex")).toBe("-1");
    // …and 复制 HTML stays live: an untitled buffer still has markup worth copying.
    expect(screen.getByTestId("preview-copy-html").getAttribute("aria-disabled")).toBeNull();
    // …and so does 打印 / PDF: it writes no file, so it has no name to invent (F-18).
    expect(screen.getByTestId("preview-print").getAttribute("aria-disabled")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* icon band (narrower than 420px)                                     */
/* ------------------------------------------------------------------ */

describe("F-05 icon band (narrower than 420px)", () => {
  beforeEach(() => fakeLayout(TOOLBAR_LABELS_MIN_PX - 1));

  it("keeps the controls and drops the labels", async () => {
    await mountSplit();
    expect(screen.getByTestId("preview-toolbar").getAttribute("data-band")).toBe("icon");
    // 「折叠为图标」: the words leave, the tick box stays — so the row is still readable
    // without colour or text. Only the *labels* go, never the controls.
    expect(screen.getByTestId("preview-narrow").textContent).toBe("");
    expect(screen.getByTestId("preview-follow").textContent).toBe("");
    expect(screen.getByTestId("preview-narrow").querySelector(".preview-pane__box")).toBeTruthy();
    // …and the accessible name keeps the full word, which is all an icon row can offer.
    expect(screen.getByTestId("preview-follow").getAttribute("aria-label")).toBe(t("preview.follow"));
    expect(screen.getByTestId("preview-narrow").getAttribute("aria-label")).toBe(t("preview.narrow"));
    expect(screen.getByTestId("preview-narrow").getAttribute("title")).toBe(t("preview.narrow"));
    expect(screen.getByTestId("preview-title")).toBeTruthy();
    expect(screen.getByTestId("preview-font-scale")).toBeTruthy();
  });

  it("compresses the counter to n/N and keeps the labelled tooltip", async () => {
    await mountSplit();
    const stats = screen.getByTestId("preview-stats");
    expect(stats.textContent).toMatch(/^\d+\/\d+$/);
    const m = /(\d+)\/(\d+)/.exec(stats.textContent!)!;
    expect(stats.getAttribute("title")).toBe(renderedLabel(Number(m[1]), Number(m[2])));
  });
});

/* ------------------------------------------------------------------ */
/* menu band (narrower than 320px)                                     */
/* ------------------------------------------------------------------ */

describe("F-05 menu band (narrower than 320px)", () => {
  beforeEach(() => fakeLayout(TOOLBAR_MENU_MAX_PX - 1));

  it("moves every group into ⋯ and drops the counter from the row entirely", async () => {
    await mountSplit();
    const bar = screen.getByTestId("preview-toolbar");
    expect(bar.getAttribute("data-band")).toBe("menu");
    // 《02》: 「`0/21` 内部指标不再裸露」 — the readout leaves the row, not just its label.
    expect(screen.queryByTestId("preview-stats")).toBeNull();
    expect(screen.queryByTestId("preview-title")).toBeNull();
    expect(screen.queryByTestId("preview-font-minus")).toBeNull();
    expect(within(bar).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual([
      "preview-more",
    ]);

    fireEvent.click(screen.getByTestId("preview-more"));
    const menu = screen.getByTestId("preview-more-menu");
    // The row's whole content now lives in the popup, with full labels.
    expect(within(menu).getByTestId("preview-font-minus")).toBeTruthy();
    expect(within(menu).getByTestId("preview-follow").textContent).toContain(t("preview.follow"));
    expect(within(menu).getByTestId("preview-narrow").textContent).toContain(t("preview.narrow"));
    expect(within(menu).getByTestId("preview-copy-html")).toBeTruthy();
    expect(within(menu).getByTestId("preview-export-html")).toBeTruthy();
    expect(within(menu).getByTestId("preview-print")).toBeTruthy();
    // Same testids either way: the band moves controls, it does not change their API.
    fireEvent.click(within(menu).getByTestId("preview-font-plus"));
    await waitFor(() => expect(useSettings.getState().settings.previewFontScale).toBeCloseTo(1.1));
  });
});

/* ------------------------------------------------------------------ */
/* the band is a live measurement, not a mount-time guess              */
/* ------------------------------------------------------------------ */

describe("F-05 re-bands when the pane is resized", () => {
  it("restores the labels when a menu-band pane widens, and closes a stale popup", async () => {
    fakeLayout(TOOLBAR_MENU_MAX_PX - 1);
    await mountSplit();
    fireEvent.click(screen.getByTestId("preview-more"));
    expect(screen.getByTestId("preview-more-menu")).toBeTruthy();

    // The popup duplicates the row's controls in this band; widening puts them back in
    // the row, so an open popup would show the same commands twice.
    act(() => resizeBar!(TOOLBAR_LABELS_MIN_PX + 200));
    expect(screen.getByTestId("preview-toolbar").getAttribute("data-band")).toBe("wide");
    expect(screen.queryByTestId("preview-more-menu")).toBeNull();
    expect(screen.getByTestId("preview-follow").textContent).toContain(t("preview.follow"));
  });

  it("collapses a wide pane to icons as it narrows", async () => {
    fakeLayout(1000);
    await mountSplit();
    expect(screen.getByTestId("preview-toolbar").getAttribute("data-band")).toBe("wide");
    act(() => resizeBar!(TOOLBAR_LABELS_MIN_PX - 1));
    expect(screen.getByTestId("preview-toolbar").getAttribute("data-band")).toBe("icon");
    expect(screen.getByTestId("preview-follow").textContent).toBe("");
    // Still usable: the row kept its buttons, only the words left.
    fireEvent.click(screen.getByTestId("preview-follow"));
    expect(screen.getByTestId("preview-follow").getAttribute("aria-pressed")).toBe(
      String(!DEFAULT_SETTINGS.previewFollow),
    );
  });
});
