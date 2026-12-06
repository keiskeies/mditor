/**
 * §5.4 gave the four context popups a keyboard and a focus contract; this gives them the other
 * half of what a popup owes the user — **it stays where it was opened**.
 *
 * Before it, the tree's right-click menu used the cursor as `left`/`top` with *neither* axis
 * constrained, the tab strip's clamped only its left edge (against a 220 that contradicts the
 * 210px minimum its own CSS declares), and both hung downwards from wherever the pointer
 * happened to be. Right-click the last rows of the tree in a short window and the menu's bottom
 * half — the half holding 「删除」, the least forgiving row in the shell — is off-screen with no
 * scrollbar to reach it. That is not cosmetic: a popup that opens past the edge of the window
 * takes its keyboard contract with it, because the rows the arrow walk can reach are only the
 * rows that exist on screen.
 *
 * The rule is the one every desktop shell uses, and it needs a decision the shells do not
 * document: **flip before it scrolls**. Scrolling the menu inside itself keeps the top rows
 * visible and pulls the row the user right-clicked *towards* the far end (Windows' own menus do
 * this); flipping keeps the anchored edge at the anchor and moves the overflow instead, which is
 * what a context menu is for — the row under the cursor is the one being aimed at. Scrolling is
 * the fallback for a popup taller than the space available in either direction, and when it does
 * happen the focused row stays visible by itself, because a focused element is scrolled into view
 * natively.
 *
 * A popup hung from a button gets a narrower version of that rule, because it has something to
 * fall back *onto*: an anchored menu only rises when it fits above, and otherwise keeps its top on
 * its trigger and scrolls in the room that is left. See `placeAnchoredPopup` for why flipping
 * unconditionally is the worse answer there.
 *
 * All coordinates are **viewport coordinates**, which is the space every popup this module
 * places is positioned in: `.ctxmenu` is `position: fixed`, and `.preview-more` was changed to
 * `fixed` for exactly this reason (it was `absolute` inside `.preview-pane__more`, whose
 * `position: relative` silently redefined `left: 0` as "the ⋯ wrapper's left edge" — a popup
 * placed in viewport numbers against a container-relative origin would sit one toolbar-and-tabbar
 * off target, and nothing would fail). The mobile 「⋯」 is not placed here: it hangs off
 * `.mob-toolbar`, which is `position: sticky; top: 0` and therefore pinned to the top of the
 * window, and `p1-popup-placement-contract` measures its rows against the window the app cannot be
 * resized below (3 overflow rows × 44px + the 56px bar = 188px against 360px) — the one popup in
 * the shell that cannot overflow.
 *
 * Nothing here listens to resize or scroll: a popup is mounted on an interaction, laid out in
 * the same commit and thrown away when it closes, so one measurement at the moment of opening
 * *is* its whole lifetime. A menu that does not re-place under a resize is what the native menus
 * this matches also do — and a press anywhere else already closes it.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/**
 * The gap a popup keeps from the window edge: one step of the 《01》 §5.1.3 spacing scale
 * (`4 / 6 / 8 / 10 / 12 / 16 / 20 / 24 / 32 / 40`), at the small end because this is a shadow
 * gap rather than a layout gap. `.ctxmenu` already draws `0 10px 28px` of shadow, and a popup
 * flush against the frame reads as clipped rather than as placed. `.mob-menu` already keeps 8px
 * per side through `max-width: calc(100vw - 16px)`; this is the tighter cousin of that decision,
 * not a new number.
 */
export const POPUP_EDGE_PX = 4;

/**
 * The width the horizontal clamp trusts when the element reports 0 — which is what an unstyled
 * box measures in a layout-less test environment, so this is not a theoretical fallback. It is
 * the smaller of the two CSS minimums (`.ctxmenu` 210px, `.mob-menu` 200px): clamping by a width
 * *narrower* than the box's real minimum can only ever move the popup too far left, never let it
 * overhang the edge, whereas the reverse would leave slack against the right.
 * `p1-popup-placement-contract` pins the pair against both stylesheets.
 */
export const POPUP_MIN_W_PX = 200;

/** The gap a popup hangs below the element that opened it. */
export const POPUP_HANG_PX = 2;

/** The viewport, the space every placement below is expressed in. */
export interface PopupViewport {
  width: number;
  height: number;
}

/** The popup's own border box, as the layout reports it. */
export interface PopupBox {
  width: number;
  height: number;
}

export interface PopupPlacement {
  /** Spread onto the popup. `left`/`top` always; a scroll box only when it had to scroll. */
  style: CSSProperties;
  /** `true` when the popup was raised above its anchor rather than hung below it. */
  flipped: boolean;
  /** `true` when neither direction fit, so the popup became its own scroll container. */
  scrolls: boolean;
}

