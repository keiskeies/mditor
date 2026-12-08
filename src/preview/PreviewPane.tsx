/**
 * PreviewPane — the right half of Split mode (§6.3, FR-mode-07, FR-pv-01..06).
 *
 * Follow-scroll wiring note (B66 / v1.0.28): the live `EditorView` lives in
 * EditorArea's React state and is re-created (a brand-new `scrollDOM`) whenever
 * the tab switches or the pane remounts. The mount effect below binds SyncScroll
 * exactly once, so after a re-attach it would hold a detached `scrollDOM` and the
 * preview would silently stop following the editor. To keep follow alive we take
 * the `view` as a prop and re-bind through the `[view]`-keyed effect at the end of
 * this file: when the EditorView identity changes, SyncScroll is re-bound against
 * the *current* scroller and the remeasure listener is re-attached.
 *
 * Mounts the block container into the render pipeline, wires sync-scroll
 * against the active editor session, and owns the in-preview interactions:
 * task checkbox write-back through the editor undo stack, external links via
 * bridge.openExternal, in-doc anchor jumps, relative-file links, and outline
 * anchor jumps (§7.4.2). The toolbar carries the FR-mode-07 preview actions.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { bridge } from "../bridge/index.js";
import { useSettings } from "../app/settings.js";
import { useUi, useOutline } from "../app/stores.js";
import { commands, runCommand } from "../app/commands.js";
import { useElementWidth } from "../app/breakpoints.js";
import { editorSessions } from "../editor/sessions.js";
import { t, uiLangListeners } from "../i18n/index.js";
import { dirname, joinPath } from "../fs/pathUtil.js";
import { openFile, openFailureIsReported } from "../fs/docs.js";
import { Icon } from "../panels/icons.js";
import { usePopupMenu } from "../panels/popupMenu.js";
import { useAnchoredPopupPosition } from "../panels/popupPlacement.js";
import { OUTLINE_FOLLOW_JUMP_SUPPRESS_MS } from "../editor/md/outlineFollow.js";
import {
  previewPipeline,
  VIRTUAL_THRESHOLD_CHARS,
  type PipelineStats,
  type PreviewLabels,
  type VirtualWindow,
} from "./pipeline.js";
import { visibleLineWindow, viewportLines, windowNeedsUpdate } from "./visibleLines.js";
import { PREVIEW_STYLE } from "./previewLayout.js";
import { fontPercent, toolbarBand } from "./previewToolbarLayout.js";
import {
  SyncScroll,
  onGotoAnchor,
  offsetInScroll,
  type AnchorSource,
} from "./syncheight.js";
import { taskSourceLine, toggleTaskText } from "./tasks.js";
import { isExternalUrl } from "./images.js";
import { isUnsafeUrl } from "./safety.js";

export interface PreviewPaneProps {
  tabId: string;
  docPath: string | null;
  /** current document text (kept in sync by EditorArea) */
  text: string;
  /**
   * The live CodeMirror view for this tab. EditorArea keeps the view identity in
   * state and re-creates it (a new `scrollDOM`) on tab switch / pane remount, so
   * passing it lets this pane re-bind follow-scroll to the *current* scroller.
   * May be `null` during the brief window before the view mounts.
   */
  view?: EditorView | null;
}

// `previewOptionsFor` moved to `options.ts` so the export path (FR-pv-06) can
// share it without statically importing this component, which would defeat
// `preview/lazy.ts`'s dynamic import. Imported here for local use, re-exported
// so existing callers keep working.
import { previewOptionsFor } from "./options.js";
export { previewOptionsFor };

/** anchor ids are app-generated (`mdh-<n>`), but stay safe for hand-written ids */
function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(s)
    : s.replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c);
}

