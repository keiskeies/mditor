import { useEffect, useRef } from "react";

/**
 * §5.4 「键盘五键 + aria 状态」 for the popups this app opens from a *context action* —
 * the tree's right-click menu, the tab strip's right-click menu, the preview toolbar's
 * 「⋯」 and the mobile toolbar's 「⋯」.
 *
 * These four are one widget: a single popup with no sibling menu strip to move sideways
 * to. Before this file they were four different behaviours — the tab popup dismissed on
 * Escape but never took focus, the tree popup had no keyboard path at all, the preview
 * popup left focus on its trigger — which is the drift §5.4 exists to stop. The menu bar
 * keeps its own handler in `menuBar.tsx`: it is a `menubar`, where ←/→ swap the open
 * submenu and six headings share one roving Tab stop. None of that transfers, and APG says
 * so outright — 「if the `menubar` were not present, e.g., the menus were opened from a
 * menubutton, Right Arrow would not do anything」.
 *
 * The clauses implemented here (APG «Menu and Menubar Pattern», fetched 2026-12-06):
 *
 *  - **Focus moves into the popup as it opens**, on its first row: 「authors are
 *    responsible for ensuring focus moves to an item inside of a `menu` when the `menu`
 *    opens」. A context action is no exception — note 3 only adds that Escape/Enter
 *    「may return focus to the invoking context」, which is the other half of this file.
 *  - **↑/↓ walk the rows and clamp**, Home/End for the two ends — the same non-wrapping
 *    choice already recorded and tested for the menu bar (「If arrow key wrapping is not
 *    supported, moves focus to the first item in the current `menu`」).
 *  - **←/→ stay unbound.** There is no sibling menu, and a key that silently does nothing
 *    is worse than one that was never taken over.
 *  - **Escape closes and hands focus back**; **Tab closes and leaves** (「move focus out of
 *    the `menu` … and close all menus」) instead of walking rows — which is also why the
 *    rows carry `tabIndex={-1}`: one Tab out, not one per row. A press outside the popup
 *    closes it the same way, because a popup with no backdrop has to treat the rest of the
 *    window as its dismiss surface.
 *  - **Unavailable rows are walked, not skipped** — `itemRows` in `menuBar.tsx` carries
 *    both precedents (APG twice, plus 裁决 18), and a *context* menu needs it more: its
 *    greyed 「重命名」 is greyed because nothing was selected, and that reason is the row's
 *    entire purpose.
 *
 * The row census is every `<button>` inside the container, in DOM order — every popup in
 * this app is a column of buttons, and the census deliberately includes `[aria-disabled]`
 * ones (the HTML `disabled` attribute is what this app stopped using, on purpose). It also
 * deliberately walks *into* a `role="group"`: the preview 「⋯」 holds its font stepper and
 * its two switches in groups in the narrowest band, and a control a keyboard cannot reach
 * is a worse defect than a walk with an odd rhythm. ARIA agrees — `group → menuitemcheckbox`
 * is one of the roles a `menu` is allowed to own, so the group is a label, not a boundary.
 * A popup that ever needs a non-button control has to widen this selector: one visible edit
 * here, rather than a row that quietly never receives focus.
 */
export interface PopupMenu<T extends HTMLElement = HTMLElement> {
  /** Attach to the element that carries `role="menu"`. */
  ref: React.RefObject<HTMLDivElement>;
  /**
   * Attach to the popup's persistent trigger — the 「⋯」 a preview or mobile menu opens from.
   * A press inside it must not count as "clicked outside": the trigger owns the open/close
   * toggle, so treating it as outside would make the second press close and immediately
   * reopen. A context menu has no persistent trigger and leaves this unattached.
   */
  triggerRef: React.RefObject<T>;
  /** Put on the menu element's `onKeyDown` (↑/↓/Home/End/Tab; Escape is handled globally). */
  onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void;
}

