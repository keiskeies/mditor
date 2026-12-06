/**
 * FR-nav-01 / FR-nav-05: the single "jump to this heading" path.
 *
 * Both the sidebar outline and the Go-to-Heading picker must behave the same
 * way, and both must move *editor and preview* together — the preview half only
 * exists through the anchor event, because the preview pane is lazily mounted in
 * split/live and this module must not import it (§7.5 keeps the preview subtree
 * out of the startup chunk).
 */
import { useOutline, useTabs, useUi } from "./stores.js";
import { editorSessions } from "../editor/sessions.js";
import { requestGotoAnchor } from "../preview/syncheight.js";
import { OUTLINE_FOLLOW_JUMP_SUPPRESS_MS } from "../editor/md/outlineFollow.js";

export interface JumpTarget {
  line: number;
  anchorId: string;
}

/**
 * Move the caret (and viewport) to a heading's source line, scroll the preview
 * to its anchor when a preview is mounted, and mark it active in the outline.
 * Safe when no tab is open: it degrades to the preview-only half.
 *
 * FR-nav-01 (B60): the mark is opened as a *suppression window* as well. The
 * jump itself animates both scrollers, which fires real scroll events; if the
 * followers were allowed to answer them, the highlight would be torn off the
 * target ~80 ms after the user asked for it — and near the end of a document it
 * would settle on a different heading entirely, because the target line can
 * never reach the top edge when there is nothing below it to scroll.
 */
export function gotoHeadingItem(target: JumpTarget): void {
  const tabId = useTabs.getState().activeId;
  if (tabId) {
    editorSessions.withView(tabId, (view) => {
      const l = view.state.doc.line(Math.min(Math.max(1, target.line), view.state.doc.lines));
      view.dispatch({ selection: { anchor: l.from }, scrollIntoView: true });
      view.focus();
    });
  }
  requestGotoAnchor(target.anchorId);
  useOutline.getState().setActiveAnchor(target.anchorId, {
    now: Date.now(),
    ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
  });
  // a jump from the palette/menu must not leave the menu open over the result
  useUi.getState().setMenuOpen(null);
}
