/**
 * FR-file-12 commands on the bus: menus, palette, keymap and the context menu
 * all resolve to these (enabled() gates them on having a workspace/selection).
 */
import { commands } from "../app/commands.js";
import { useTree } from "./tree.js";
import { beginNew, beginRename, removeSelected, revealSelected, copySelectedPath } from "./treeActions.js";

// the tree store's root is the source of truth (App mirrors the workspace root into it)
const hasRoot = (): boolean => useTree.getState().rootPath !== null;
const hasSelection = (): boolean => useTree.getState().selected !== null;

export function registerTreeCommands(): void {
  commands.register({
    id: "file.newFolder",
    titleKey: "cmd.newFolder",
    run: () => void beginNew("newFolder"),
    enabled: hasRoot,
  });
  commands.register({
    id: "file.rename",
    titleKey: "cmd.rename",
    run: () => void beginRename(),
    enabled: hasSelection,
  });
  commands.register({
    id: "file.remove",
    titleKey: "cmd.remove",
    run: () => void removeSelected(),
    enabled: hasSelection,
  });
  commands.register({
    id: "file.refreshTree",
    titleKey: "cmd.refreshTree",
    run: () => useTree.getState().refresh(),
    enabled: hasRoot,
  });
  commands.register({
    id: "file.revealInFolder",
    titleKey: "cmd.revealInFolder",
    run: () => void revealSelected(),
    enabled: hasSelection,
  });
  commands.register({
    id: "file.copyPath",
    titleKey: "cmd.copyPath",
    run: () => void copySelectedPath(),
    enabled: hasSelection,
  });
}