/**
 * Place a popup whose top-left corner is the anchor — the cursor, for the two right-click menus.
 */
export function placeCursorPopup(
  box: PopupBox,
  anchor: { x: number; y: number },
  vp: PopupViewport,
): PopupPlacement {
  const w = Math.max(box.width, POPUP_MIN_W_PX);
  const h = box.height;
  const left = clamp(anchor.x, POPUP_EDGE_PX, Math.max(POPUP_EDGE_PX, vp.width - w - POPUP_EDGE_PX));
  const flipped = h > vp.height - anchor.y - POPUP_EDGE_PX;
  // Flipping puts the popup's *bottom* on the anchor, which is what keeps the row the user aimed
  // at under the cursor instead of at the popup's far end.
  return finalize(left, flipped ? anchor.y - h : anchor.y, h, vp, flipped);
}

/**
 * Place a popup hung from an element's box — the preview's 「⋯」. `below` is where the popup's
 * top naturally sits (`trigger.bottom + POPUP_HANG_PX`, which is what `.preview-more`'s
 * `top: calc(100% + 2px)` already says); `flipTop` is where its *bottom* goes when there is no
 * room below, the trigger's own top edge minus the same gap, so a raised menu leaves the trigger
 * the way it came.
 *
 * The horizontal clamp honours the alignment instead of re-deriving it: with room the popup keeps
 * the edge the design chose — right-aligned on the trigger's right edge — and only when it would
 * cross the edge gap does the *other* edge get pinned to the gap.
 *
 * The vertical rule is *narrower* than the cursor one, and deliberately so: an anchored popup
 * rises above its trigger **only when it fits there**. The 「⋯」 sits ~70px from the top of the
 * window, so the room above it is smaller than the room below at every window size the app allows
 * (a clean flip needs `flipTop − edge ≥ h`, which near the top it never is), and an unconditional
 * flip would shove the menu to the top edge, cover its own button and still leave the bottom of
 * the window empty. Hanging below and clamping instead keeps the menu's top at the button and its
 * last row on the floor — which is also what a native menubutton menu does when it is taller than
 * the room under it: it truncates, it does not jump to the other side.
 *
 * That is why this function does not hand the result to `finalize`: an anchored popup's top edge
 * is its **anchor**, and the shared clamp exists to save a *flipped* popup from running off the
 * top. Letting it bind here would slide an over-tall menu upward over the button it belongs to.
 * The room under the button is the scroll box instead, and the popup keeps `below` as its top.
 */
export function placeAnchoredPopup(
  box: PopupBox,
  opts: { below: number; popupRightAt: number; flipTop: number },
  vp: PopupViewport,
): PopupPlacement {
  const w = Math.max(box.width, POPUP_MIN_W_PX);
  const h = box.height;
  const desired = opts.popupRightAt;
  const left =
    desired - w < POPUP_EDGE_PX
      ? POPUP_EDGE_PX
      : Math.min(desired - w, Math.max(POPUP_EDGE_PX, vp.width - w - POPUP_EDGE_PX));
  const flipped = h > vp.height - opts.below - POPUP_EDGE_PX && h <= opts.flipTop - POPUP_EDGE_PX;
  if (flipped) return finalize(left, opts.flipTop - h, h, vp, true);
  const top = opts.below;
  const maxVisible = vp.height - POPUP_EDGE_PX - top;
  const scrolls = h > maxVisible;
  return {
    style: {
      left: `${left}px`,
      top: `${top}px`,
      ...(scrolls ? { maxHeight: `${maxVisible}px`, overflowY: "auto" as const } : {}),
    },
    flipped,
    scrolls,
  };
}

/**
 * The tail the cursor placement always runs through, and the anchored placement runs through when
 * it rises: stop a flipped popup from running off the *top*, and fall back to scrolling when
 * neither direction fits. The clamp is the last line, not the mechanism — by the time it binds, the
 * popup is taller than the space available in either direction, so it also becomes scrollable.
 */
