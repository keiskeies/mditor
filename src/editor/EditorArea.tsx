/**
 * Editor panel host (M2+): mounts the CodeMirror-6 view for the active tab and,
 * in Split mode, the preview pane next to it (§6.3: editor | divider (drag,
 * remembered ratio) | preview). Session state lives in editorSessions so tab
 * switches keep doc/selection/history; the CodeMirror element stays mounted
 * across mode switches so switching to split never rebuilds the editor.
 */
import { useEffect, useRef, useState, type ComponentType } from "react";
import type { EditorView } from "@codemirror/view";
import { useTabs, useMode, useEditorInfo, useUi, useOutline } from "../app/stores.js";
import { useSettings } from "../app/settings.js";
import { PaneErrorBoundary } from "../app/errorBoundary.js";
import { editorSessions } from "./sessions.js";
import { liveOptionsFor } from "./liveConfig.js";
import { Minimap } from "./Minimap.js";
import { MINIMAP_CHROME_PX } from "./minimapGeometry.js";
import { minimapVisible, useElementWidth, useViewportWidth } from "../app/breakpoints.js";
import { createEditorOutlineFollow, type OutlineFollowHandle } from "./outlineFollow.js";
import { bridge } from "../bridge/index.js";
import { measureDoc } from "../app/docLength.js";
import { useConflict } from "../fs/conflict.js";
import { reloadFromDisk as fsReloadFromDisk } from "../fs/docs.js";
import { scheduleDraftWrite } from "../fs/drafts.js";
import { t } from "../i18n/index.js";
import {
  publishOutline,
  publishOutlineNow,
  cancelOutlinePublish,
} from "./md/publishOutline.js";
import { loadPreviewPane, resetPreviewIfLoaded } from "../preview/lazy.js";
import type { PreviewPaneProps } from "../preview/PreviewPane.js";
import { FindBar } from "../panels/findBar.js";
import { ConflictDiffPanel } from "../panels/conflictDiff.js";

