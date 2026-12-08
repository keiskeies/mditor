/**
 * F-09 welcome page (体验优化设计文档 §3.3 F-09, 页面设计稿 artboard 1).
 *
 * The card this replaces failed NN/g's three empty-state duties at once: it stated a
 * status three times over (here, in the sidebar's 「尚未打开文件夹」 and in an empty tab
 * strip), taught nothing about the product's actual idea (three modes over one source),
 * and offered three visually identical buttons — so the one action that starts a
 * workspace was not the one that looked like it. Artboard 1's answer, in order:
 *
 *  1. one primary action (打开文件夹) + two quiet ones, each carrying its live chord;
 *  2. the drag-in affordance, which is how a Markdown user really works;
 *  3. 「最近」 with a 时间 column — shared with the sidebar card through `useRecentDocs`
 *     so the same list is never rendered twice from two sources, and explained when empty
 *     instead of vanishing;
 *  4. the three modes, so the first screen teaches the product instead of greeting it.
 */
import { useEffect, useRef, useState } from "react";
import { bridge } from "../bridge/index.js";
import { isVersionBadge } from "../app/aboutModel.js";
import { runCommand } from "../app/commands.js";
import { t, getLang } from "../i18n/index.js";
import { openFile, openFolderWorkspace, useWorkspace } from "../fs/docs.js";
import { basename, dirname } from "../fs/pathUtil.js";
import { useSettings } from "../app/settings.js";
import { useUi, useTabs } from "../app/stores.js";
import { useElementWidth } from "../app/breakpoints.js";
import { useRecentDocs } from "../app/recents.js";
import {
  WELCOME_CSS_VARS,
  WELCOME_RECENT_MAX,
  hasRecentTime,
  relativeTime,
  shouldShowSidebar,
  shouldShowTabBar,
  welcomeBand,
  type WelcomeBand,
} from "../app/welcomeLayout.js";
import { Chord, useChord } from "./chord.js";
import { Icon } from "./icons.js";
import { BrandMark } from "./BrandMark.js";
import { EmptyState } from "./EmptyState.js";

