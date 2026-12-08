/**
 * FR-file-14: Quick Open (Ctrl+P). Same visual shell as the command palette,
 * backed by the workspace scan index in fs/quickOpen.ts.
 *
 * F-22 统一启动器 (《01》 §6.3): this box is the file half of one launcher. Typing
 * `>` hands the line to the command list (`>` is the only mode switch, so no chord
 * and no second panel are needed — 附录 A stays frozen); deleting it hands the line
 * back. The line itself travels through `useUi.launcherSeed`, which each side reads
 * exactly once: an empty seed means the panel was opened by its own chord, and must
 * open empty rather than resurrecting a dead query.
 *
 * The rows, keys and ARIA belong to `QuickPicker`; this file owns the index, the seed
 * and the `>` handoff — everything specific to *which files* are on offer.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useUi } from "../app/stores.js";
import { useWorkspace } from "../fs/docs.js";
import { useQuick, openQuickItem, searchItems } from "../fs/quickOpen.js";
import { t } from "../i18n/index.js";
import { displayPath } from "../fs/pathUtil.js";
import { QUICK_ROW_ID } from "./quickAria.js";
import { QuickPicker, type QuickPickerRow } from "./quickPicker.js";

/** The shared `.quick` shell plus the modifier that gives these rows their baseline flex. */
const CLASS = "quick quick--file";
const LIST_ID = "quick-open-list";

export function QuickOpen() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const rootPath = useWorkspace((s) => s.rootPath);
  const items = useQuick((s) => s.items);
  const loading = useQuick((s) => s.loading);
  const truncated = useQuick((s) => s.truncated);
  const [query, setQuery] = useState("");
  const loadedFor = useRef<{ root: string | null; rev: number } | null>(null);

  useEffect(() => {
    if (kind !== "file") return;
    // A seed means the palette handed this line back (the `>` was deleted); with no
    // seed this is a fresh Ctrl+P and the box must be empty.
    setQuery(useUi.getState().consumeLauncherSeed());
    const rev = useQuick.getState().scanRev;
    if (!loadedFor.current || loadedFor.current.root !== rootPath || loadedFor.current.rev !== rev) {
      loadedFor.current = { root: rootPath, rev };
      if (rootPath) void useQuick.getState().load(rootPath);
    }
  }, [kind, rootPath]);

  const results = useMemo(
    () => (rootPath ? searchItems(items, query, 40) : []),
    [rootPath, query, items],
  );

  if (kind !== "file") return null;

  const rows: QuickPickerRow[] = results.map((r) => ({
    key: r.item.abs,
    label: r.item.rel,
    indices: r.match.indices,
    secondary: displayPath(r.item.abs, 46),
    testid: `quick-open-row-${r.item.rel}`,
  }));

  return (
    <QuickPicker
      className={CLASS}
      rows={rows}
      query={query}
      onQueryChange={(v) => {
        // F-22: `>` is the launcher's mode switch — the line, prefix included, travels
        // to the command list so Backspace there can reverse the switch. Deliberately
        // key-driven, not an effect on the rendered value: a content-driven rule makes a
        // literal `>` query bounce forever.
        if (v.startsWith(">")) {
          useUi.getState().setLauncherSeed(v);
          setQuickPanel("cmd");
          return;
        }
        setQuery(v);
      }}
      onClose={() => setQuickPanel(null)}
      onPick={(row) => {
        const hit = results.find((r) => r.item.abs === row.key);
        setQuickPanel(null);
        if (hit) void openQuickItem(hit.item);
      }}
      placeholder={rootPath ? t("quick.filePlaceholder") : t("quick.fileHintRoot")}
      inputLabel={t("cmd.quickOpen")}
      listLabel={t("quick.results.file")}
      panelTestId="quick-open"
      inputTestId="quick-open-input"
      listId={LIST_ID}
      rowId={QUICK_ROW_ID.file}
      emptyTestId="quick-open-empty"
      empty={loading ? "…" : rootPath ? t("quick.fileEmpty") : t("quick.fileHintRoot")}
      disabled={!rootPath}
      footer={
        truncated && rows.length > 0 ? (
          <li className="quick__empty" role="presentation">
            {t("tree.truncated")}
          </li>
        ) : null
      }
    />
  );
}
