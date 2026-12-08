/**
 * 《03》 R-08: the 「最近文件夹」 picker (文件 ▸ 打开最近文件夹…).
 *
 * The 文件 menu is a flat list — 「打开…」, 「打开最近文件」 and the rest are siblings — so
 * there is no submenu to hang a history in, and a native folder dialog cannot show what it
 * will open. This panel answers the question the menu item asks: *which folder*, named,
 * before anything happens. Picking a row is the same three calls as dropping that folder
 * onto the window (`openFolderWorkspace`), so no surface has a second, subtly different
 * notion of 「switch workspace」.
 *
 * Rows, keys and ARIA belong to `QuickPicker`; this file owns the data source and the
 * ranking. There is no debounce on the query: the store is capped at `RECENT_FOLDERS_MAX`
 * entries, so a keystroke filters ten strings — a timer would only make the list feel late.
 */
import { useEffect, useMemo, useState } from "react";
import { useUi } from "../app/stores.js";
import { useRecentDocs } from "../app/recents.js";
import { openFolderWorkspace } from "../fs/docs.js";
import { recentFolderHits } from "../fs/recentFolders.js";
import { basename, dirname, displayPath } from "../fs/pathUtil.js";
import { t } from "../i18n/index.js";
import { QUICK_ROW_ID } from "./quickAria.js";
import { QuickPicker, type QuickPickerRow } from "./quickPicker.js";

/**
 * The disambiguating column is the folder's parent, not the whole path: what two rows with
 * the same name differ on is the directory above them, and `dirname` drops the part the
 * primary label already prints. 46 characters is Quick Open's column width, so both panels
 * truncate a long path at the same point.
 */
const DIR_COL_MAX = 46;

export function QuickFolder() {
  const kind = useUi((s) => s.quickPanel);
  const setQuickPanel = useUi((s) => s.setQuickPanel);
  const folders = useRecentDocs((s) => s.folders);
  const [query, setQuery] = useState("");

  const open = kind === "folder";

  // The panel unmounts when it closes, so the query is cleared here rather than by a mount
  // effect: this component stays mounted for the whole session.
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const hits = useMemo(() => recentFolderHits(query, folders.map((f) => f.path)), [query, folders]);

  if (!open) return null;

  const rows: QuickPickerRow[] = hits.map((h) => ({
    key: h.path,
    label: basename(h.path),
    indices: h.indices,
    secondary: displayPath(dirname(h.path), DIR_COL_MAX),
    title: h.path,
    // Keyed by the path, not the name: two remembered folders sharing a basename is the
    // normal case (`C:\web\src` and `D:\game\src`), and a duplicated testid or id breaks
    // both the tests and `aria-activedescendant` resolution.
    testid: `quick-folder-item-${h.path}`,
  }));

  return (
    <QuickPicker
      className="quick quick--folder"
      rows={rows}
      query={query}
      onQueryChange={setQuery}
      onClose={() => setQuickPanel(null)}
      onPick={(row) => {
        // Close first: `openFolderWorkspace` awaits a dialog-free root swap, and on failure
        // an overlay that stays open reads as 「still working」 rather than 「nothing happened」.
        setQuickPanel(null);
        void openFolderWorkspace(row.key);
      }}
      placeholder={t("quick.folderPlaceholder")}
      inputLabel={t("cmd.openRecentFolder")}
      listLabel={t("quick.results.folder")}
      panelTestId="quick-folder"
      inputTestId="quick-folder-input"
      listId="quick-folder-list"
      rowId={QUICK_ROW_ID.folder}
      emptyTestId="quick-folder-empty"
      empty={folders.length ? t("quick.folderNoMatch") : t("quick.folderEmpty")}
    />
  );
}