export function Welcome() {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref);
  const band: WelcomeBand = welcomeBand(width);
  // `language` is subscribed rather than read: it decides the 时间 column's locale, and
  // `t()` is imperative, so without the subscription the page would keep the old locale
  // until something else re-rendered it.
  useSettings((s) => s.settings.language);
  const files = useRecentDocs((s) => s.files);
  const folders = useRecentDocs((s) => s.folders);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const sidebarRevealed = useUi((s) => s.sidebarRevealed);
  const hasTabs = useTabs((s) => s.tabs.length > 0);
  const rootPath = useWorkspace((s) => s.rootPath);
  // The same two predicates `App` uses to decide what furniture to render — read here
  // rather than re-derived, so the page cannot claim to be the only way back to the
  // sidebar while the sidebar is actually on screen.
  const tabBarHidden = !shouldShowTabBar(hasTabs, rootPath);
  const sidebarHidden = !shouldShowSidebar(hasTabs, rootPath, sidebarOpen, sidebarRevealed ?? false);
  // Hoisted: the button below is conditional, and a hook call inside it would be conditional too.
  const sidebarChord = useChord("view.toggleSidebar");
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    bridge()
      .appInfo()
      .then((i) => {
        if (alive) setVersion(i.version);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const recent = files.slice(0, WELCOME_RECENT_MAX);
  // Same cap as the file段, not the store's `RECENT_FOLDERS_MAX`: one number answers 「how
  // many rows does this column show」, and the two sections stay the same height as each
  // other. The store may hold more than the page prints — that history is what the
  // 「打开最近文件夹…」 picker lists in full.
  const recentFolders = folders.slice(0, WELCOME_RECENT_MAX);
  const now = Date.now();
  const locale = getLang() === "en" ? "en" : "zh-CN";

  return (
    <div className="welcome" data-testid="welcome" ref={ref}>
      <div
        className="welcome__inner"
        data-band={band}
        data-testid="welcome-inner"
        style={WELCOME_CSS_VARS as React.CSSProperties}
      >
        <div className="welcome__lead">
          <div className="welcome__brand" data-testid="welcome-brand">
            <BrandMark />
            {isVersionBadge(version) && (
              <span className="welcome__ver" data-testid="welcome-version">
                v{version}
              </span>
            )}
            {/* 《02》 「按 Ctrl/⌘+B 仍可随时打开侧栏」 — F-09 hides the tab bar (and with it
                the hamburger) only for the truly empty session, so this button is mounted
                exactly then and only while the sidebar is off screen. Under the tab bar's
                own `sidebar-toggle` id, and mutually exclusive with the close button the
                「开始」 card carries, so one name never resolves to two controls. */}
            {tabBarHidden && sidebarHidden && (
              <button
                className="welcome__sidebar-toggle"
                data-testid="sidebar-toggle"
                title={`${t("cmd.toggleSidebar")} · ${sidebarChord}`}
                aria-label={t("cmd.toggleSidebar")}
                aria-expanded={false}
                onClick={() => useUi.getState().setSidebarOpen(true)}
              >
                <span className="welcome__sidebar-toggle-label">{t("welcome.showSidebar")}</span>
                <Chord command="view.toggleSidebar" />
              </button>
            )}
          </div>

          <h1 className="welcome__headline">
            {t("welcome.headline.a")}
            <br />
            <em>{t("welcome.headline.em")}</em>
            {t("welcome.headline.b")}
          </h1>
          <p className="welcome__sub">{t("welcome.sub")}</p>

          <div className="welcome__actions">
            <button
              className="welcome__btn welcome__btn--primary"
              data-testid="welcome-open-folder"
              onClick={() => void runCommand("file.openFolder")}
            >
              <Icon className="welcome__ico" kind="folder-open" />
              <span>{t("welcome.openFolder")}</span>
              <Chord command="file.openFolder" />
            </button>
            <button className="welcome__btn" data-testid="welcome-open-file" onClick={() => void runCommand("file.open")}>
              <Icon className="welcome__ico" kind="file" />
              <span>{t("welcome.openFile")}</span>
              <Chord command="file.open" />
            </button>
            <button className="welcome__btn" data-testid="welcome-new-file" onClick={() => void runCommand("file.new")}>
              <Icon className="welcome__ico" kind="plus" />
              <span>{t("welcome.newFile")}</span>
              <Chord command="file.new" />
            </button>
          </div>

          <div className="welcome__drop" data-testid="welcome-drop">
            <Icon className="welcome__ico" kind="folder" />
            <span>
              {t("welcome.drop.before")} <strong>{t("welcome.drop.strong")}</strong> {t("welcome.drop.after")}
            </span>
          </div>

          {/* 《03》 R-08 · FR-file-10 「最近文件（≤15）与最近文件夹菜单」. The folder half of
              the history was being written and never shown. Folders come *first*: reopening
              a project is the stronger intent (it restores the tree, the search scope and
              every path a link can resolve to), and the file list below is what you reach
              once you have one. Unlike 「最近文件」, an empty folder section is simply absent
              — 《02》 gives that list no empty-state copy, and inventing a headline for a
              brand-new machine would explain a thing the user never wondered about. */}
          {recentFolders.length > 0 && (
            <section className="welcome__recent welcome__recent--folder" aria-labelledby="welcome-folder-h">
              <h4 id="welcome-folder-h">{t("welcome.recentFolders")}</h4>
              <ul className="welcome__recent-list" data-testid="welcome-folder">
                {recentFolders.map((row) => (
                  <li key={row.path}>
                    <button
                      className="welcome__file"
                      title={row.path}
                      /* Keyed by path, not basename: `C:\web\src` and `D:\game\src` is the
                         normal case for a folder history, and a duplicated testid breaks
                         `getByTestId` the way the 文件 list above never can. */
                      data-testid={`welcome-folder-item-${row.path}`}
                      onClick={() => void openFolderWorkspace(row.path)}
                    >
                      <Icon className="welcome__ico" kind="folder" />
                      <span className="welcome__file-name">{basename(row.path)}</span>
                      <span className="welcome__file-dir">{dirname(row.path)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="welcome__recent" aria-labelledby="welcome-recent-h">
            <h4 id="welcome-recent-h">{t("welcome.recent")}</h4>
            {recent.length > 0 ? (
              <ul className="welcome__recent-list" data-testid="welcome-recent">
                {recent.map((row) => (
                  <li key={row.path}>
                    <button
                      className="welcome__file"
                      title={row.path}
                      data-testid={`welcome-recent-item-${basename(row.path)}`}
                      onClick={() => void openFile(row.path, { forceReloadIfClean: true })}
                    >
                      <Icon className="welcome__ico" kind="file" />
                      <span className="welcome__file-name">{basename(row.path)}</span>
                      <span className="welcome__file-dir">{dirname(row.path)}</span>
                      {hasRecentTime(row.at) && (
                        <span className="welcome__file-time">{relativeTime(row.at, now, locale)}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon="file"
                title={t("welcome.recentEmpty.title")}
                titleTestId="welcome-recent-empty"
                desc={t("welcome.recentEmpty.desc")}
              />
            )}
          </section>
        </div>

        <div className="welcome__aside">
          <div className="welcome__modes" data-testid="welcome-mode-card">
            <h3>{t("welcome.modeCard.title")}</h3>
            {(
              [
                ["code", "mode.source", "welcome.mode.source", "view.modeSource", "source"],
                ["columns", "mode.split", "welcome.mode.split", "view.modeSplit", "split"],
                ["eye", "mode.live", "welcome.mode.live", "view.modeLive", "live"],
              ] as const
            ).map(([glyph, nameKey, descKey, cmd, id]) => (
              <div className="welcome__mode" key={cmd} data-testid={`welcome-mode-${id}`}>
                <span className="welcome__mode-ico" aria-hidden>
                  <Icon className="welcome__ico" kind={glyph} />
                </span>
                <span className="welcome__mode-txt">
                  <b>{t(nameKey)}</b>
                  <span>{t(descKey)}</span>
                </span>
                <span className="welcome__mode-keys">
                  <Chord command={cmd} />
                </span>
              </div>
            ))}
          </div>

          <div className="welcome__tip" data-testid="welcome-tip">
            <span className="welcome__tip-ico" aria-hidden>
              <Icon className="welcome__ico" kind="terminal" />
            </span>
            <div className="welcome__tip-txt">
              <b>{t("welcome.tip.title")}</b>
              <span>
                {t("welcome.tip.sub")} <Chord command="view.commandPalette" /> <Chord command="view.quickOpen" />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