export function PreviewPane({ tabId, docPath, text, view }: PreviewPaneProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const syncRef = useRef<SyncScroll | null>(null);
  /**
   * B66 (v1.0.28): the mount effect builds `anchors` and `remeasure` against a
   * live view, but the view can be replaced (new scrollDOM) later. We hoist them
   * into refs so the `[view]`-keyed rebind effect (below) can re-apply the same
   * closures against the *current* view.
   */
  const anchorsRef = useRef<AnchorSource | null>(null);
  const remeasureRef = useRef<(() => void) | null>(null);
  const settings = useSettings((s) => s.settings);
  const patchSettings = useSettings((s) => s.patch);
  /**
   * R-17 / R-04: the preview core renders no localized string itself — labels are
   * injected through `PreviewOptions` (bundle rule: `preview` never imports the
   * dictionary into the pure render modules; this component already sits on the
   * i18n edge). `uiLangListeners` is the i18n module's own change-notification
   * set (`setLang` fires it), so a language switch bumps the tick, rebuilds the
   * label bag, gives `opts` a new identity, and the `[text, opts]` render effect
   * below re-runs the pipeline — whose label fingerprint in the cache key makes
   * every block "touched", repainting copy buttons and metadata summaries
   * without a reload.
   */
  const [langTick, setLangTick] = useState(0);
  useEffect(() => {
    const bump = (): void => setLangTick((n) => n + 1);
    uiLangListeners.add(bump);
    return () => {
      uiLangListeners.delete(bump);
    };
  }, []);
  const labels = useMemo<PreviewLabels>(
    () => ({
      copy: t("preview.copyCode"),
      copied: t("preview.copied"),
      metaSummary: t("preview.metaSummary"),
      metaEmpty: t("preview.metaEmpty"),
    }),
    // langTick is the language signal; `t` reads the live module-level lang.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [langTick],
  );
  const opts = useMemo(() => previewOptionsFor(settings, docPath, labels), [settings, docPath, labels]);

  const textRef = useRef(text);
  const optsRef = useRef(opts);
  textRef.current = text;
  optsRef.current = opts;
  const renderedKeyRef = useRef<string | null>(null);
  // `previewPipeline.stats` is a mutable singleton, so reading it during render
  // is permanently one pass stale: a freshly mounted Split pane showed "0/0"
  // under a fully painted preview (found in the exe). The toolbar counter is a
  // subscription instead, fed from the pass's own hook.
  const [passStats, setPassStats] = useState<PipelineStats>(() => previewPipeline.stats);

  // ---- toolbar collapse bands (F-05) ---------------------------------------
  const barRef = useRef<HTMLDivElement>(null);
  const barWidth = useElementWidth(barRef);
  const band = toolbarBand(barWidth);
  const [moreOpen, setMoreOpen] = useState(false);

  /**
   * The 「⋯」 popup shares the shell's one popup contract (`panels/popupMenu.ts`): focus
   * moves into the first row as it opens, ↑/↓ walk and clamp, Home/End jump to the ends,
   * Escape closes and hands focus back to the 「⋯」, Tab closes and leaves, and a press
   * anywhere else closes it. The pane used to carry its own three-line version of that —
   * Escape and click-away, no focus in, no focus back — which is the drift §5.4 exists to
   * stop.
   *
   * `popupPlacement.ts` puts the menu in the viewport rather than at whatever the CSS anchor
   * happens to produce. In the menu band this popup is the whole toolbar — 8 rows and 2
   * separators, about 250px at the 13px UI size — hung from a bar whose bottom edge sits at
   * ~95px, while the window's floor is 360px high (`tauri.conf.json`). That leaves ~260px below
   * the trigger, so the menu fits only while the font metrics give 28px rows; a face with a taller
   * `normal` line-height pushes it past the bottom edge, where it used to hang off the window with
   * no scrollbar. Now it clamps to the floor and becomes its own scroll box. It closes on scroll,
   * which replaces the released-overflow trick the popup used to need as a child of the bar's
   * `overflow-x: auto` row — as a `fixed` popup it is outside that box altogether.
   */
  const moreMenu = usePopupMenu<HTMLButtonElement>({
    open: moreOpen,
    close: () => setMoreOpen(false),
  });
  const moreMenuStyle = useAnchoredPopupPosition(moreMenu.ref, moreMenu.triggerRef, {
    open: moreOpen,
    close: () => setMoreOpen(false),
  });

  // Collapsing the bar invalidates the popup: the controls it duplicates are back
  // in the row, so an open menu would show rows that also sit next to it.
  useEffect(() => {
    if (band !== "menu") setMoreOpen(false);
  }, [band]);

  // ---- mount: container + sync scroll + anchor jumps -----------------------
  useEffect(() => {
    const body = bodyRef.current;
    const doc = docRef.current;
    if (!body || !doc) return;

    previewPipeline.attachRoot(doc, docPath ? dirname(docPath) : "");

    const sync = new SyncScroll({ follow: useSettings.getState().settings.previewFollow });
    syncRef.current = sync;
    const anchors: AnchorSource = {
      startLines: [],
      elementFor: (line: number) => doc.querySelector<HTMLElement>(`[data-start-line="${line}"]`),
    };
    // B66: expose to the [view]-keyed rebind effect so it can re-bind with the
    // same anchor/remeasure closures once the EditorView identity changes.
    anchorsRef.current = anchors;
    const bound = editorSessions.withView(tabId, (view) => {
      sync.bind(
        {
          editor: view.scrollDOM,
          preview: body,
          heightAtLine: (line: number) => {
            const n = Math.max(1, Math.min(line, view.state.doc.lines));
            return view.lineBlockAt(view.state.doc.line(n).from).top;
          },
          editorMax: () => view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight,
        },
        anchors,
      );
    });
    if (!bound) sync.unbind();

    // re-measure anchors after every patch pass
    const offHooks = previewPipeline.setHooks({
      onPatch: (st) => {
        setPassStats(st);
        const lines: number[] = [];
        for (const el of doc.querySelectorAll<HTMLElement>("[data-start-line]")) lines.push(Number(el.dataset.startLine));
        sync.refreshWith(lines);
        sync.setFollow(useSettings.getState().settings.previewFollow);
      },
    });

    const offGoto = onGotoAnchor(({ anchorId }) => {
      const el = doc.querySelector<HTMLElement>(`[id="${cssEscape(anchorId)}"]`);
      if (!el) return;
      const top = Math.max(0, offsetInScroll(body, el) - 8);
      sync.scrollToAnchor(top, body.scrollTop);
      markActiveHeading(doc, anchorId);
      // FR-nav-01 (B60): this half of a jump must open the same suppression
      // window the editor half does — the anchor scroll below animates this
      // scroller, and its trailing scroll event would otherwise re-pick.
      useOutline.getState().setActiveAnchor(anchorId, {
        now: Date.now(),
        ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
      });
    });

    // ---- virtual window (§6.3 / §7.5 「打开 10MB md ≤ 3000ms」) --------------
    // Without this the pipeline's windowed path is dead code and a >2MB document
    // renders every block. The *editor* viewport is authoritative: SyncScroll maps
    // scroll positions proportionally, so a window that lags by up to a screen of
    // preview scrolling shows spacer-grey rather than wrong content — and it
    // re-arms as soon as the editor (the follow driver) moves. `scroll` fires for
    // programmatic moves too, so anchor jumps re-arm it as well.
    // The hysteresis in windowNeedsUpdate caps re-renders at ~once per screen
    // scrolled; the pass itself goes through the debounce + frame budget.
    let win: VirtualWindow | null = null;
    const remeasure = (): void => {
      editorSessions.withView(tabId, (view) => {
        const vp = viewportLines(view);
        if (win && !windowNeedsUpdate(win, vp)) return;
        win = visibleLineWindow(view);
        previewPipeline.setVisibleWindow(win);
        // The window only takes effect on the next pass, and the pipeline applies
        // it only above the virtual threshold — below it a scroll must not kick a
        // render pass, or scrolling a mid-size doc would cost a full pass.
        if (textRef.current.length > VIRTUAL_THRESHOLD_CHARS) {
          previewPipeline.schedule(textRef.current, optsRef.current);
        }
      });
    };
    // B66: hoist for the [view]-keyed rebind effect (re-attaches on view swaps).
    remeasureRef.current = remeasure;
    // attached through the session so teardown uses the same view instance
    editorSessions.withView(tabId, (view) => {
      view.scrollDOM.addEventListener("scroll", remeasure, { passive: true });
    });
    remeasure();

    // first paint for this doc is immediate (mode just switched / tab switched)
    renderedKeyRef.current = tabId;
    previewPipeline.render(textRef.current, optsRef.current);

    return () => {
      offGoto();
      offHooks();
      editorSessions.withView(tabId, (view) => {
        view.scrollDOM.removeEventListener("scroll", remeasure);
      });
      sync.unbind();
      syncRef.current = null;
      previewPipeline.detachRoot();
      // the pane is a per-doc singleton consumer: a doc that never needed a window
      // must not inherit a stale one (m4-pipeline "clears the window")
      previewPipeline.setVisibleWindow(null);
      renderedKeyRef.current = null;
    };
  }, [tabId, docPath]);

  // ---- doc edits: debounced incremental render -----------------------------
  useEffect(() => {
    if (renderedKeyRef.current !== tabId) return; // the mount effect rendered it
    previewPipeline.schedule(text, opts);
  }, [tabId, text, opts]);

  // ---- follow toggle without rebinding ------------------------------------
  useEffect(() => {
    syncRef.current?.setFollow(settings.previewFollow);
  }, [settings.previewFollow]);

  // ---- re-bind follow-scroll when the live EditorView changes (B66) --------
  // EditorArea re-creates the view (a new `scrollDOM`) on tab switch / pane
  // remount, so the once-only mount bind would otherwise hold a detached
  // scroller and the preview would silently stop following. Re-bind here,
  // re-attaching the remeasure listener to the *current* view.
  useEffect(() => {
    const sync = syncRef.current;
    if (!sync || !view) return;
    const body = bodyRef.current;
    const anchors = anchorsRef.current;
    const remeasure = remeasureRef.current;
    if (!body || !anchors || !remeasure) return;

    const bound = editorSessions.withView(tabId, (v) => {
      sync.bind(
        {
          editor: v.scrollDOM,
          preview: body,
          heightAtLine: (line: number) => {
            const n = Math.max(1, Math.min(line, v.state.doc.lines));
            return v.lineBlockAt(v.state.doc.line(n).from).top;
          },
          editorMax: () => v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight,
        },
        anchors,
      );
    });
    if (!bound) {
      sync.unbind();
      return;
    }
    view.scrollDOM.addEventListener("scroll", remeasure, { passive: true });
    sync.setFollow(useSettings.getState().settings.previewFollow);

    return () => {
      view.scrollDOM.removeEventListener("scroll", remeasure);
      sync.unbind();
    };
  }, [view, tabId]);

  // ---- in-preview interactions (§6.3) --------------------------------------
  useEffect(() => {
    const doc = docRef.current;
    const body = bodyRef.current;
    if (!doc || !body) return;

    /**
     * Which task item does this click belong to? The checkbox itself is
     * non-interactive (safety.ts), so in a real browser the event arrives on the
     * list item; jsdom and any engine that does deliver it to the input are
     * covered by the first branch. Only the *innermost* item counts, so clicking
     * text of a nested sub-item can never toggle its parent task.
     */
    const findTaskCheckbox = (from: Element): HTMLInputElement | null => {
      const direct = from.closest<HTMLInputElement>("input[type=checkbox]");
      if (direct) return direct;
      const li = from.closest("li");
      if (!li) return null;
      const own = Array.from(li.children).find((c) => c.matches("input[type=checkbox]"));
      return (own as HTMLInputElement) ?? null;
    };

    /** the write-back itself: source line for this box, toggled on the undo stack */
    const toggleTaskCheckbox = (box: Element): void => {
      const block = box.closest<HTMLElement>("[data-start-line]");
      if (!block) return;
      const boxes = Array.from(block.querySelectorAll("input[type=checkbox]"));
      const idx = boxes.indexOf(box);
      const startLine = Number(block.dataset.startLine);
      const endLine = Number(block.dataset.endLine ?? startLine);
      const applied = editorSessions.withView(tabId, (view) => {
        const lines = view.state.doc.toJSON();
        const line = taskSourceLine(lines, startLine, endLine, idx);
        if (line === null) return;
        const next = toggleTaskText(lines[line - 1] ?? "");
        if (next === null) return;
        const l = view.state.doc.line(line);
        view.dispatch({ changes: { from: l.from, to: l.to, insert: next }, userEvent: "select.toggle-task" });
      });
      if (!applied) {
        // session not attached (e.g. live preview of a detached tab): edit state directly
        const lines = editorSessions.getText(tabId).split("\n");
        const line = taskSourceLine(lines, startLine, endLine, idx);
        if (line === null) return;
        const next = toggleTaskText(lines[line - 1] ?? "");
        if (next === null) return;
        const out = [...lines];
        out[line - 1] = next;
        editorSessions.replaceDoc(tabId, out.join("\n"));
      }
    };

    const onClick = (ev: MouseEvent): void => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;

      // code-block copy button (decorated by the pipeline)
      if (target.matches(".mditor-copy")) return; // its own handler already ran

      // 1) task item -> write back to the source through the undo stack.
      //
      // Two click shapes must work, because we cannot rely on either one alone:
      //   a) directly on the checkbox (an engine that delivers clicks to it),
      //   b) anywhere on the item row — which is what a *real* browser gives us,
      //      since the checkbox is non-interactive (safety.ts explains why the
      //      M4 exe smoke found the source doc unchanged when only (a) existed).
      // A link inside the item text is excluded here so (2) still opens it.
      if (!target.closest("a")) {
        const box = findTaskCheckbox(target);
        if (box) {
          ev.preventDefault();
          toggleTaskCheckbox(box);
          return;
        }
      }

      // 2) links: anchor jump / external browser / open relative file
      const a = target.closest("a");
      if (!a) return;
      const href = a.getAttribute("href") ?? "";
      if (!href) return;
      ev.preventDefault();
      if (isUnsafeUrl(href)) {
        useUi.getState().toast({ kind: "warn", msg: t("preview.linkBlocked") });
        return;
      }
      if (href.startsWith("#")) {
        const el = doc.querySelector<HTMLElement>(`[id="${cssEscape(href.slice(1))}"]`);
        if (el) {
          body.scrollTop = Math.max(0, offsetInScroll(body, el) - 8);
          markActiveHeading(doc, href.slice(1));
          // FR-nav-01 (B60): an in-text TOC link is a *deliberate* jump exactly
          // like a palette / outline one, so it both marks the target and holds
          // the followers off while the scroller settles on it.
          useOutline.getState().setActiveAnchor(href.slice(1), {
            now: Date.now(),
            ms: OUTLINE_FOLLOW_JUMP_SUPPRESS_MS,
          });
        }
        return;
      }
      if (isExternalUrl(href)) {
        void bridge()
          .openExternal(href)
          .catch(() => useUi.getState().toast({ kind: "error", msg: t("preview.linkFailed") }));
        return;
      }
      const base = docPath ? dirname(docPath) : "";
      const rel = href.replace(/^\.?\//, "").split("#")[0]!;
      if (base && rel) {
        void openFile(joinPath(base, rel)).then((r) => {
          // FR-file-03: a refused cap already told the user why (the tab limit), so
          // reporting it here as "file not found" would be both wrong and doubled.
          if (!r.ok && !openFailureIsReported(r.error))
            useUi.getState().toast({ kind: "warn", msg: t("preview.fileMissing", { name: rel }) });
        });
      } else {
        useUi.getState().toast({ kind: "warn", msg: t("preview.fileMissing", { name: href }) });
      }
    };

    // FR-nav-01 (B60): the preview is a *consumer* of the active heading, never a
    // second measurer. The editor is the single follow authority: SyncScroll keeps
    // the two surfaces at the same reading position (preview -> editor always,
    // editor -> preview when 预览跟随 is on), so the editor's exact CodeMirror
    // block geometry already describes what the preview is showing, and a second
    // follower measuring the mirrored scroller would answer every gesture twice —
    // with the coarser estimate arriving second and therefore winning. Subscribing
    // here is what §7.4.2 calls 单一真相: one writer, three readers.
    const markFromStore = (): void => markActiveHeading(doc, useOutline.getState().activeAnchorId);
    markFromStore();
    const offActive = useOutline.subscribe((s, prev) => {
      if (s.activeAnchorId !== prev.activeAnchorId) markFromStore();
    });

    // broken images -> alt placeholder (FR-pv-01)
    const onImgError = (ev: Event): void => {
      const img = ev.target as HTMLImageElement | null;
      if (!img || !img.classList.contains("mditor-img")) return;
      img.classList.add("mditor-img--broken");
      img.removeAttribute("src");
    };

    body.addEventListener("click", onClick);
    body.addEventListener("error", onImgError, true);
    return () => {
      body.removeEventListener("click", onClick);
      body.removeEventListener("error", onImgError, true);
      offActive();
    };
  }, [tabId, docPath]);

  const stepFont = (delta: number): void => {
    const cur = useSettings.getState().settings.previewFontScale;
    const next = Math.min(1.6, Math.max(0.7, Math.round((cur + delta) * 100) / 100));
    patchSettings({ previewFontScale: next });
  };

  const copyHtml = (): void => {
    const el = docRef.current;
    if (!el) return;
    void bridge()
      .copyText(el.innerHTML)
      .then(() => useUi.getState().toast({ kind: "success", msg: t("preview.htmlCopied") }));
  };

  /**
   * The three command rows. They wear the shell's `.menu__row`, which is what gives them the
   * same hover, the same greyed ink for an unavailable row and the same inset focus ring as
   * the tree's and the tab strip's popups — the four popups are one widget (see
   * `panels/popupMenu.ts`), so inventing a second set of row metrics here is the drift §5.4
   * exists to stop.
   *
   * Export and print follow their command's `enabled()` through `aria-disabled`, not the
   * HTML `disabled` attribute (裁决 18 / FR-nav-03): 「导出 HTML」 is greyed because the
   * buffer has no name yet, and that reason is the row's whole purpose — a row the keyboard
   * cannot stop on cannot explain itself. The click guard then keeps the menu open, because
   * dismissing a menu that just refused to act looks like a dropped press.
   */
  const copyRow = (
    <button
      key="copy"
      data-testid="preview-copy-html"
      className="menu__row"
      role="menuitem"
      tabIndex={-1}
      onClick={() => {
        setMoreOpen(false);
        copyHtml();
      }}
    >
      <span className="menu__label">
        <Icon className="ico menu__icon" kind="copy" />
        {t("preview.copyHtml")}
      </span>
    </button>
  );

  const exportRow = (
    <button
      key="export"
      data-testid="preview-export-html"
      className="menu__row"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={!commands.isEnabled("view.exportHtml") || undefined}
      onClick={() => {
        if (!commands.isEnabled("view.exportHtml")) return;
        setMoreOpen(false);
        void runCommand("view.exportHtml");
      }}
    >
      <span className="menu__label">
        <Icon className="ico menu__icon" kind="export" />
        {t("cmd.exportHtml")}
      </span>
    </button>
  );

  /**
   * F-18: 「打印 / PDF」 prints the *same* self-contained document 导出 HTML writes
   * (《00》 §7.4.10 rule 8), so the two rows can never disagree about what the
   * document looks like on paper. Unlike export it stays enabled for an untitled
   * buffer — printing writes nothing, so there is no filename to invent. 《01》 F-05
   * and 页面设计稿 artboard 3 both put it third in this popup, which is also why it
   * is absent from the menu bar (whose row census is frozen) and carries no chord
   * (裁决 41: 附录 A assigns no accelerator to a new command).
   */
  const printRow = (
    <button
      key="print"
      data-testid="preview-print"
      className="menu__row"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={!commands.isEnabled("view.printDoc") || undefined}
      onClick={() => {
        if (!commands.isEnabled("view.printDoc")) return;
        setMoreOpen(false);
        void runCommand("view.printDoc");
      }}
    >
      <span className="menu__label">
        <Icon className="ico menu__icon" kind="printer" />
        {t("preview.print")}
      </span>
    </button>
  );

  /**
   * One switch, drawn for the surface it is on.
   *
   * `name` is what the control is *called* (tooltip + accessible name when there is no
   * visible text), `text` is what it *shows*. 《01》's sketch and 页面设计稿 artboard 3 both
   * draw the row as 「[✓] 跟随滚动  [ ] 居中」, so the compact word is the label and the full
   * 「居中排版」 survives as the tooltip — dropping it from the row must not drop it from the
   * control.
   *
   * The two surfaces disagree about state for one reason: ARIA 1.2 lists `menuitem`,
   * `menuitemcheckbox`, `menuitemradio` and `group` as the Required Owned Elements of `menu`
   * and marks the role Children Presentational, so `aria-pressed` on a `button` inside a
   * `menu` is not what a screen reader is told — the checkbox's own `aria-checked` is. Both
   * surfaces keep the visible tick box (F-05's second channel for SC 1.4.1, 「开启」 having
   * been a colour change alone), and the popup borrows the shell's `.menu__row` so its
   * rows are the same 26px-tall, greyed-when-unavailable, inset-ring rows as the tree's and
   * the tab strip's. The box also borrows `.menu__icon`: it occupies the same gutter, so it
   * gets the same 8px rather than a second measurement of it.
   *
   * There is no `is-on` in the popup. In the bar it is what makes an enabled row read as
   * switched; in a menu every row is the same ink and the tick plus `aria-checked` carry the
   * state, which is also why the accent does not leak across a row that is one of four
   * choices rather than the only control on screen.
   */
  const switchRow = (
    id: "preview-follow" | "preview-narrow",
    name: string,
    text: string,
    on: boolean,
    toggle: () => void,
    withLabel: boolean,
    inMenu: boolean,
  ) =>
    inMenu ? (
      <button
        className="menu__row"
        data-testid={id}
        role="menuitemcheckbox"
        aria-checked={on}
        tabIndex={-1}
        title={name}
        onClick={() => {
          // A menu that stays open after its own command has run leaves a stale tick on
          // screen. The bar's switches obviously close nothing.
          setMoreOpen(false);
          toggle();
        }}
      >
        <span className="menu__label">
          <span className="preview-pane__box menu__icon" aria-hidden="true" />
          {text}
        </span>
      </button>
    ) : (
      <button
        data-testid={id}
        className={"preview-pane__switch" + (on ? " is-on" : "")}
        aria-pressed={on}
        title={name}
        aria-label={withLabel ? undefined : name}
        onClick={toggle}
      >
        <span className="preview-pane__box" aria-hidden="true" />
        {withLabel ? text : null}
      </button>
    );

  /**
   * The 字号步进 group, in the two shapes the band logic needs.
   *
   * In the 32px row it is a stepper: `A− 100% A+`, exactly 《02》's artboard 3. In the ⋯
   * popup the same three parts become three rows of a `role="menu"`, and each has to carry
   * a role, because ARIA 1.2 makes `group`, `menuitem`, `menuitemcheckbox` and
   * `menuitemradio` the *required owned elements* of `menu` and marks the role Children
   * Presentational — a bare `<span>` readout inside a popup is not exposed to assistive
   * technology at all, so keeping the plain span would silently cost a screen-reader user
   * the only place the current scale is written down.
   *
   * A `menuitem` has to *do* something, which is what decides the middle row: it is not the
   * number wearing a role, it is 「恢复 100%」 with the number in the row's right column —
   * the same shape VS Code's 「Reset Zoom」 and Firefox's zoom rows use. Without it,
   * unwinding four presses of `A−` means counting them, and the popup offers no other way
   * back. It stays enabled at 100% because the press is then a no-op, not a warning.
   *
   * `tabIndex={-1}` is the popup's, not the bar's: APG's focus alternative for a menu is
   * 「Each item in the menu has `tabindex` set to `-1`」 so that one Tab leaves the popup
   * instead of walking it, while the bar's controls stay ordinary tab stops.
   */
  const fontGroup = (inMenu: boolean) =>
    inMenu ? (
      <div className="preview-pane__group" data-group="font" role="group" aria-label={t("preview.fontGroup")}>
        <button
          className="menu__row"
          data-testid="preview-font-minus"
          role="menuitem"
          tabIndex={-1}
          onClick={() => stepFont(-0.1)}
        >
          {t("preview.fontMinus")}
        </button>
        <button
          className="menu__row"
          data-testid="preview-font-scale"
          role="menuitem"
          tabIndex={-1}
          onClick={() => patchSettings({ previewFontScale: 1 })}
        >
          {t("preview.fontReset")}
          <span className="menu__accel">{fontPercent(settings.previewFontScale)}%</span>
        </button>
        <button
          className="menu__row"
          data-testid="preview-font-plus"
          role="menuitem"
          tabIndex={-1}
          onClick={() => stepFont(0.1)}
        >
          {t("preview.fontPlus")}
        </button>
      </div>
    ) : (
      <div className="preview-pane__group" data-group="font">
        <button data-testid="preview-font-minus" title={t("preview.fontMinus")} onClick={() => stepFont(-0.1)}>
          A−
        </button>
        <span className="preview-pane__readout" data-testid="preview-font-scale">
          {fontPercent(settings.previewFontScale)}%
        </span>
        <button data-testid="preview-font-plus" title={t("preview.fontPlus")} onClick={() => stepFont(0.1)}>
          A+
        </button>
      </div>
    );

  /**
   * The 32px row draws 《01》's sketch literally — 「[✓] 跟随滚动  [ ] 居中」 — so 居中排版
   * is written short there and spelled out in its tooltip. The popup spells it out too:
   * a menu has room, and an unexplained abbreviation there would repeat what F-05
   * complains about.
   *
   * In the popup the two switches are `menuitemcheckbox`, which is what ARIA 1.2's owned
   * elements list offers for a toggle inside a `menu`; in the bar they are toggle buttons,
   * where `aria-pressed` is the right state. The visible tick box stays either way — it is
   * F-05's second channel for SC 1.4.1 and the popup's rows have room to show it next to a
   * full label. The group is a `role="group"` there, and needs its own name: `group` takes
   * no name from its contents, so an unlabelled one would leave 「跟随滚动」 and 「居中排版」
   * floating in the popup with nothing to say which pair they belong to.
   */
  const switchGroup = (inPopup: boolean) => {
    const withLabel = inPopup || band === "wide";
    const row = (
      id: "preview-follow" | "preview-narrow",
      name: string,
      short: string,
      on: boolean,
      toggle: () => void,
    ) => switchRow(id, name, inPopup ? name : short, on, toggle, withLabel, inPopup);
    return (
      <div
        className="preview-pane__group"
        data-group="switches"
        role={inPopup ? "group" : undefined}
        aria-label={inPopup ? t("preview.readingGroup") : undefined}
      >
        {row("preview-follow", t("preview.follow"), t("preview.follow"), settings.previewFollow, () =>
          patchSettings({ previewFollow: !settings.previewFollow }),
        )}
        {row("preview-narrow", t("preview.narrow"), t("preview.narrowShort"), settings.previewNarrow, () =>
          patchSettings({ previewNarrow: !settings.previewNarrow }),
        )}
      </div>
    );
  };

  return (
    <div className="preview-pane" data-testid="preview-pane" data-doc={docPath ?? ""} style={PREVIEW_STYLE}>
      <div
        className="preview-pane__bar"
        data-testid="preview-toolbar"
        data-band={band}
        ref={barRef}
      >
        {/* F-05 (§3.2): 32px bar in named groups — 字号步进 / 开关 / 更多. Which groups
            are *in* the row depends on the measured width (`previewToolbarLayout.ts`);
            below 320px everything but 「⋯」 moves into the popup, because a label cannot
            be relocated by CSS. */}
        {band !== "menu" ? (
          <span className="preview-pane__title" data-testid="preview-title">
            {t("preview.pane")}
          </span>
        ) : null}
        {band !== "menu" ? fontGroup(false) : null}
        {band !== "menu" ? switchGroup(false) : null}
        <span className="preview-pane__spacer" />
        {/* F-05: 「已渲染 3/3」 with a label and a unit instead of a bare `0/21`; the
            compact `3/3` is for the icon band, where the row has no width for a word
            (the tooltip always carries the labelled form). `rendered + cached` is what
            is on screen: a cache hit is already painted, so counting only `rendered`
            read 「已渲染 0/21」 under a fully painted preview. In the menu band the
            readout leaves the row entirely — 「0/21 不再裸露」 (页面设计稿 artboard 3). */}
        {band !== "menu" ? (
          <span
            className="preview-pane__stats"
            data-testid="preview-stats"
            title={t("preview.rendered", {
              done: passStats.rendered + passStats.cached,
              total: passStats.blocks,
            })}
          >
            {band === "wide"
              ? t("preview.rendered", {
                  done: passStats.rendered + passStats.cached,
                  total: passStats.blocks,
                })
              : `${passStats.rendered + passStats.cached}/${passStats.blocks}`}
          </span>
        ) : null}
        {/* The 「⋯」 and its popup. `triggerRef` tells the shared popup hook that a press
            inside the trigger is the toggle, not a click outside (see `popupMenu.ts`); the
            menu itself carries the hook's `ref`/`onKeyDown`, so this popup and the tree's,
            the tab strip's and the mobile one all open, walk and close the same way.
            `aria-label` names it in the same 「X 操作」 register as `ctx.treeMenu` and
            `ctx.tabMenu`, because `role="menu"` takes no name from its own contents. */}
        <div className="preview-pane__more">
          <button
            data-testid="preview-more"
            className="preview-pane__more-btn"
            aria-label={t("preview.more")}
            title={t("preview.more")}
            aria-expanded={moreOpen}
            aria-haspopup="menu"
            aria-controls={moreOpen ? "preview-more-menu" : undefined}
            ref={moreMenu.triggerRef}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <Icon className="ico" kind="dots" />
          </button>
          {moreOpen && (
            <div
              className="preview-more"
              id="preview-more-menu"
              data-testid="preview-more-menu"
              role="menu"
              aria-label={t("preview.menu")}
              ref={moreMenu.ref}
              style={moreMenuStyle}
              onKeyDown={moreMenu.onKeyDown}
            >
              {/* In the menu band the popup *is* the toolbar, so it keeps the bar's two
                  groups and the divider between them — there expressed as a 1px
                  `border-left`, here as the `separator` ARIA names for exactly this job
                  (「a static separator can be used to help visually divide two groups of
                  menu items in a menu」). The separator is also what keeps the bar's
                  `.preview-pane__group + .preview-pane__group` rule off: in a column that
                  border belongs on the other axis. */}
              {band === "menu" ? fontGroup(true) : null}
              {band === "menu" ? <div className="menu__sep" role="separator" /> : null}
              {band === "menu" ? switchGroup(true) : null}
              {band === "menu" ? <div className="menu__sep" role="separator" /> : null}
              {copyRow}
              {exportRow}
              {printRow}
            </div>
          )}
        </div>
      </div>
      <div className="preview-pane__body" ref={bodyRef} data-testid="preview-body">
        <div
          className={"preview-doc" + (settings.previewNarrow ? " preview-doc--narrow" : "")}
          ref={docRef}
          data-testid="preview-doc"
          style={{ ["--preview-font-scale" as string]: String(settings.previewFontScale) }}
        />
      </div>
    </div>
  );
}

/** highlight the heading currently considered active (FR-nav-01) */
export function markActiveHeading(doc: HTMLElement | null, anchorId: string | null): void {
  if (!doc) return;
  for (const el of doc.querySelectorAll(".mditor-h.is-active")) el.classList.remove("is-active");
  if (!anchorId) return;
  doc.querySelector(`.mditor-h[id="${cssEscape(anchorId)}"], [id="${cssEscape(anchorId)}"]`)?.classList.add("is-active");
}
