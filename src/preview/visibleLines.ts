/**
 * Visible-line window for the virtual preview (§6.3: 「大文档(>2MB)只渲染可见 ±2 屏块」).
 *
 * The editor viewport is the source of truth: in Split mode the two halves are
 * scroll-synced, so CodeMirror's viewport says which source lines the user can
 * actually see, and one window serves both scroll directions.
 *
 * Dependency-free on purpose — `ViewportMeasurer` lists only the members used, so
 * `EditorView` satisfies it structurally while tests can pass a literal. The
 * pipeline decides whether to honour the window (it applies it only above
 * VIRTUAL_THRESHOLD_CHARS), so callers can always set it.
 */
import type { VirtualWindow } from "./pipeline.js";

export interface ViewportMeasurer {
  readonly state: {
    readonly doc: {
      /** total line count */
      readonly lines: number;
      lineAt(pos: number): { readonly number: number };
    };
  };
  readonly viewport: { readonly from: number; readonly to: number };
  readonly scrollDOM: { readonly clientHeight: number };
  readonly defaultLineHeight: number;
}

/** screens of slack kept rendered above and below the viewport (§6.3: 2) */
export const VIRTUAL_SCREENS = 2;

export interface ViewportLines {
  first: number;
  last: number;
  /** source lines that fit in the visible height, rounded up */
  screensLines: number;
  lineHeightPx: number;
}

export function viewportLines(view: ViewportMeasurer): ViewportLines {
  const from = Math.min(view.viewport.from, view.viewport.to);
  const to = Math.max(view.viewport.from, view.viewport.to);
  const lineHeightPx = Math.max(1, view.defaultLineHeight);
  return {
    first: view.state.doc.lineAt(from).number,
    last: view.state.doc.lineAt(to).number,
    screensLines: Math.max(1, Math.ceil(view.scrollDOM.clientHeight / lineHeightPx)),
    lineHeightPx,
  };
}

export function visibleLineWindow(view: ViewportMeasurer, screens: number = VIRTUAL_SCREENS): VirtualWindow {
  const vp = viewportLines(view);
  const pad = vp.screensLines * Math.max(1, screens);
  const lines = Math.max(1, view.state.doc.lines);
  return {
    fromLine: Math.max(1, vp.first - pad),
    toLine: Math.min(lines, vp.last + pad),
    lineHeightPx: vp.lineHeightPx,
  };
}

/**
 * Should a pass be re-run for this viewport? `win` was built with `screens` screens
 * of slack, so scrolling within the outer half of that slack changes nothing worth
 * re-rendering: re-arming happens at most once per screen scrolled, which keeps a
 * 10 MB document from paying a full pass per wheel notch.
 */
export function windowNeedsUpdate(win: VirtualWindow, vp: ViewportLines, screens: number = VIRTUAL_SCREENS): boolean {
  const slack = Math.max(1, Math.floor((vp.screensLines * Math.max(1, screens)) / 2));
  return vp.first < win.fromLine + slack || vp.last > win.toLine - slack;
}
