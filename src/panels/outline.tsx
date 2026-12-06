/**
 * FR-nav-01 — sidebar Outline panel (M4).
 *
 * The heading list is published by the preview render pass (§7.4.2 single source
 * of truth), so the panel never parses markdown itself: it reads the outline
 * store, nests the flat list into a tree and jumps on click. Jumping scrolls the
 * editor (always) and the preview (when split is mounted, via the anchor event).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useOutline } from "../app/stores.js";
import { gotoHeadingItem } from "../app/goto.js";
import { buildOutlineTree, type OutlineNode } from "../editor/md/outline.js";
import { outlineAncestors, patchChanges, revealFor } from "../editor/md/outlineFollow.js";
import { OUTLINE_CSS_VARS, outlineIndent } from "./outlineGeometry.js";
import { t } from "../i18n/index.js";

export function OutlinePanel() {
  const items = useOutline((s) => s.items);
  const active = useOutline((s) => s.activeAnchorId);
  const tree = useMemo(() => buildOutlineTree(items), [items]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // FR-nav-01 (B60): when sync-scroll drives the highlight *into* a collapsed
  // branch, the branch is revealed rather than the marker sitting on a row that
  // is not mounted at all (the user would see nothing happen). Reveal covers the
  // ancestor chain and the row itself — never descendants, so collapsing the
  // *contents* of the section being read stays collapsed.
  //
  // Keyed on the active id *changing*, not on the tree being republished: an
  // edit rebuilds the tree on every keystroke, and re-revealing then would undo a
  // branch the user collapsed while reading inside it. A ref keeps that memory
  // without an extra render.
  const lastActive = useRef<string | null>(active);
  useEffect(() => {
    if (lastActive.current === active) return;
    lastActive.current = active;
    if (!active) return;
    const patch = revealFor(active, outlineAncestors(tree));
    setCollapsed((c) => (patchChanges(c, patch) ? { ...c, ...patch } : c));
  }, [active, tree]);

  if (!items.length) {
    return <div className="sidebar__placeholder" data-testid="outline-empty">{t("outline.empty")}</div>;
  }

  const jump = (line: number, anchorId: string): void => {
    // shared with the Go-to-Heading picker so both move editor + preview alike
    gotoHeadingItem({ line, anchorId });
  };

  return (
    <div className="outline" data-testid="outline-list" style={OUTLINE_CSS_VARS}>
      {tree.map((n) => (
        <OutlineRow
          key={n.anchorId}
          node={n}
          active={active}
          collapsed={collapsed}
          onToggle={(id) => setCollapsed((c) => ({ ...c, [id]: !c[id] }))}
          onJump={jump}
        />
      ))}
    </div>
  );
}

function OutlineRow({
  node,
  active,
  collapsed,
  onToggle,
  onJump,
}: {
  node: OutlineNode;
  active: string | null;
  collapsed: Record<string, boolean>;
  onToggle(id: string): void;
  onJump(line: number, anchorId: string): void;
}) {
  const hasKids = node.children.length > 0;
  const isCollapsed = !!collapsed[node.anchorId];
  useEffect(() => {
    // scroll the active row into view when sync-scroll drives the highlight
    if (active !== node.anchorId) return;
    document.querySelector(`[data-outline="${node.anchorId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, node.anchorId]);
  return (
    <>
      <div
        className={
          "outline__row" +
          (active === node.anchorId ? " outline__row--active" : "") +
          " outline__row--l" + node.level
        }
        style={{ paddingLeft: outlineIndent(node.level) }}
        data-outline={node.anchorId}
        data-line={node.line}
        data-level={node.level}
        data-testid={`outline-${node.anchorId}`}
        title={node.text}
        onClick={() => onJump(node.line, node.anchorId)}
      >
        <span
          className="outline__twist"
          onClick={(e) => {
            if (!hasKids) return;
            e.stopPropagation();
            onToggle(node.anchorId);
          }}
        >
          {hasKids ? (isCollapsed ? "▸" : "▾") : ""}
        </span>
        <span className="outline__label">{node.text}</span>
      </div>
      {hasKids && !isCollapsed && (
        <div className="outline__children">
          {node.children.map((c) => (
            <OutlineRow key={c.anchorId} node={c} active={active} collapsed={collapsed} onToggle={onToggle} onJump={onJump} />
          ))}
        </div>
      )}
    </>
  );
}
