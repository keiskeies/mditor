/**
 * FR-file-08 dirty-buffer prompt: 保存 / 不保存 / 取消.
 *
 * Why this is a page panel and not a native dialog: `@tauri-apps/plugin-dialog@2`
 * exposes only `ask`/`confirm`/`message` to JS — two buttons — so the three
 * states the design doc asks for cannot be expressed natively. §5.3 lists
 * 「ConfirmDialog（bridge 原生优先，web 兜底）」; the 3-button requirement is the
 * stronger contract, so the self-drawn panel is primary and `bridge().confirm`
 * (see `src/fs/dirtyGuard.ts`) is the fallback when the panel is not mounted.
 *
 * Keyboard model matches the other overlays: Enter = the default (保存), Escape =
 * 取消, the backdrop click = 取消. Buttons carry the i18n keys `dialog.save`,
 * `dialog.discard`, `dialog.cancel` and are `data-testid`-addressed for the e2e
 * gate (FR-file-08 acceptance is "e2e").
 */
import { useEffect, useRef } from "react";
import { useUi } from "../app/stores.js";
import { t } from "../i18n/index.js";

export function DirtyDialog() {
  const ask = useUi((s) => s.dirtyAsk);
  const answer = useUi((s) => s.resolveDirtyAsk);
  const close = useUi((s) => s.closeDirtyAsk);
  const setAskDirty = useUi((s) => s.setAskDirty);
  const saveRef = useRef<HTMLButtonElement>(null);

  // publish ourselves as the answer channel while mounted (and only then)
  useEffect(() => {
    setAskDirty((message) => useUi.getState().openDirtyAsk(message));
    return () => setAskDirty(null);
  }, [setAskDirty]);

  useEffect(() => {
    if (!ask) return;
    // focus the default button so Enter accepts and Escape cancels without the
    // user reaching for the mouse
    const id = setTimeout(() => saveRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(id);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ask, close]);

  if (!ask) return null;
  return (
    <div
      className="quickmask dirtyask__mask"
      data-testid="dirty-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dirtyask" role="alertdialog" aria-modal="true" aria-label={t("dialog.unsavedTitle")}>
        <div className="dirtyask__title" data-testid="dirty-title">
          {t("dialog.unsavedTitle")}
        </div>
        <div className="dirtyask__msg">{ask.message}</div>
        <div className="dirtyask__btns">
          <button
            ref={saveRef}
            type="button"
            className="dirtyask__btn dirtyask__btn--go"
            data-testid="dirty-save"
            onClick={() => answer("save")}
          >
            {t("dialog.save")}
          </button>
          <button type="button" className="dirtyask__btn" data-testid="dirty-discard" onClick={() => answer("discard")}>
            {t("dialog.discard")}
          </button>
          <button type="button" className="dirtyask__btn dirtyask__btn--dim" data-testid="dirty-cancel" onClick={() => answer("cancel")}>
            {t("dialog.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