export function usePopupMenu<T extends HTMLElement = HTMLElement>(opts: {
  /** Whether the popup is in the tree right now. */
  open: boolean;
  /** Close it. The hook calls this for Escape, Tab and a press outside. */
  close(): void;
  /**
   * The element the popup was opened from. A function rather than a ref because the popup's
   * own rows can destroy it: the tab whose right-click menu is open is often the tab that
   * 「关闭标签」 closes. The hook calls it when the popup opens and keeps the node — see
   * `backRef` for why resolving at close time finds nothing. Omit it for a popup with a
   * persistent trigger: the element on `triggerRef` is then the owner, which is what both
   * 「⋯」 menus want and what the keyboard hand-back should return to.
   */
  owner?(): HTMLElement | null;
}): PopupMenu<T> {
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<T>(null);
  // Whether this popup ever held focus while it was open. The close effect needs it to
  // tell "the popup I focused was destroyed" from "the popup the user never focused into" —
  // an Escape that dismisses a menu nobody had focused into must not yank the caret out of
  // the editor.
  const hadFocus = useRef(false);
  // The hand-back target, resolved once when the popup opens. Resolving it at close time is
  // the trap this avoids: `owner` is a closure over the caller's state, and closing the
  // popup *is* that state changing — by the time the unmount effect runs, `ctx` is already
  // null in tabs.tsx and the query returns nothing, so focus falls to `<body>`. The tab is
  // still on screen at open time (the right-click that produced this popup happened on it),
  // which is the only moment the answer exists. `owner` stays a function so a popup whose
  // trigger is one of its rows' own victims — 「关闭标签」 closing the very tab this menu was
  // opened from — can still return a live node: the ref holds the element, and a
  // detached one simply fails `document.contains` below.
  const backRef = useRef<HTMLElement | null>(null);
  const ownerRef = useRef(opts.owner);
  ownerRef.current = opts.owner;
  const closeRef = useRef(opts.close);
  closeRef.current = opts.close;

  /** The rows the walk visits, in the order the popup draws them. */
  const rows = () => rowsOf(ref.current);

  useEffect(() => {
    const el = ref.current;
    if (!opts.open) return;
    // Resolve before the `el` guard below: the hand-back target exists as soon as the popup
    // is open, and an effect that bails on a missing container must not lose it.
    backRef.current = ownerRef.current?.() ?? triggerRef.current;
    if (!el) return;

    // focusin bubbles, so one listener on the container sees every row that takes focus —
    // by our own call below, or by a pointer press on a row.
    const onFocusIn = () => {
      hadFocus.current = true;
    };
    el.addEventListener("focusin", onFocusIn);

    // APG: the first item gets focus as the menu opens. An effect rather than a call in
    // the opening handler, because the rows do not exist until React has committed them.
    rows()[0]?.focus();

    // Escape lives here, not on the container: the popup's own Escape must work even when
    // focus has wandered (an alt-tab leaves `document.activeElement` on `<body>`), and the
    // capture phase is what lets a popup beat the editor's own Escape handlers to the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);

    // …and a press anywhere else closes it too: a popup with no backdrop of its own has to
    // treat the rest of the window as its dismiss surface, or it traps the bar. `mousedown`,
    // not `click`, so a drag that starts outside and ends inside cannot both dismiss the
    // menu and fire the row under the cursor.
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (el.contains(target) || triggerRef.current?.contains(target)) return;
      closeRef.current();
    };
    window.addEventListener("mousedown", onDown, true);

    return () => {
      el.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [opts.open]);

  // The return half of note 3: when the popup unmounts while it holds focus, focus falls
  // to `<body>` and the next Tab restarts at the top of the document. Hand it back to the
  // invoking context — unless something better already claimed it, which is how 「新建文件」
  // keeps its inline prompt focused instead of bouncing back to the tree.
  useEffect(() => {
    if (opts.open) return;
    release();
  }, [opts.open]);

  /**
   * Give focus back to the element the popup was opened from, if nothing better has it.
   *
   * Two callers, one rule. Escape and a press outside get here from the effect above, after
   * the popup has unmounted and focus has already fallen to `<body>`. Tab gets here
   * synchronously, from inside its own key handler, while the popup is still mounted and
   * focus is still on its row — the effect cannot serve that key because it waits for focus
   * to be lost, and Tab is still in flight. So "nothing better has it" has to include *a row
   * of the popup that is closing*: that focus has no future either.
   *
   * Reading `ref.current` is what keeps the two apart without a flag. On the unmount path
   * React has already cleared it, so a popup dismissed while the editor, a settings field or
   * the 「新建文件」 prompt held focus leaves that focus alone — a pointer user's Escape must
   * not pull the caret out of the document.
   */
  function release() {
    const wasFocused = hadFocus.current;
    hadFocus.current = false;
    if (!wasFocused) return;
    const live = document.activeElement;
    if (live && live !== document.body && !ref.current?.contains(live)) return;
    const target = backRef.current;
    backRef.current = null;
    if (target && document.contains(target)) target.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    const list = rows();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        // A key that arrives before focus is on a row (a press that did not focus, or an
        // event retargeted from a non-row child) starts the walk instead of being
        // swallowed by `at === -1`. Both directions enter at their own end, and the clamp
        // only applies to a walk that already knows where it is: `Math.min(-1, len - 1)`
        // is `-1` again, which hands `list[-1]` to `focus()` and silently drops the key.
        const next =
          e.key === "ArrowDown"
            ? at < 0
              ? 0
              : Math.min(at + 1, list.length - 1)
            : at < 0
              ? list.length - 1
              : Math.max(at - 1, 0);
        list[next]?.focus();
        break;
      }
      case "Home":
      case "End":
        e.preventDefault();
        list[e.key === "Home" ? 0 : list.length - 1]?.focus();
        break;
      case "Tab":
        // No preventDefault: APG's Tab *leaves*, so the browser keeps moving. Closing here
        // is what stops a menu a keyboard user has just walked away from from floating
        // over the shell; focusing the owner first is what makes "leave" continue *from
        // where the popup was opened* instead of from the top of the document. This key
        // cannot wait for the unmount effect like Escape and a press outside do: the effect
        // waits for focus to be lost, and Tab is still in flight.
        closeRef.current();
        release();
        break;
    }
  }

  return { ref, triggerRef, onKeyDown };
}

/** The row census the walk visits. */
function rowsOf(el: HTMLDivElement | null): HTMLElement[] {
  return Array.from(el?.querySelectorAll<HTMLElement>("button") ?? []);
}
