/**
 * F-13 (《01》 §3.2「控件语义弱」/ 技术债 10): one linear-icon system for the whole shell.
 *
 * The glyphs were Welcome's private vocabulary, which is why the mobile toolbar fell
 * back to `S / 1 / 2` and `💾` — there was nothing to reuse. An emoji is the worst
 * option there: it is a colour bitmap, it renders from a different font on every
 * platform (Windows Segoe UI Emoji vs Noto Color Emoji vs Apple Color Emoji), and it
 * cannot take `currentColor`, so it ignores the theme and the accent state.
 *
 * Every glyph is stroked in `currentColor` on a 24-unit grid, so a 14px icon and a
 * 22px icon are the same drawing and the accent repaint needs no second path.
 */

/** Everything the shell draws, in the order the panels reach for it. */
export type IconKind =
  /* Welcome / file tree */
  | "folder-open"
  | "folder"
  | "file"
  | "plus"
  | "code"
  | "columns"
  | "eye"
  | "terminal"
  /* mobile toolbar + tab sheet */
  | "menu"
  | "chevron-down"
  | "save"
  | "dots"
  | "close"
  | "check"
  /* F-21 menu/toolbar rows + sidebar tabs */
  | "search"
  | "list"
  | "pencil"
  | "trash"
  | "copy"
  | "export"
  | "printer"
  /* F-23 mobile quick-format bar */
  | "heading"
  | "bold"
  | "italic"
  | "link"
  | "task";

export function Icon({
  kind,
  className,
  size = 14,
}: {
  kind: IconKind;
  className?: string;
  size?: number;
}) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden data-glyph={kind}>
      {kind === "folder-open" && (
        <>
          <path d="M3.5 8V6.5A1.5 1.5 0 0 1 5 5h5l2 2.5h7A1.5 1.5 0 0 1 20.5 9v1.5" />
          <path d="M4 10.5h17l-2.2 8.1a1.5 1.5 0 0 1-1.45 1.1H5.4a1.5 1.5 0 0 1-1.45-1.1Z" />
        </>
      )}
      {kind === "folder" && <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h5l2 2.5h7A1.5 1.5 0 0 1 20.5 9v9A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18Z" />}
      {(kind === "file" || kind === "terminal") && (
        <>
          <path d="M6 3.5h7l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z" />
          <path d="M13 3.5V9h5" />
        </>
      )}
      {kind === "plus" && <path d="M12 5v14M5 12h14" />}
      {kind === "code" && <path d="M9 8l-4 4 4 4M15 8l4 4-4 4" />}
      {kind === "columns" && (
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M12 4.5v15" />
        </>
      )}
      {kind === "eye" && (
        <>
          <path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      )}
      {kind === "menu" && <path d="M4 7h16M4 12h16M4 17h16" />}
      {kind === "chevron-down" && <path d="M7 10l5 5 5-5" />}
      {/* a floppy with the shutter lifted: the desktop 保存 glyph without the emoji */}
      {kind === "save" && (
        <>
          <path d="M5 4.5h10.5L19.5 8.5V19A1.5 1.5 0 0 1 18 20.5H6A1.5 1.5 0 0 1 4.5 19V6A1.5 1.5 0 0 1 6 4.5Z" />
          <path d="M8 4.5v5h7" />
          <path d="M8 20.5V14h8v6.5" />
        </>
      )}
      {kind === "dots" && (
        <>
          {/* Solid on purpose: the shell's stroke rule is `fill: none`, and three rings are
              not an ellipsis. The attribute beats the inherited declaration. */}
          <circle cx="5.5" cy="12" r="1.4" fill="currentColor" />
          <circle cx="12" cy="12" r="1.4" fill="currentColor" />
          <circle cx="18.5" cy="12" r="1.4" fill="currentColor" />
        </>
      )}
      {kind === "close" && <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />}
      {kind === "check" && <path d="M5 12.5l4.5 4.5L19 7.5" />}
      {/* F-21: the menu/toolbar vocabulary. `list` is the outline (rules + bullets),
          `copy` the twin sheets, `export`/`printer` the two ways out of the app. */}
      {kind === "search" && (
        <>
          <circle cx="11" cy="11" r="6" />
          <path d="M15.5 15.5l4.5 4.5" />
        </>
      )}
      {kind === "list" && <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />}
      {kind === "pencil" && (
        <>
          <path d="M4.5 19.5h4l10-10a1.9 1.9 0 0 0-2.7-2.7l-10 10Z" />
          <path d="M13.5 8.5l2.7 2.7" />
        </>
      )}
      {kind === "trash" && (
        <>
          <path d="M4.5 7h15M9.5 7V5.5A1 1 0 0 1 10.5 4.5h3a1 1 0 0 1 1 1V7" />
          <path d="M6.5 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7" />
        </>
      )}
      {kind === "copy" && (
        <>
          <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
          <path d="M15.5 5.5A2 2 0 0 0 13.5 4.5H6.5a2 2 0 0 0-2 2v7a2 2 0 0 0 1 1.7" />
        </>
      )}
      {kind === "export" && (
        <>
          <path d="M12 15.5V4.5M8 8.5l4-4 4 4" />
          <path d="M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15" />
        </>
      )}
      {kind === "printer" && (
        <>
          <path d="M7 8.5V4.5h10v4" />
          <path d="M4.5 8.5h15A1.5 1.5 0 0 1 21 10v5.5H17V14H7v1.5H3V10a1.5 1.5 0 0 1 1.5-1.5Z" />
          <path d="M7 14h10v5.5H7Z" />
        </>
      )}
      {/* F-23: the format verbs. All four letterforms are drawn as strokes, never as a
          glyph of a bold/italic *font* — a real `<text>` would reflow with the UI font and
          a faux-bold weight would read as a rendering bug at 22px. */}
      {kind === "heading" && <path d="M6.5 4.5v15M17.5 4.5v15M6.5 12h11" />}
      {kind === "bold" && (
        <>
          <path d="M7.5 4.5h5.2a3.75 3.75 0 0 1 0 7.5H7.5Z" />
          <path d="M7.5 12h6a3.75 3.75 0 0 1 0 7.5h-6Z" />
        </>
      )}
      {kind === "italic" && <path d="M10.5 4.5h6M7.5 19.5h6M14.5 4.5l-5 15" />}
      {kind === "link" && (
        <>
          <path d="M10.4 13.6a4.1 4.1 0 0 0 5.8.4l2.5-2.5a4.1 4.1 0 0 0-5.8-5.8l-1.2 1.2" />
          <path d="M13.6 10.4a4.1 4.1 0 0 0-5.8-.4l-2.5 2.5a4.1 4.1 0 0 0 5.8 5.8l1.2-1.2" />
        </>
      )}
      {kind === "task" && (
        <>
          <rect x="3.5" y="4.5" width="9" height="9" rx="2" />
          <path d="M5.8 9l1.9 1.9 3.2-3.4" />
          <path d="M15.5 8.5h5M3.5 17.5h17" />
        </>
      )}
    </svg>
  );
}
