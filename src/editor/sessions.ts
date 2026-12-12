/**
 * Per-tab CodeMirror sessions. The *EditorState* survives tab switches and
 * view unmounts (so undo history, selection and unsaved text persist); only
 * the EditorView (DOM) is created/destroyed with the mounted panel.
 *
 * This is also the seam the save pipeline talks to (docs.ts).
 */
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { createState, applyMode, applyStyle, styleEffects, modeCompartment, modeExtensions, historyCompartment, docSurfaceCompartment, applyDocSurface } from "./kernel.js";
import { installImagePaste } from "./imagePaste.js";
import { applyLanguageSupport } from "./language.js";
import type { LiveOptions } from "./livePreview.js";
import type { KeymapStyleName } from "../app/keymapModel.js";
import type { ViewMode } from "../app/settings.js";
import type { Extension } from "@codemirror/state";

export interface AttachHandlers {
  onDocChanged(dirty: boolean): void;
  onCursor(line: number, col: number): void;
}

export interface Session {
  state: EditorState;
  view?: EditorView;
  savedDoc: string;
  handlers?: AttachHandlers;
  /** FR-ed-10: the capture-phase paste listener attached to `view`'s DOM */
  pasteDisposer?: () => void;
}

class EditorSessions {
  private map = new Map<string, Session>();

  has(id: string): boolean {
    return this.map.has(id);
  }

  get(id: string): Session | undefined {
    return this.map.get(id);
  }

  /** create the state for a tab (no-op if it already exists) */
  ensure(
    id: string,
    doc: string,
    opts: {
      mode: ViewMode;
      live?: LiveOptions;
      /** 「纯文本编辑」: Markdown verdict for `createState`'s doc surface. */
      isMarkdown?: boolean;
      wordWrap: boolean;
      fontSize: number;
      lineHeight: number;
      fontFamily?: string;
      lineNumbers: boolean;
      /** C-09: passed straight to createState (defaults to "sublime" there). */
      keymapStyle?: KeymapStyleName;
    },
  ): Session {
    let s = this.map.get(id);
    if (!s) {
      // The mirror listener must live in the *state* (EditorView ignores
      // `extensions` when a state is supplied), so state changes are observed
      // even after reconfiguration and across mounts.
      const onViewUpdate = (view: EditorView, info: { docChanged: boolean }): void => {
        const sess = this.map.get(id);
        if (!sess) return;
        sess.state = view.state;
        const h = sess.handlers;
        if (!h) return;
        if (info.docChanged) h.onDocChanged(view.state.doc.toString() !== sess.savedDoc);
        const sel = view.state.selection.main;
        const line = view.state.doc.lineAt(sel.head);
        h.onCursor(line.number, sel.head - line.from + 1);
      };
      s = { state: createState({ doc, ...opts, onViewUpdate }), savedDoc: doc };
      this.map.set(id, s);
    }
    return s;
  }

  attach(id: string, container: HTMLElement, h: AttachHandlers): EditorView | undefined {
    const s = this.map.get(id);
    if (!s) return undefined;
    s.handlers = h;
    const view = new EditorView({ state: s.state, parent: container });
    s.state = view.state;
    s.view = view;
    // FR-ed-10 (M9 slice 2): an image paste has no text, so CodeMirror's
    // clipboardInputFilter never sees it. The listener is capture-phase on the
    // editor's own DOM and is disposed with the view (a tab switch destroys it).
    s.pasteDisposer = installImagePaste(view, id);
    return view;
  }

  detach(id: string): void {
    const s = this.map.get(id);
    if (s?.view) {
      s.pasteDisposer?.();
      s.pasteDisposer = undefined;
      s.state = s.view.state; // absorb any pending state
      s.view.destroy();
      s.view = undefined;
      s.handlers = undefined;
    }
  }

  dispose(id: string): void {
    this.detach(id);
    this.map.delete(id);
  }

  /** drop every session (used by tests; also called on window teardown) */
  disposeAll(): void {
    for (const id of [...this.map.keys()]) this.dispose(id);
  }

  getText(id: string): string {
    return this.map.get(id)?.state.doc.toString() ?? "";
  }

