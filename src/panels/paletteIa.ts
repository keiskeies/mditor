/**
 * F-20 (《01》 §5.4 「命令面板增强」): which category a command belongs to.
 *
 * The groups are the six menu categories the spec names (文件 / 编辑 / 查找 / 视图 /
 * 转到 / 帮助), and they are read out of `MENUS` rather than written a second time:
 * a command that moves between menus in the bar must move in the palette too, and a
 * hand-copied list is how the two drift apart (技术债 6 is exactly this bug for
 * accelerator strings).
 *
 * Six commands have no menu row at all (`search.run`, `search.cancel`, `tab.next`,
 * `tab.prev`, `view.exportHtml`, `view.printDoc` — the set
 * `tests/m12-functional-sweep.test.tsx` already treats as palette-only), so they get
 * an explicit category, and anything
 * registered later falls back to its id prefix. The fallback is what keeps the
 * grouped view lossless: 《00》 FR-nav-03 forbids a palette that cannot reach a
 * command, so a command with no category must never be dropped from a block.
 */
import { MENUS } from "./menuBar.js";

export interface PaletteGroup {
  /** Stable id, also the `data-group` marker on the header row. */
  id: string;
  /** i18n key for the header label (`menu.*` — the palette says what the menu says). */
  labelKey: string;
  commands: string[];
}

/** Commands the menu bar does not offer, and the category they belong to. */
const UNMENUED: Record<string, string> = {
  "search.run": "find",
  "search.cancel": "find",
  "tab.next": "file",
  "tab.prev": "file",
  "view.exportHtml": "file",
  "view.printDoc": "file",
};

/** Safety net for a command added without a menu row: the id prefix is the category. */
const PREFIX_GROUP: Record<string, string> = {
  file: "file",
  tab: "file",
  window: "file",
  edit: "edit",
  find: "find",
  search: "find",
  view: "view",
  go: "go",
  help: "help",
};

/** The groups in menu-bar order, each with the commands the menu bar lists under it. */
export function paletteGroups(): PaletteGroup[] {
  return MENUS.map((m) => ({
    id: m.id,
    labelKey: m.labelKey,
    commands: m.items.filter((it) => it.command).map((it) => it.command!),
  }));
}

/** `menuId` for a command id, or `undefined` when nothing claims it. */
export function groupOfCommand(id: string): string | undefined {
  for (const g of paletteGroups()) if (g.commands.includes(id)) return g.id;
  const explicit = UNMENUED[id];
  if (explicit) return explicit;
  return PREFIX_GROUP[id.split(".")[0] ?? ""];
}

/** The i18n key a group header prints; `undefined` for an unknown group. */
export function groupLabelKey(menuId: string | undefined): string | undefined {
  if (!menuId) return undefined;
  return MENUS.find((m) => m.id === menuId)?.labelKey;
}