export function EditorArea() {
  const tab = useTabs((s) => s.tabs.find((t) => t.id === s.activeId) ?? null);
  const settings = useSettings((s) => s.settings);
  const mode = useMode((s) => s.mode);
  const setActiveDoc = useMode((s) => s.setActiveDoc);
  const setDirty = useTabs((s) => s.setDirty);
  const setCursor = useEditorInfo((s) => s.setCursor);
  const setLength = useEditorInfo((s) => s.setLength);
  const conflicts = useConflict((s) => s.list);
  const containerRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(0);
  const [docText, setDocText] = useState("");
  /**
   * FR-ed-08 (B59): the live view, kept in state because the minimap must be told
   * when a view is mounted / destroyed (a tab switch or a mode change remounts it).
   * It is not otherwise render-relevant, and nothing else may read it from here —
   * commands go through `editorSessions`.
   */
  const [view, setView] = useState<EditorView | null>(null);
  const [PaneComp, setPaneComp] = useState<ComponentType<PreviewPaneProps> | null>(null);
  const [paneChunkFailed, setPaneChunkFailed] = useState<string | null>(null);
  const tabId = tab?.id ?? null;

  // ensure a CM state exists for the active tab (reads disk if docs.openFile
  // didn't already seed it, e.g. tabs opened directly)
  useEffect(() => {
    if (!tab) return;
    let alive = true;
    const s = useSettings.getState().settings;
    const seed = () =>
      editorSessions.ensure(tab.id, "", {
        isMarkdown: useMode.getState().isMarkdownDoc(tab),
        mode: useMode.getState().modeFor(tab.path ?? tab.id),
        live: liveOptionsFor(tab.path ?? tab.id),
        wordWrap: s.wordWrap,
        fontSize: s.fontSize,
        lineHeight: s.lineHeight,
        fontFamily: s.fontFamily,
        lineNumbers: s.showLineNumbers,
        // C-09: the editor keymap style (sublime-only line chords) is part of the
        // kernel options from the very first mount.
        keymapStyle: s.keymapStyle,
      });
    if (!editorSessions.has(tab.id)) {
      if (tab.path) {
        void bridge()
          .readFile(tab.path)
          .then((r) => {
            if (!alive) return;
            // B37: seed the state with the file content itself — the load is
            // the *initial document*, not an undoable edit. (Seeding "" and
            // replaceDoc-ing afterwards let two Ctrl+Zs wipe the buffer.)
            editorSessions.ensure(tab.id, r.text, {
              isMarkdown: useMode.getState().isMarkdownDoc(tab),
              mode: useMode.getState().modeFor(tab.path ?? tab.id),
              live: liveOptionsFor(tab.path ?? tab.id),
              wordWrap: s.wordWrap,
              fontSize: s.fontSize,
              lineHeight: s.lineHeight,
              fontFamily: s.fontFamily,
              lineNumbers: s.showLineNumbers,
              keymapStyle: s.keymapStyle,
            });
            useTabs.getState().setSavedMtime(tab.id, r.mtimeMs); // FR-file-09 baseline
            setDocText(r.text);
            setReady((x) => x + 1);
          })
          .catch((e: Error) => {
            if (!alive) return;
            useUi.getState().toast({ kind: "error", msg: e.message });
            seed();
            setReady((x) => x + 1);
          });
      } else {
        seed();
        setDocText(editorSessions.getText(tab.id));
        setReady((x) => x + 1);
      }
    } else {
      setDocText(editorSessions.getText(tab.id));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, tab?.path]);

  // mount / unmount the DOM view for the active tab
  useEffect(() => {
    if (!tabId) return;
    setActiveDoc(tab?.path ?? tabId);
    const el = containerRef.current;
    if (!el || !editorSessions.has(tabId)) return;
    const cmView = editorSessions.attach(tabId, el, {
      onDocChanged: (dirty) => {
        setDirty(tabId, dirty);
        const text = editorSessions.getText(tabId);
        setDocText(text);
        setLength(measureDoc(text));
        // 《03》 R-01: the draft snapshot rides the *same* doc-change callback —
        // a second change listener would be a second source of truth for "the
        // buffer moved". The model itself filters to dirty untitled tabs, so for
        // a file tab this is one debounced no-op write at most.
        scheduleDraftWrite();
      },
      onCursor: (line, col) => setCursor(line, col),
    });
    if (cmView) {
      // 「纯文本编辑」: kick the async native-language chunk load for a
      // non-Markdown document (md and unknown-ext files are no-ops).
      editorSessions.applyLanguage(tabId, tab?.path);
      // The caret comes to a freshly mounted editor *unless* something else already
      // claimed it while the document was being read. The gap is real: `openFile` attaches
      // the view before `bridge().readFile()` resolves, so anything the user opened in
      // between — a right-click menu, most often — would have its focus taken a few
      // milliseconds later, leaving a popup on screen whose arrow keys go to the editor.
      // A click on a tab or a tree row must still end in the editor, so the exception is
      // deliberately narrow: only the menus §5.4 gives a keyboard to are left alone.
      const claimed = document.activeElement;
      if (!claimed?.closest?.('[role="menu"]')) cmView.focus();
      const head = cmView.state.selection.main.head;
      const line = cmView.state.doc.lineAt(head);
      setCursor(line.number, head - line.from + 1);
      setDocText(editorSessions.getText(tabId));
      setLength(measureDoc(editorSessions.getText(tabId)));
    }
    setView(cmView ?? null);
    return () => {
      editorSessions.detach(tabId);
      setView(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, ready]);

  // keep mode & style in sync with settings / mode store
  useEffect(() => {
    if (!tabId) return;
    editorSessions.applyMode(tabId, mode, liveOptionsFor(tab?.path ?? tabId));
    editorSessions.applyStyle(tabId, {
      wordWrap: settings.wordWrap,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      fontFamily: settings.fontFamily,
      lineNumbers: settings.showLineNumbers,
      // F-17: the two writing switches go to the editor as one style object so
      // `writingCompartment` is reconfigured once per change.
      writing: { focus: settings.focusMode, typewriter: settings.typewriterMode },
      // C-09: the editor keymap style follows `keymapStyle` through the same
      // style seam — switching 键位风格 reconfigures the line-keymap compartment
      // in the live view, with no remount.
      keymapStyle: settings.keymapStyle,
    });
  }, [tabId, ready, mode, tab?.path, settings.wordWrap, settings.fontSize, settings.lineHeight, settings.fontFamily, settings.showLineNumbers, settings.liveHideMarkers, settings.focusMode, settings.typewriterMode, settings.keymapStyle]);

  // no active tab -> drop preview state
  useEffect(() => {
    if (!tabId) resetPreviewIfLoaded();
  }, [tabId]);

  // FR-nav-01: the outline is available in every mode. In Split mode the render
  // pass owns it (it has the whole block stream); in Source / Live mode no
  // preview is mounted, so we publish straight from the block splitter — the
  // very same splitter the renderer uses, so anchor ids (`mdh-<n>`, document
  // order) are identical by construction (§7.4.2) and Source mode never pays
  // for markdown-it.
  useEffect(() => {
    if (!tabId) {
      cancelOutlinePublish();
      useOutline.getState().clear();
      return undefined;
    }
    if (mode !== "split") publishOutlineNow(editorSessions.getText(tabId));
    return () => {
      cancelOutlinePublish();
      // unmount because the last tab closed: the panel must not keep a dead doc
      if (!useTabs.getState().activeId) useOutline.getState().clear();
    };
  }, [tabId, mode]);

  // FR-nav-01 (B60): the sidebar's active heading follows the *editor* viewport.
  // Mounted on the view itself (the scroller's own events) rather than on the
  // doc/selection update listener, because the whole point is that scrolling does
  // not move the caret — and the minimap / divider drag / scrollbar all move the
  // viewport through paths that never touch CodeMirror's state at all.
  const followRef = useRef<OutlineFollowHandle | null>(null);
  useEffect(() => {
    if (!view) return undefined;
    const h = createEditorOutlineFollow(view);
    followRef.current = h;
    return () => {
      followRef.current = null;
      h.dispose();
    };
  }, [view, tabId]);

  // The outline is republished on every edit (debounced). A republish can rename
  // the heading at the top edge or delete it entirely, so the marker must be
  // re-derived from the viewport even though nothing scrolled — the follower's
  // gates still apply, so this never fights a jump or the preview's episode.
  const outlineItems = useOutline((s) => s.items);
  useEffect(() => {
    followRef.current?.tick();
  }, [outlineItems]);

  useEffect(() => {
    if (!tabId || mode === "split") return;
    publishOutline(docText);
  }, [docText, tabId, mode]);

  // split mode pulls in the preview chunk on demand (§7.5 bundle budget)
  useEffect(() => {
    if (mode !== "split" || PaneComp || paneChunkFailed) return;
    let alive = true;
    loadPreviewPane()
      .then((m) => {
        if (alive) setPaneComp(() => m.PreviewPane);
      })
      .catch((e: unknown) => {
        // a failed chunk must not take the split pane (or the app) down: the
        // editor keeps working and the status line tells the user why
        console.error("[mditor] preview chunk failed to load:", e);
        if (alive) setPaneChunkFailed(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [mode, PaneComp, paneChunkFailed]);

  /*
    §5.5.1 / F-03: 「缩略图由 JS 依据 settings.showMinimap && editorWidth >= 480
    决定，避免 CSS 与设置打架」.

    The column is a *sibling* of `.editor-area__cm`, so `paneWidth` is the text half
    without it — and in 源码/直出 the text half grows by `MINIMAP_CHROME_PX` the
    moment the column goes away. Comparing the raw measurement with 480 therefore
    oscillates: 570 without the column (mount) → 479 with it (unmount) → 570 again.
    So the threshold is evaluated on the width the text has *with the column
    mounted*, which is `paneWidth` plus the column exactly while the column is up:
    it then mounts at 480 and only lets go below 389, a stable band instead of a
    flip-flop. `minimapUp` is the committed render, so the correction matches the
    geometry the measurement was taken in. An unmeasured pane (0 — jsdom has no
    layout, and the first ResizeObserver pass has not run) is not evidence of
    narrowness, so `minimapVisible` treats it as "show".

    These hooks sit above the `if (!tab) return null` below on purpose: a hook after
    an early return is a different hook list per render, which React rejects.
  */
  const viewportWidth = useViewportWidth();
  const paneWidth = useElementWidth(containerRef);
  const [minimapUp, setMinimapUp] = useState(false);
  const editorWidth = paneWidth <= 0 ? 0 : paneWidth + (minimapUp ? MINIMAP_CHROME_PX : 0);
  // F-17: 专注模式 also drops the minimap (《00》 FR-ui-05 hides the chrome). An `&&`
  // here, not a patch of `showMinimap`: the user's own switch must survive the mode.
  const showMinimap = minimapVisible(settings.focusMode ? false : settings.showMinimap, viewportWidth, editorWidth);
  useEffect(() => setMinimapUp(showMinimap), [showMinimap]);

  if (!tab) return null;

  const conflict = conflicts.find((c) => c.tabId === tab.id);
  const split = mode === "split";
  const ratio = Math.min(0.8, Math.max(0.2, settings.splitRatio));

  // 《03》 R-15: same command the palette/menu now exposes — the banner's button is
  // an explicit answer to 「which version do you want」, so it may reload a dirty
  // buffer; the gated command path may not (see `reloadFromDisk` in fs/docs.ts).
  const reloadFromDisk = () => fsReloadFromDisk(tab.id);

  // FR-file-09 compare (M9 slice 4): read the disk version and hand both texts to
  // the diff panel. The local buffer is the live session text; the disk text is
  // whatever an external program wrote. On a read failure the panel stays closed
  // and a toast explains why, so the bar's other two actions still work.
  const compare = async () => {
    if (!tab.path) return;
    const local = editorSessions.getText(tab.id);
    try {
      const r = await bridge().readFile(tab.path);
      useUi.getState().openConflictDiff({
        tabId: tab.id,
        path: tab.path,
        local,
        disk: r.text,
      });
    } catch {
      useUi.getState().toast({ kind: "warn", msg: t("conflict.compareReadFailed", { name: tab.name }) });
    }
  };

  return (
    <div className={"editor-area editor-area--" + mode} data-testid="editor-area" data-mode={mode}>
      {conflict && (
        <div className="conflict-bar" data-testid="conflict-bar" role="alert">
          <span className="conflict-bar__msg">{t("conflict.external", { name: tab.name })}</span>
          {tab.path && (
            <button className="conflict-bar__btn" data-testid="conflict-reload" onClick={() => void reloadFromDisk()}>
              {t("conflict.reload")}
            </button>
          )}
          <button
            className="conflict-bar__btn"
            data-testid="conflict-keep"
            onClick={() => useConflict.getState().clear(tab.id)}
          >
            {t("conflict.keep")}
          </button>
          <button
            className="conflict-bar__btn conflict-bar__btn--dim"
            data-testid="conflict-compare"
            onClick={() => void compare()}
          >
            {t("conflict.compare")}
          </button>
        </div>
      )}
      <ConflictDiffPanel />
      <div className="editor-area__split" ref={splitRef} data-testid="editor-split">
        <div
          className="editor-area__pane"
          data-testid="editor-pane"
          // B65 (user report, 2026-10-27): the text half must not *grow*. It used to be
          // `flex: 1` over a 50% basis, and the preview half the same, so the basis sum
          // (50% + 50% + the 90px minimap + its 1px border + the 6px divider) was
          // larger than the host. Free space was therefore *negative* and flex took it
          // back proportionally from both halves — which moved the divider away from the
          // fraction the drag had just written, so the pointer and the divider drifted
          // apart. With grow 0 this pane is exactly `ratio * host`, the preview absorbs
          // the remainder, and the divider's left edge is `ratio * host` plus whatever
          // chrome sits between the two — the invariant the drag mapping below relies on,
          // and that mapping *measures* the chrome rather than assuming it.
          // `flex-shrink: 1` still lets the text half pay when the window is narrower
          // than the preview's min-width. The `flex` shorthand is written as one value
          // because that is the form the engine serialises back (m4-lazy asserts on it).
          //
          // F-14 moved this from the CodeMirror host onto the pane that wraps it, which is
          // why m4-lazy reads the style off `editor-pane`: the host is now inside, and it
          // is the pane that the ratio divides.
          style={split ? { flex: `0 1 ${ratio * 100}%` } : undefined}
        >
          {/* F-14: the find bar hangs from `.editor-area__pane`, not from `.editor-area`. It
              used to sit over the whole area, so in 双栏 `Ctrl+F` put it on top of the
              preview toolbar and the 「跟随滚动 / 居中排版 / 复制 HTML」 buttons became
              unreachable (图 10) — while the find it drives only ever affects the source.
              Inside the pane it means "8px from the pane top, 18px from the pane's right
              edge" in every mode: full width in 源码/直出, the left half in 双栏. It is a
              sibling of the CodeMirror host rather than a child, because the host is the
              half's whole box: an overlay inside it would be clipped by that box's
              `overflow: hidden` and would travel with editor scroll. */}
          <FindBar />
          <div className="editor-area__cm" ref={containerRef} data-testid="editor-input" />
        </div>
        {/* FR-ed-08 (B59): the minimap belongs to the *text* pane, so it sits at that
            pane's right edge — immediately after the editor and before the split
            divider. It never shrinks (§5.1 宽 90px), and the split ratio keeps its
            existing meaning: the preview's share of the host, unchanged by B59. */}
        {showMinimap ? <Minimap tabId={tab.id} view={view} docText={docText} /> : null}
        {split && PaneComp && (
          <>
            <div
              className="editor-area__divider"
              data-testid="split-divider"
              role="separator"
              aria-orientation="vertical"
              // B65 (user report, 2026-10-27): while dragging, the divider lagged a
              // band of empty space to the **right** of the pointer. Two causes:
              //
              // 1. *Mapping.* The old handler wrote
              //    `splitRatio = (clientX - hostLeft) / hostWidth`, i.e. it assumed the
              //    divider sits at that fraction of the split host. It does not — the
              //    host is shared out as `editor + minimap (90px + 1px border) + divider
              //    (6px) + preview`, so the divider's own left edge sits 91px further
              //    right than the position that fraction describes. Every move therefore
              //    re-placed the divider ~91px right of the cursor: a constant error that
              //    never closed, exactly as reported.
              // 2. *Distribution.* Both halves were `flex: 1` over a 50% basis, so the
              //    basis sum (50% + 50% + 91px + 6px) exceeded the host. Free space was
              //    *negative* and flex took it back proportionally from both halves, so
              //    the divider also drifted off the value the drag had just written, and
              //    tracked the pointer at roughly half speed. `.preview-pane` now takes
              //    the remainder and this pane no longer grows (see the style above),
              //    which is what makes `editor = ratio * hostWidth` actually hold.
              //
              // The handler now works out the ratio from *measured geometry*: at
              // pointer-down it records the host box, the divider box, the offset of the
              // pointer from the divider's own left edge, and the width of whatever sits
              // between the **editor's right edge** and the divider (the minimap column
              // when it is on, nothing when it is off — measured via the editor's own ref,
              // never hardcoded, so hiding the minimap or changing its §5.1 width cannot
              // skew the drag). Each move then asks "where must the divider's left edge be
              // to sit under the pointer, keeping the grab offset I started with", and
              // converts that into the editor's width. The divider therefore lands *under
              // the cursor* rather than a constant band away from it, in both directions,
              // and grabbing the 6px band off-centre behaves exactly like grabbing it
              // dead centre.
              //
              // Two rejected variants, recorded because both look right and are not: a
              // *delta* from the ratio stored at pointer-down, and a seed taken from the
              // divider's measured left edge. The second one re-bakes the 91px of chrome
              // straight back into `splitRatio`, because the divider's left edge is not
              // the editor's width — it is the editor's width *plus* that chrome. It
              // re-creates the reported bug in a new notation.
              //
              // One honest limit: while the preview's B64 min-width floor (or the
              // 0.2/0.8 clamp) is binding, the divider physically cannot follow further
              // in that direction — it saturates at the floor. It stays flush with the
              // pointer's requested side rather than drifting away from it, and resumes
              // tracking the instant there is room again.
              //
              // Pointer events rather than mouse events because the tablet breakpoint
              // (§5.5, 600–1023px) keeps the split side-by-side and is driven by touch,
              // which mouse listeners never see; `touch-action: none` on the divider is
              // what stops the panes from scrolling under the finger instead.
              onPointerDown={(e) => {
                e.preventDefault();
                const host = splitRef.current;
                if (!host) return;
                const hr = host.getBoundingClientRect();
                const dr = e.currentTarget.getBoundingClientRect();
                // A zero-width host would divide by zero and write NaN into a persisted
                // setting; a zero-width divider means this row is not laid out, so there
                // is no geometry to measure. Either way there is nothing to drag.
                if (!(hr.width > 0) || !(dr.width > 0)) return;
                const el = e.currentTarget;
                const pointerId = e.pointerId;
                try {
                  el.setPointerCapture?.(pointerId);
                } catch {
                  /* jsdom has no capture API; the window listeners carry the drag. */
                }
                // Chrome between the editor's right edge and the divider's left edge —
                // the minimap column (90px + 1px border) when it is on, nothing when it
                // is off. Measured from the DOM rather than added up from constants, so
                // hiding the minimap or changing its §5.1 width cannot skew the drag, and
                // no second copy of the number exists (ruling 19: one owner per number).
                const editor = containerRef.current;
                const chrome = editor ? dr.left - editor.getBoundingClientRect().right : 0;
                const grab = e.clientX - dr.left;
                const move = (ev: PointerEvent) => {
                  if (ev.pointerId !== pointerId) return;
                  const wantEditor = ev.clientX - grab - hr.left - chrome;
                  const r = wantEditor / hr.width;
                  useSettings.getState().patch({ splitRatio: Math.min(0.8, Math.max(0.2, r)) });
                };
                const up = (ev: PointerEvent) => {
                  if (ev.pointerId !== pointerId) return;
                  try {
                    if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
                  } catch {
                    /* the browser already released it */
                  }
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                  window.removeEventListener("pointercancel", up);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
                window.addEventListener("pointercancel", up);
              }}
            />
            {PaneComp ? (
              <PaneErrorBoundary
                label="Preview"
                title={t("preview.paneFailed")}
                retryLabel={t("common.retry")}
                resetKey={`${tab.id}|${docText.length}|${settings.enableRawHtml}|${settings.renderMath}`}
              >
                <PaneComp tabId={tab.id} docPath={tab.path} text={docText} view={view} />
              </PaneErrorBoundary>
            ) : paneChunkFailed ? (
              <div className="pane-error" data-testid="preview-chunk-failed" role="alert">
                <div className="pane-error__title">{t("preview.chunkFailed")}</div>
                <pre className="pane-error__detail">{paneChunkFailed}</pre>
                <button className="pane-error__retry" onClick={() => setPaneChunkFailed(null)} data-testid="preview-chunk-retry">
                  {t("common.retry")}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
