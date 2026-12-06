/**
 * FR-file-09 compare (M9 slice 4): the side-by-side diff that the conflict bar's
 * "对比" button opens. Renders `diffLines(local, disk)` as two panes — the left
 * is the local (dirty) buffer the user could keep, the right is the on-disk
 * version an external program wrote. `add` rows highlight the right pane, `del`
 * rows highlight the left; `same` rows stay neutral so the eye can track the
 * unchanged context between the changes.
 *
 * Escape / backdrop / the close button all dismiss via `useUi.closeConflictDiff`.
 * The panel does NOT mutate the buffer or write the file — it is a read-only
 * view; the decision (重载 / 保留我的) still belongs to the conflict bar.
 */
import { useEffect } from "react";
import { useUi } from "../app/stores.js";
import { t } from "../i18n/index.js";
import { diffLines, diffChangeCount } from "../fs/diffLines.js";
import { Icon } from "./icons.js";

export function ConflictDiffPanel() {
  const d = useUi((s) => s.conflictDiff);
  const close = useUi((s) => s.closeConflictDiff);

  useEffect(() => {
    if (!d) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [d, close]);

  if (!d) return null;
  const rows = diffLines(d.local, d.disk);
  const changed = diffChangeCount(rows);
  const titleName = d.path ? d.path.split("/").pop() : t("conflict.compareUntitled");

  return (
    <div
      className="quickmask conflictdiff__mask"
      data-testid="conflict-diff"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="conflictdiff"
        role="dialog"
        aria-modal="true"
        aria-label={t("conflict.compareTitle", { name: titleName ?? "" })}
      >
        <div className="conflictdiff__title" data-testid="conflict-diff-title">
          {t("conflict.compareTitle", { name: titleName ?? "" })}
          <button
            type="button"
            className="conflictdiff__close"
            data-testid="conflict-diff-close"
            onClick={close}
            aria-label={t("dialog.cancel")}
            title={t("dialog.cancel")}
          >
            <Icon className="ico" kind="close" />
          </button>
        </div>

        {changed === 0 ? (
          <div className="conflictdiff__empty" data-testid="conflict-diff-empty">
            {t("conflict.compareEmpty")}
          </div>
        ) : (
          <div className="conflictdiff__body">
            <div className="conflictdiff__pane" data-testid="conflict-diff-local">
              <div className="conflictdiff__pane-head">{t("conflict.compareLocal")}</div>
              {rows.map((r, i) =>
                r.type === "del" ? (
                  <div key={i} className="conflictdiff__row conflictdiff__row--del" data-testid="conflict-diff-del">
                    {r.left}
                  </div>
                ) : (
                  <div key={i} className="conflictdiff__row">
                    {r.left}
                  </div>
                ),
              )}
            </div>
            <div className="conflictdiff__pane" data-testid="conflict-diff-disk">
              <div className="conflictdiff__pane-head">{t("conflict.compareDisk")}</div>
              {rows.map((r, i) =>
                r.type === "add" ? (
                  <div key={i} className="conflictdiff__row conflictdiff__row--add" data-testid="conflict-diff-add">
                    {r.right}
                  </div>
                ) : (
                  <div key={i} className="conflictdiff__row">
                    {r.right}
                  </div>
                ),
              )}
            </div>
          </div>
        )}

        <div className="conflictdiff__foot">
          {changed > 0 ? t("conflict.compareChanges", { n: String(changed) }) : ""}
        </div>
      </div>
    </div>
  );
}