  /**
   * replace whole document. Used when a buffer is seeded after state creation
   * or on an explicit reload. B37: `clearHistory: true` marks this as a
   * *document swap* (load / reload), not an edit — undo can then never wipe
   * the loaded buffer back to the empty seed. Callers that patch content
   * inside the same document (preview task toggle) leave history intact.
   *
   * Implementation note: `historyField` is a module singleton, so a
   * same-transaction compartment reconfigure would KEEP the old stack. The
   * field must actually leave the state (dispatch 1), the swap happens while
   * nothing records (dispatch 2), and a fresh empty history() returns
   * (dispatch 3).
   */
  replaceDoc(id: string, text: string, opts?: { clearHistory?: boolean }): void {
    const s = this.map.get(id);
    if (!s) return;
    const drop = historyCompartment.reconfigure([]);
    const readd = historyCompartment.reconfigure(history());
    if (s.view) {
      const view = s.view;
      if (opts?.clearHistory) view.dispatch({ effects: drop });
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: 0 },
      });
      if (opts?.clearHistory) view.dispatch({ effects: readd });
      s.state = view.state;
    } else {
      if (opts?.clearHistory) s.state = s.state.update({ effects: drop }).state;
      s.state = s.state
        .update({
          changes: { from: 0, to: s.state.doc.length, insert: text },
          selection: { anchor: 0 },
        })
        .state;
      if (opts?.clearHistory) s.state = s.state.update({ effects: readd }).state;
    }
    s.savedDoc = text;
    s.handlers?.onDocChanged(false);
  }

  markSaved(id: string): void {
    const s = this.map.get(id);
    if (s) s.savedDoc = s.state.doc.toString();
  }

  /**
   * The mirror of `markSaved` for a buffer that has never been written: an
   * untitled document's saved content is *nothing*, which is how a pristine one
   * is already modelled (`ensure(id, "")`). `replaceDoc` deliberately rebases
   * `savedDoc` onto the swapped-in text — right for a load, wrong for restoring
   * unsaved work, which is why the restore path rebases back to the empty
   * document instead of re-implementing the swap.
   */
  markUnsaved(id: string): void {
    const s = this.map.get(id);
    if (s) s.savedDoc = "";
  }

  isDirty(id: string): boolean {
    const s = this.map.get(id);
    return !!s && s.state.doc.toString() !== s.savedDoc;
  }

  applyMode(id: string, mode: ViewMode, live?: LiveOptions): void {
    const s = this.map.get(id);
    if (!s) return;
    if (s.view) applyMode(s.view, mode, live);
    else s.state = s.state.update({ effects: modeCompartment.reconfigure(modeExtensions(mode, live)) }).state;
  }

  /**
   * 「纯文本编辑」: kick the async native-language chunk load for `path`'s
   * doc in the background; the support reconfigures the doc-surface
   * compartment the moment it arrives (no buffer/selection/history touched).
   * Markdown paths and unknown extensions are no-ops (the md surface is
   * static; unknown = plain text). Called on attach.
   */
  applyLanguage(id: string, path: string | null | undefined): void {
    const s = this.map.get(id);
    if (!s) return;
    applyLanguageSupport(
      (support) => {
        const live = this.map.get(id);
        if (!live) return;
        const surface = support as Extension;
        if (live.view) applyDocSurface(live.view, surface);
        else live.state = live.state.update({ effects: docSurfaceCompartment.reconfigure(surface) }).state;
      },
      path,
    );
  }

  applyStyle(id: string, st: Parameters<typeof applyStyle>[1]): void {
    const s = this.map.get(id);
    if (!s) return;
    if (s.view) applyStyle(s.view, st);
    // detached tabs keep their style on the state so the next mount gets it
    else s.state = s.state.update({ effects: styleEffects(st) }).state;
  }

  /**
   * The main selection as [anchor, head], mounted or not (the state is always
   * current — `onViewUpdate` and every dispatch path absorb into it).
   */
  selection(id: string): [number, number] | null {
    const s = this.map.get(id);
    if (!s) return null;
    const r = s.state.selection.main;
    return [r.anchor, r.head];
  }

  /**
   * Move the caret whether or not a view is mounted (the same mount-or-state
   * split as `dispatchEffects`). A tab created moments before React mounts its
   * panel has a state and no view, and a restored caret must not depend on that
   * race — `withView` would silently return false and drop it.
   */
  setSelection(id: string, anchor: number, head: number): boolean {
    const s = this.map.get(id);
    if (!s) return false;
    if (s.view) {
      s.view.dispatch({ selection: { anchor, head } });
      s.state = s.view.state;
    } else {
      s.state = s.state.update({ selection: { anchor, head } }).state;
    }
    return true;
  }

  /** programmatic edit path used by palette/find/format commands */
  withView(id: string, fn: (v: EditorView) => void): boolean {
    const s = this.map.get(id);
    if (!s?.view) return false;
    fn(s.view);
    s.state = s.view.state;
    return true;
  }

  /**
   * Dispatch state effects whether or not a view is mounted. The find bar is
   * a global widget: a tab switch re-applies its query to the (possibly
   * detached) document *before* React attaches the new view, so the mount
   * itself already paints the right highlights.
   */
  dispatchEffects(id: string, effects: readonly StateEffect<unknown>[]): boolean {
    const s = this.map.get(id);
    if (!s) return false;
    if (s.view) {
      s.view.dispatch({ effects });
      s.state = s.view.state; // absorb immediately: callers re-read the field right after
    } else {
      s.state = s.state.update({ effects }).state;
    }
    return true;
  }

  /** every live tab id (find "close" clears every document's field) */
  ids(): string[] {
    return [...this.map.keys()];
  }

  /** reverse lookup (few tabs; used by the find-mirror listener) */
  tabIdForView(view: EditorView): string | null {
    for (const [id, s] of this.map) {
      if (s.view === view) return id;
    }
    return null;
  }
}

export const editorSessions = new EditorSessions();