function finalize(
  left: number,
  rawTop: number,
  h: number,
  vp: PopupViewport,
  flipped: boolean,
): PopupPlacement {
  const top = clamp(rawTop, POPUP_EDGE_PX, Math.max(POPUP_EDGE_PX, vp.height - h - POPUP_EDGE_PX));
  const scrolls = h > vp.height - POPUP_EDGE_PX * 2;
  return {
    style: {
      left: `${left}px`,
      top: `${top}px`,
      // Only a popup that genuinely has to scroll gets a scrollbar. On the others an
      // `overflow` of anything but `visible` would clip the focus ring of the first and last
      // row — the same reason `.tab:focus-visible` and `.menu__row:focus-visible` in app.css
      // use an inset ring instead of an outset one.
      ...(scrolls
        ? { maxHeight: `${vp.height - POPUP_EDGE_PX * 2}px`, overflowY: "auto" as const }
        : {}),
    },
    flipped,
    scrolls,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/**
 * Cursor-anchored popup: the tree's and the tab strip's right-click menus. `x`/`y` are the
 * right-click's viewport coordinates, kept as plain numbers rather than a closure so the
 * dependency list below stays meaningful — a right-click on a *different* row while a menu is
 * already open has to re-place it, and an inline `anchor()` closure would re-run the effect on
 * every render of the host panel instead of only when the point moves.
 */
export function useCursorPopupPosition(
  ref: RefObject<HTMLElement | null>,
  opts: { open: boolean; x: number; y: number },
): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    resetOnClose(setStyle, opts.open);
    measure(setStyle, ref.current, (box) =>
      placeCursorPopup(box, { x: opts.x, y: opts.y }, viewport()),
    );
  }, [opts.open, opts.x, opts.y, ref]);
  return style;
}

/**
 * Element-anchored popup: the preview's 「⋯」. The trigger's rect is read at layout time, so the
 * caller states no geometry of its own.
 *
 * `close` is required here and absent from the cursor hook because only this popup is tied to an
 * element that can move out from under it. A popup in viewport coordinates does not travel with
 * its trigger, so the first scroll of the bar that holds the 「⋯」 would leave the menu hanging
 * over the middle of the pane, pointing at nothing. Scroll-to-dismiss is what the desktop menus
 * this matches do, and it is cheaper and more honest than re-placing a menu the user is no longer
 * looking at: the scroll listener runs in the capture phase so a scroll of *any* inner container
 * reaches it, including the preview body and the bar's own horizontal overflow.
 */
export function useAnchoredPopupPosition(
  ref: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
  opts: { open: boolean; gap?: number; close(): void },
): CSSProperties | undefined {
  const gap = opts.gap ?? POPUP_HANG_PX;
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  const closeRef = useRef(opts.close);
  closeRef.current = opts.close;
  useLayoutEffect(() => {
    resetOnClose(setStyle, opts.open);
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    measure(setStyle, ref.current, (box) =>
      placeAnchoredPopup(
        box,
        { below: rect.bottom + gap, popupRightAt: rect.right, flipTop: rect.top - gap },
        viewport(),
      ),
    );
  }, [opts.open, gap, ref, triggerRef]);
  useLayoutEffect(() => {
    if (!opts.open) return;
    const onScroll = (e: Event) => {
      // A scroll *inside* the popup is the user reading it, not the page moving under it:
      // a popup tall enough to scroll (the only case `finalize` gives it an `overflow`) would
      // otherwise dismiss itself on the first wheel notch, which is the one case the scroll
      // box exists for.
      const target = e.target;
      if (target instanceof Node && ref.current?.contains(target)) return;
      closeRef.current();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [opts.open, ref]);
  return style;
}

function viewport(): PopupViewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

type SetStyle = (updater: (prev: CSSProperties | undefined) => CSSProperties | undefined) => void;

/**
 * Measure in `useLayoutEffect` — before paint, so a popup is never drawn in the wrong place and
 * nudged a frame later — and put the result in state.
 *
 * The style is `undefined` on the render that first opens the popup: the box does not exist yet,
 * and inventing a position for it is how a popup gets painted at `left: 0, top: 0`. React commits
 * the unpositioned tree, the layout effect measures it, the re-render positions it, and the
 * browser paints once.
 *
 * Two hooks call this with their own dependency lists rather than one shared hook taking a
 * `place` closure: a closure is new on every render, so a shared hook would re-measure the popup
 * on every render of its host panel — the tab bar re-renders on each dirty-flag change and the
 * preview pane on each scroll.
 */
function measure(
  setStyle: SetStyle,
  el: HTMLElement | null,
  place: (box: PopupBox) => PopupPlacement,
): void {
  if (!el) return;
  const next = place({ width: el.offsetWidth, height: el.offsetHeight });
  // Compare by value: the effect also runs when the anchor moves, and a fresh object for an
  // unchanged position would re-render the popup's whole row list for nothing.
  setStyle((prev) => (sameStyle(prev, next.style) ? prev : next.style));
}

/** Forget the last placement when the popup closes, so the next opening starts unpositioned. */
function resetOnClose(setStyle: SetStyle, open: boolean): void {
  if (open) return;
  setStyle((prev) => (prev === undefined ? prev : undefined));
}

function sameStyle(a: CSSProperties | undefined, b: CSSProperties): boolean {
  return a !== undefined && a.left === b.left && a.top === b.top && a.overflowY === b.overflowY;
}
