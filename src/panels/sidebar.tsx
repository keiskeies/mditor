/**
 * FR-sidebar: workspace panel (Files / Outline / Search), plus the F-09 「开始」 card
 * shown while no folder is loaded.
 * M3: real tree model (fs/tree.ts), extension filtering at every level
 * (FR-file-02), right-click context menu (FR-file-12), watcher refresh
 * (FR-file-11), keyboard navigation.
 * §5.4: that context menu is a `role="menu"` with a name, a keyboard walk and
 * `aria-disabled` rows — see panels/popupMenu.ts.
 */
import { useIsMobile } from "../app/mobileMode";
import { sidebarDrawer, sidebarWidth, useViewportWidth } from "../app/breakpoints";
import { Fragment, memo, useEffect, useRef, useState } from "react";
import { bridge } from "../bridge/index.js";
import { useUi, useTabs } from "../app/stores.js";
import { runCommand } from "../app/commands.js";
import { t } from "../i18n/index.js";
import { openFile, openFailureIsReported, openFolderWorkspace, useWorkspace } from "../fs/docs.js";
import { useTree, visibleRows, firstChildIdx, parentIdx, type TreeNode } from "../fs/tree.js";
import { OutlinePanel } from "./outline.js";
import { EmptyState } from "./EmptyState.js";
import { SearchPanel } from "./searchPanel.js";
import { Icon, type IconKind } from "./icons.js";
import { useQuick } from "../fs/quickOpen.js";
import { Chord, useChord } from "./chord.js";
import { usePopupMenu } from "./popupMenu.js";
import { useCursorPopupPosition } from "./popupPlacement.js";
import { useRecentDocs } from "../app/recents.js";
import {
  WELCOME_RECENT_MAX,
  hasRecentTime,
  relativeTime,
  shouldShowTabBar,
  sidebarShowsStartCard,
} from "../app/welcomeLayout.js";
import {
  beginNew,
  beginRename,
  submitPrompt,
  cancelPrompt,
  removeSelected,
  revealSelected,
  copySelectedPath,
  isDirPath,
} from "../fs/treeActions.js";

export function Sidebar() {
  const tab = useUi((s) => s.sidebarTab);
  const setTab = useUi((s) => s.setSidebarTab);
  const userWidth = useUi((s) => s.sidebarWidth);
  const rootPath = useWorkspace((s) => s.rootPath);
  const isMobile = useIsMobile();
  const viewportWidth = useViewportWidth();
  // §5.5.1: below 1024 the inline sidebar is 220 wide whatever was dragged, and at
  // ≤759 (or in the mobile shell) it overlays, where the CSS owns the width.
  const drawer = sidebarDrawer(viewportWidth, isMobile);
  const hasTabs = useTabs((s) => s.tabs.length > 0);
  // F-09: with nothing open and no folder there is nothing to list, nothing to outline
  // and nothing to search — the three tabs are three dead ends, so the 「开始」 card
  // replaces the whole strip rather than adding a fourth.
  const startCard = sidebarShowsStartCard(hasTabs, rootPath, tab);
  return (
    <div
      className="sidebar"
      style={drawer ? undefined : { width: sidebarWidth(viewportWidth, userWidth) }}
      data-testid="sidebar"
      data-drawer-open={drawer ? "true" : undefined}
    >
      {!startCard && (
        <div className="sidebar__tabs" role="tablist">
          {(["files", "outline", "search"] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={"sidebar__tab" + (tab === k ? " sidebar__tab--active" : "")}
              onClick={() => setTab(k)}
              data-testid={`sidebar-tab-${k}`}
            >
              <Icon className="ico" kind={SIDEBAR_TAB_GLYPH[k]} />
              {t("sidebar." + k)}
            </button>
          ))}
        </div>
      )}
      <div className="sidebar__body">
        {startCard ? (
          <StartCard />
        ) : (
          <>
            {tab === "files" && <FilesTreePanel />}
            {tab === "outline" && <OutlinePanel />}
            {tab === "search" && <SearchPanel />}
          </>
        )}
      </div>
      <div
        className="sidebar__resizer"
        data-testid="sidebar-resizer"
        onMouseDown={(e) => {
          e.preventDefault();
          const startX = e.clientX;
          const startW = useUi.getState().sidebarWidth;
          const move = (ev: MouseEvent) => useUi.getState().setSidebarWidth(startW + (ev.clientX - startX));
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 「开始」 card (F-09)
// ---------------------------------------------------------------------------

/**
 * What the sidebar shows while no folder is loaded, i.e. after the user pressed the
 * empty-state sidebar entry. It keeps `sidebar-no-root` (《00》 FR-file-01's empty hint,
 * asserted by m3/m12) inside a card that also carries the two direct paths and the same
 * shared 「最近」 list the welcome page renders — F-09's 「不重复渲染」 means one store
 * (`useRecentDocs`), not one copy of the markup.
 */
function StartCard() {
  const files = useRecentDocs((s) => s.files);
  const folders = useRecentDocs((s) => s.folders);
  const now = Date.now();
  const recent = files.slice(0, WELCOME_RECENT_MAX);
  // 《03》 R-08: folders before files, for the reason the welcome page gives — reopening a
  // project is the stronger intent. No time column here: the card is narrow and a folder is
  // chosen by which project it is, not by when it was last opened.
  const recentFolders = folders.slice(0, WELCOME_RECENT_MAX);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const revealed = useUi((s) => s.sidebarRevealed);
  const visible = revealed ?? sidebarOpen;
  const hasTabs = useTabs((s) => s.tabs.length > 0);
  const rootPath = useWorkspace((s) => s.rootPath);
  const sidebarChord = useChord("view.toggleSidebar");
  // The card only carries a close button while the tab bar is hidden, because that is the
  // one session in which the window has no hamburger left. Otherwise `sidebar-toggle`
  // would exist twice at once and the name would stop resolving to one control.
  const ownsToggle = !shouldShowTabBar(hasTabs, rootPath);
  return (
    <div className="start" data-testid="sidebar-start">
      <div className="start__head">
        <div className="start__title" data-testid="sidebar-no-root">
          {t("start.title")}
        </div>
        {/* 《02》: 「按 Ctrl/⌘+B 仍可随时打开侧栏」 — the card carries the control that
            closes it again, under the tab bar's own `sidebar-toggle` id with the same
            accessible name and the same `aria-expanded` contract. */}
        {ownsToggle && (
          <button
            className="start__toggle"
            data-testid="sidebar-toggle"
            title={`${t("cmd.toggleSidebar")} · ${sidebarChord}`}
            aria-label={t("cmd.toggleSidebar")}
            aria-expanded={visible}
            onClick={() => useUi.getState().setSidebarOpen(false)}
          >
            <Icon className="ico" kind="close" />
          </button>
        )}
      </div>
      <div className="start__desc">
        {t("start.desc.a")}
        <Chord command="view.toggleSidebar" /> {t("start.desc.b")}
      </div>
      <button className="start__btn" data-testid="start-open-folder" onClick={() => void runCommand("file.openFolder")}>
        <span>{t("welcome.openFolder")}</span>
        <Chord command="file.openFolder" />
      </button>
      <button className="start__btn" data-testid="start-open-file" onClick={() => void runCommand("file.open")}>
        <span>{t("welcome.openFile")}</span>
        <Chord command="file.open" />
      </button>
      {recentFolders.length > 0 && (
        <div className="start__recent" data-testid="start-folder">
          <h4>{t("welcome.recentFolders")}</h4>
          {recentFolders.map((row) => (
            <button
              key={row.path}
              className="welcome__file"
              title={row.path}
              /* Keyed by path, unlike the file rows below: two remembered folders
                 sharing a basename (`C:\web\src`, `D:\game\src`) is the normal case for a
                 folder history, and a duplicated testid breaks every lookup after the
                 first. 文件 rows keep the basename key because 《02》 addresses them by name. */
              data-testid={`start-folder-item-${row.path}`}
              onClick={() => void openFolderWorkspace(row.path)}
            >
              <span className="tree__name">{baseName(row.path)}</span>
            </button>
          ))}
        </div>
      )}
      {recent.length > 0 && (
        <div className="start__recent" data-testid="start-recent">
          <h4>{t("welcome.recent")}</h4>
          {recent.map((row) => (
            <button
              key={row.path}
              className="welcome__file"
              title={row.path}
              data-testid={`start-recent-item-${baseName(row.path)}`}
              onClick={() => void openFile(row.path, { forceReloadIfClean: true })}
            >
              <span className="tree__name">{baseName(row.path)}</span>
              {hasRecentTime(row.at) && <span className="welcome__file-time">{relativeTime(row.at, now)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Files tree (FR-file-01/02/11/12)
// ---------------------------------------------------------------------------

function FilesTreePanel() {
  const rootPath = useTree((s) => s.rootPath);
  const nodes = useTree((s) => s.nodes);
  const loading = useTree((s) => s.loading);
  const selected = useTree((s) => s.selected);
  const select = useTree((s) => s.select);
  const toggle = useTree((s) => s.toggle);
  const prompt = useTree((s) => s.pendingPrompt);
  // The active file and the unsaved files are the two things the tree mirrors from
  // the tab strip. Both selectors return a primitive rather than `tabs` itself: the
  // store array gets a new identity on every keystroke (typing marks the tab dirty)
  // and the whole tree would re-render with it. A joined string compares by value,
  // so the tree only redraws when the current file or the set of unsaved files
  // actually changes.
  const activePath = useTabs((s) => s.tabs.find((x) => x.id === s.activeId)?.path ?? null);
  const dirtyKey = useTabs((s) => s.tabs.filter((x) => x.dirty && x.path).map((x) => x.path).join("\n"));
  const dirty = new Set(dirtyKey ? dirtyKey.split("\n") : []);
  const [ctx, setCtx] = useState<{ x: number; y: number; path: string | null } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // FR-file-11: watcher events -> coalesced targeted refresh (+ quick-open invalidation)
  useEffect(() => {
    if (!rootPath) return;
    let pending: string[] = [];
    let timer: number | undefined;
    const off = bridge().onEvent((e) => {
      if (e.kind !== "fs:changed") return;
      pending = [...pending, ...e.paths];
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const paths = pending;
        pending = [];
        void useTree.getState().applyFsChanged(paths);
        useQuick.getState().rescan();
      }, 150);
    });
    return () => {
      if (timer) window.clearTimeout(timer);
      off();
    };
  }, [rootPath]);

  // Escape here only covers the inline rename/create prompt when it is not the focused
  // element (the input's own handler does the focused case). The popup's Escape moved into
  // `usePopupMenu`, which also puts focus back where the menu was opened from.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && useTree.getState().pendingPrompt) cancelPrompt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The popup is a DOM child of the tree, so its rows' keys reach the tree handler below
  // too; `ctx` is what tells the two apart (same guard as `onTabKeyDown` in tabs.tsx).
  // One `closeCtx` for both halves: the hook dismisses on Escape / Tab / a press outside,
  // the rows dismiss themselves after acting — so "the menu closed" cannot mean two things.
  const closeCtx = () => setCtx(null);
  const treeMenu = usePopupMenu({
    open: !!ctx,
    close: closeCtx,
    owner: () => listRef.current,
  });
  // §5.4's other half. This popup used to place itself at the raw cursor with *neither* axis
  // constrained, and the tree is the one surface in the shell that is both tall and scrollable
  // — so right-clicking the last rows put 「删除」 below the window's bottom edge, unreachable
  // and unfocusable, on the file the user had just aimed at.
  const treeMenuStyle = useCursorPopupPosition(treeMenu.ref, {
    open: !!ctx,
    x: ctx?.x ?? 0,
    y: ctx?.y ?? 0,
  });

  if (!rootPath)
    return (
      <EmptyState
        icon="folder"
        title={t("start.title")}
        desc={
          <>
            {t("start.desc.a")}
            <Chord command="file.openFolder" /> {t("start.desc.b")}
          </>
        }
        action={
          <button className="start__btn" data-testid="tree-open-folder" onClick={() => void runCommand("file.openFolder")}>
            <span>{t("welcome.openFolder")}</span>
            <Chord command="file.openFolder" />
          </button>
        }
      />
    );

  const rows = nodes ? visibleRows(nodes) : [];

  const openNode = async (n: TreeNode) => {
    if (n.dir) {
      await toggle(n.path, !n.expanded);
      return;
    }
    const r = await openFile(n.path, { forceReloadIfClean: true });
    // FR-file-03: a cap refusal already explained itself (toast.tabsFull) — the
    // exe smoke caught this row double-toasting "打开失败：tab-cap" next to it.
    if (!r.ok && !openFailureIsReported(r.error))
      useUi.getState().toast({ kind: "error", msg: t("toast.openFailed", { msg: r.error ?? "" }) });
  };

  return (
    <div
      className="sidebar__tree"
      ref={listRef}
      data-testid="tree"
      tabIndex={0}
      onClick={(e) => {
        if (e.target === listRef.current) select(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        setCtx({ x: e.clientX, y: e.clientY, path: selected });
      }}
      onKeyDown={(e) => {
        if (prompt) return; // inline input owns the keys
        if (ctx) return; // …and so do the popup's rows: the popup is inside this element
        if (!rows.length) return;
        const idx = selected ? rows.findIndex((r) => r.node.path === selected) : -1;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          select(rows[Math.min(rows.length - 1, idx + 1)]?.node.path ?? null);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          select(rows[Math.max(0, idx - 1)]?.node.path ?? null);
        } else if (e.key === "Home") {
          // first/last of the same flattened list ↑↓ walks — no second model of
          // "what is visible" to keep in sync.
          e.preventDefault();
          select(rows[0]!.node.path);
        } else if (e.key === "End") {
          e.preventDefault();
          select(rows[rows.length - 1]!.node.path);
        } else if (e.key === "ArrowRight" && idx >= 0) {
          // §5.4 「方向键」 at the two axes ↑↓ cannot reach: → opens a collapsed
          // dir, steps into an open one, no-ops on a file. Consumed even when inert,
          // like the palette's arrows (commandPalette.tsx): the key must not leak on
          // to the global keymap or scroll the list sideways.
          // 「*」 (expand-all-siblings) is deliberately absent: every sibling's children
          // is a separate awaited bridge roundtrip, so an expand-all would either lie
          // about unloaded dirs or turn one keypress into N — not cheap, so not here.
          e.preventDefault();
          const row = rows[idx]!;
          if (row.node.dir && !row.node.expanded) void toggle(row.node.path, true);
          else {
            const kid = firstChildIdx(rows, idx);
            if (kid >= 0) select(rows[kid]!.node.path);
          }
        } else if (e.key === "ArrowLeft" && idx >= 0) {
          // ← collapses an open dir, else steps out to its parent; root-level rows
          // have no parent (parentIdx stays -1), so the key is an honest no-op.
          e.preventDefault();
          const row = rows[idx]!;
          if (row.node.dir && row.node.expanded) void toggle(row.node.path, false);
          else {
            const par = parentIdx(rows, idx);
            if (par >= 0) select(rows[par]!.node.path);
          }
        } else if (e.key === "Enter" && idx >= 0) {
          e.preventDefault();
          void openNode(rows[idx]!.node);
        } else if (e.key === "F2" && selected) {
          e.preventDefault();
          beginRename();
        } else if (e.key === "Delete" && selected) {
          e.preventDefault();
          void removeSelected();
        }
      }}
    >
      <div className="tree__bar">
        <span className="tree__root" title={rootPath} data-testid="tree-root-name">
          {baseName(rootPath)}
        </span>
        <button
          className="tree__btn"
          data-testid="tree-refresh"
          title={t("cmd.refreshTree")}
          onClick={() => useTree.getState().refresh()}
        >
          ⟳
        </button>
      </div>

      {loading && !nodes && <div className="sidebar__placeholder">…</div>}
      {nodes && nodes.length === 0 && <div className="sidebar__placeholder">{t("quick.fileEmpty")}</div>}

      {/* §5.4 「TreeRow … `role=treeitem`、`aria-level/expanded/current`」. The wrapper
          owns the `tree` role rather than `.sidebar__tree`: the scroller also holds the
          workspace bar, and a tree may only own treeitems. `aria-label` names it because
          the visible name sits in that sibling bar. The inline rename field is the one
          transient non-treeitem child (it is a text field, not a row, and lives for one
          keystroke sequence); the rows are its siblings so the tree's items stay ordered. */}
      <div className="tree__list" role="tree" aria-label={t("sidebar.files")}>
        {rows.map(({ node, depth }) => (
          <Fragment key={node.path}>
            <TreeRow
              node={node}
              depth={depth}
              active={node.path === activePath}
              selected={node.path === selected}
              dirty={dirty.has(node.path)}
              onOpen={() => void openNode(node)}
              onSelect={() => select(node.path)}
              onContext={(x, y) => {
                select(node.path);
                setCtx({ x, y, path: node.path });
              }}
            />
            {prompt && prompt.path === node.path && <PromptRow depth={node.dir ? depth + 1 : depth} />}
          </Fragment>
        ))}
        {prompt && prompt.path === rootPath && <PromptRow depth={0} />}
      </div>

      {ctx && (
        <div
          ref={treeMenu.ref}
          className="ctxmenu"
          style={treeMenuStyle}
          data-testid="ctxmenu"
          role="menu"
          aria-label={t("ctx.treeMenu")}
          onKeyDown={treeMenu.onKeyDown}
        >
          <CtxItem onClose={closeCtx} icon="plus" labelKey="ctx.newFile" data="ctx-new-file" onClick={() => void beginNew("newFile")} />
          <CtxItem onClose={closeCtx} icon="folder" labelKey="ctx.newFolder" data="ctx-new-folder" onClick={() => void beginNew("newFolder")} />
          <div className="menu__sep" role="separator" />
          <CtxItem onClose={closeCtx} icon="pencil" labelKey="cmd.rename" data="ctx-rename" off={!ctx.path} onClick={() => void beginRename(ctx.path ?? undefined)} />
          <CtxItem onClose={closeCtx} icon="trash" labelKey="cmd.remove" data="ctx-remove" off={!ctx.path} onClick={() => void removeSelected(ctx.path ?? undefined)} />
          <div className="menu__sep" role="separator" />
          <CtxItem
            onClose={closeCtx}
            icon="folder-open"
            labelKey="cmd.revealInFolder"
            data="ctx-reveal"
            off={!ctx.path}
            onClick={() => void revealSelected(ctx.path ?? undefined)}
          />
          <CtxItem
            onClose={closeCtx}
            icon="copy"
            labelKey="cmd.copyPath"
            data="ctx-copy-path"
            off={!ctx.path}
            onClick={() => void copySelectedPath(ctx.path ?? undefined)}
          />
          {ctx.path && isDirPath(ctx.path) && (
            <CtxItem onClose={closeCtx} icon="folder" labelKey="cmd.openFolder" data="ctx-open-folder" onClick={() => useTree.getState().setRoot(ctx.path)} />
          )}
        </div>
      )}
    </div>
  );
}

function PromptRow({ depth }: { depth: number }) {
  const prompt = useTree((s) => s.pendingPrompt);
  if (!prompt) return null;
  return (
    <div className="inline-prompt" style={{ paddingLeft: 6 + depth * 12 }} data-testid="inline-prompt">
      <span className="tree__twist">{prompt.mode === "newFolder" ? "▸" : ""}</span>
      <input
        autoFocus
        className="inline-prompt__input"
        data-testid="inline-prompt-input"
        value={prompt.value}
        onChange={(e) => useTree.setState({ pendingPrompt: { ...prompt, value: e.target.value } })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void submitPrompt();
          else if (e.key === "Escape") cancelPrompt();
        }}
        onBlur={() => void submitPrompt()}
      />
    </div>
  );
}

/**
 * §5.4 「禁用项可聚焦但不可激活」: `off` is an ARIA state, not the HTML attribute. A
 * native `disabled` button drops out of the walk and out of the accessibility tree, so the
 * row that explains 「重命名需要先在树上选中一个文件」 disappears exactly when it is the only
 * clue available — the point 裁决 18 makes about unavailable commands, at menu scale. It
 * also re-arms the greyed styling that `app.css` keys off `[aria-disabled="true"]`.
 * `onClose` runs after the guard for the same reason as `CtxRow` in tabs.tsx: a row that
 * cannot act must not dismiss the menu that is explaining itself.
 */
function CtxItem({
  icon,
  labelKey,
  onClick,
  onClose,
  off,
  data,
}: {
  icon: IconKind;
  labelKey: string;
  onClick(): void;
  onClose(): void;
  off?: boolean;
  data: string;
}) {
  return (
    <button
      role="menuitem"
      className="menu__row"
      aria-disabled={off || undefined}
      tabIndex={-1}
      data-testid={data}
      onClick={() => {
        if (off) return;
        onClose();
        onClick();
      }}
    >
      <span className="menu__label">
        <Icon className="ico menu__icon" kind={icon} />
        {t(labelKey)}
      </span>
    </button>
  );
}

/**
 * F-21 (《01》 §5.1 「三段页签改为"图标 + 文本"」): the glyph repeats what the label
 * already says, so it is `aria-hidden` inside `Icon` and the tab keeps the text as its
 * whole accessible name. `outline` reuses the rules-and-bullets `list`, `search` the
 * magnifier, `files` the folder the tree below it is about.
 */
const SIDEBAR_TAB_GLYPH: Record<"files" | "outline" | "search", IconKind> = {
  files: "folder",
  outline: "list",
  search: "search",
};

function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

/**
 * §5.4 「TreeRow | 24px；图标 14；缩进 12」 + Phase 1 「文件夹/文件图标」.
 *
 * The glyph is `aria-hidden`: the row's accessible name is the filename, and an
 * AT reading "folder docs" twice over (icon + text) is noise. The icon still
 * carries meaning visually, which is why `--active` repaints it (§5.3.6 wants
 * shape/background/weight, and the accent icon is the fourth channel for free).
 */
function TreeGlyph({ dir, expanded }: { dir: boolean; expanded: boolean }) {
  return (
    <svg className="tree__icon" width="14" height="14" viewBox="0 0 24 24" aria-hidden data-icon={dir ? (expanded ? "folder-open" : "folder") : "file"}>
      {dir ? (
        expanded ? (
          <>
            <path d="M3.5 8V6.5A1.5 1.5 0 0 1 5 5h5l2 2.5h7A1.5 1.5 0 0 1 20.5 9v1.5" />
            <path d="M4 10.5h17l-2.2 8.1a1.5 1.5 0 0 1-1.45 1.1H5.4a1.5 1.5 0 0 1-1.45-1.1Z" />
          </>
        ) : (
          <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h5l2 2.5h7A1.5 1.5 0 0 1 20.5 9v9A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18Z" />
        )
      ) : (
        <>
          <path d="M6 3.5h7l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z" />
          <path d="M13 3.5V9h5" />
        </>
      )}
    </svg>
  );
}

/**
 * §5.4 「`role=treeitem`、`aria-level/expanded/current`」 — why `aria-selected` and
 * `aria-current` coexist rather than duplicate: `aria-selected` is the tree's own
 * cursor (the ARIA tree pattern has no other single-select property, so it is not
 * interchangeable), while `aria-current="page"` marks the row of the *document being
 * edited* (§5.3.6 「当前文件」/F-08). Two facts, two attributes: the cursor moves with
 * the arrow keys, the current marker moves with the active tab, and neither drags
 * the other — p1-tree-active-dom pins each half moving alone.
 */
const TreeRow = memo(function TreeRow({
  node,
  depth,
  active,
  selected,
  dirty,
  onOpen,
  onSelect,
  onContext,
}: {
  node: TreeNode;
  depth: number;
  active: boolean;
  selected: boolean;
  dirty: boolean;
  onOpen(): void;
  onSelect(): void;
  onContext(x: number, y: number): void;
}) {
  return (
    <div
      className={
        "tree__row" +
        (node.dir ? " tree__row--dir" : " tree__row--file") +
        (active ? " tree__row--active" : "") +
        (selected ? " tree__row--selected" : "")
      }
      style={{ paddingLeft: 6 + depth * 12 }}
      data-testid={`tree-${node.name}`}
      data-path={node.path}
      data-dir={node.dir ? "1" : "0"}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={node.dir ? node.expanded : undefined}
      aria-selected={selected}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
        onOpen();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContext(e.clientX, e.clientY);
      }}
    >
      <span className="tree__twist">{node.dir ? (node.expanded ? "▾" : "▸") : ""}</span>
      <TreeGlyph dir={node.dir} expanded={node.expanded} />
      <span className="tree__name">{node.name}</span>
      {dirty && (
        <span className="tree__dirty" role="img" aria-label={t("tree.dirty")} title={t("tree.dirty")} data-testid={`tree-dirty-${node.name}`} />
      )}
    </div>
  );
});
