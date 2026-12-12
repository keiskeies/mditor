#!/usr/bin/env node
/*
 * Focus-paint gate —《01》§5.7 「2.4.7 焦点可见」 + WCAG SC 1.4.11 「非文本对比度」.
 *
 * Why this exists, and why the existing focus tests do not cover it:
 * `tests/p0-focus-ring-contract.test.ts` reads the *stylesheet text* and proves the
 * ring is declared once, with a named edge for every inset case. That invariant is
 * worth keeping — but it cannot see a pixel, and four rounds of FUNCTIONAL.md
 * recorded the consequence honestly: 「焦点环『看得见』在 jsdom 无法取证（css: false）
 * … 只证明声明存在且唯一，不证明浏览器画出那圈像素」. `css: false` means vitest applies
 * no stylesheet at all, so jsdom is not a weak layout engine here — it is the total
 * absence of one.
 *
 * The rebuttal is the one layout-probe established: a Chromium engine ships on this
 * machine. 「无法取证」 describes jsdom, not the machine.
 *
 * Method, and why each piece is the only honest version:
 *
 *  - The subject is *whatever stroke appears when focus arrives*, not the stroke on
 *    the focused element. Two shipped affordances paint elsewhere on purpose:
 *    `.cm-editor:has(.cm-content:focus-visible)` puts the ring on the editor
 *    wrapper, and `.settings__check:focus-visible + .settings__toggle` puts it on a
 *    sibling. So every surface is read with nothing focused and again with focus
 *    present, and the whole document is scanned for strokes and diffed. A gate that
 *    looked only at `document.activeElement` would report "no ring" for the editor —
 *    and a *pass* for a missing indicator is the worst failure this file could have.
 *  - Focus arrives two ways, because two claims are at stake. Real Tab presses
 *    through CDP's input domain establish the true order and the true
 *    `:focus-visible`; a dispatched KeyboardEvent would not, because Chromium
 *    derives focus-visible from how the user last interacted. Programmatic focus
 *    then reaches what a Tab chain cannot — the editor swallows Tab, so a chain
 *    alone never gets past it. That is legitimate only while Chromium keeps
 *    treating focus as keyboard-originated after a real Tab, and the probe does not
 *    assume it: every reading carries `focusVisible`, and the wrapper refuses a
 *    stop where it is false. No `tabindex` is injected and no order is hardcoded —
 *    both would manufacture the reachability this file exists to check.
 *  - The colour behind the ring is found by walking up for the first opaque
 *    background, starting from the *parent* when the offset is positive: a +2px ring
 *    is drawn outside the element's background box, so its own background sits
 *    behind the text, not behind the ring.
 *  - Clipping is measured, not parsed. The ring is a rectangular stroke occupying
 *    the band from `offset` to `offset + width` outward; points on its centre-line
 *    are counted against every ancestor with `overflow: hidden|clip`. That is why
 *    the inset overrides exist, and re-listing the allowlist in a probe would only
 *    ever confirm itself. `auto|scroll` are excluded on purpose — they clip too, but
 *    the user can scroll that ink back into view.
 *  - A negative control re-runs the richest surface with `outline`/`box-shadow`
 *    neutralised. If the strokes survive it, the apparatus never depended on the
 *    feature and no reading from the run means anything.
 *
 * It does NOT compute a contrast ratio. `src/theme/contrastModel.ts` owns the WCAG
 * formula and is already the source of truth for CI and the unit suite, so this file
 * normalises colours to hex and lets the tests do the arithmetic there; forking the
 * formula — or a colour parser — here would create a second, quieter definition of AA.
 *
 * Scope, stated rather than implied: `.mob-sheet__*` and `.mob-menu__item` are
 * unreachable from a web session. `src/app/mobileMode.ts` gates mobile UI on the
 * native `bridge().appInfo()` rather than on viewport width, so resizing cannot
 * mount that shell and stubbing the bridge would test a mock instead of the app.
 * Same limit for the §6.5 breakpoint matrix. Recorded in the wrapper, not hidden.
 *
 * Exit codes (shared with layout-probe; the wrapper keys off them):
 *   0  ran and produced readings (whatever they say about the design);
 *   2  this machine cannot run it (no Chromium, cannot serve the app);
 *   1  ran but reached no measurable state.
 */
import { reportCapability, openSession, evaluate, pressKey, setViewport, reload } from "./browser-harness.mjs";

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
// Opt-in only: with no `--url` the harness serves the app itself. Port 1420 is
// `npm run dev:web`, and borrowing whatever that process has cached is how a probe
// ends up certifying a stale bundle (see `ensureServer` in browser-harness.mjs).
const URL_APP = arg("--url", null);
const TIMEOUT_MS = Number(arg("--timeout", "45000"));
// Ceiling for the Tab walk, not a sample size: the walk ends when focus returns to a
// stop already seen, so this only has to exceed the real order.
const MAX_TABS = Number(arg("--tabs", "40"));
const log = (...a) => console.error("[focus-probe]", ...a);

/*
 * What counts as focusable. The HTML attribute list alone misses the one surface the
 * audit cares most about: CodeMirror's `.cm-content` is a `contenteditable="true"`
 * div with no `tabindex`, so it is reachable by Tab and by `focus()` yet matched by
 * none of the attribute selectors — an earlier draft of this file silently never
 * measured the editor at all, and reported a clean sweep.
 */
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/* ------------------------------ in-page helpers ----------------------------- */

/**
 * `evaluate()` ships a function body and nothing else, so nothing it runs can close
 * over module scope. Shared code therefore lives on the page, installed once per
 * session; keeping each shipped body self-contained is the difference between a
 * probe that runs and one that throws ReferenceError at the first stop.
 */
function installProbeInPage(FOCUSABLE_SELECTOR) {
  const probeId = (el) => {
    if (!el.dataset.probeId) el.dataset.probeId = `p${Math.random().toString(36).slice(2, 8)}`;
    return el.dataset.probeId;
  };
  const labelOf = (el) => {
    const id = el.getAttribute && el.getAttribute("data-testid");
    const cls = String(el.className || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".");
    return `${el.tagName.toLowerCase()}${id ? `[${id}]` : cls ? `.${cls}` : ""}`;
  };
  const px = (s) => {
    const m = /^(-?[\d.]+)px$/.exec(s || "");
    return m ? Number(m[1]) : 0;
  };
  // Chrome does not always hand back `rgba(...)`: a translucent token serializes as
  // `color(srgb 0.13 0.14 0.17 / 0.42)`, and a regex pinned to `rgb|rgba` calls that
  // opaque — precisely the wrong answer that would let a faint ring pass. All four
  // emitted forms are handled, and an unrecognised string yields *transparent*, so an
  // unknown form can only make a surface look less solid, never falsely solid.
  const alpha = (c) => {
    if (!c || c === "transparent") return 0;
    const body = /\(([^)]*)\)/.exec(c);
    if (!body) return 0;
    const [channels, rest] = body[1].split("/").map((s) => s.trim());
    let a = 1;
    if (rest !== undefined) {
      a = Number.parseFloat(rest);
      if (/%$/.test(rest)) a /= 100;
    } else {
      const nums = channels.split(/[\s,]+/).filter(Boolean).map(Number.parseFloat);
      if (nums.length >= 4) a = nums[3];
    }
    return Number.isFinite(a) ? a : 0;
  };

  /**
   * Normalise any colour the engine emits into `#rrggbb` + alpha via a 1×1 canvas
   * fill, so conversion is the renderer's rather than arithmetic here: a display-p3
   * `color(srgb …)` lands in sRGB the way the compositor puts it on screen, and the
   * test hands hex straight to `contrastModel.parseHex`. A probe-local parser would
   * be a second, quieter definition of what a colour is.
   *
   * Rejection is detected, not assumed: Canvas2D silently keeps the previous
   * fillStyle when it cannot parse a value, so a sentinel is set first and an
   * unchanged readback means the engine refused the colour.
   */
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true });
  const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  const SENTINEL = "#010203";
  const normalize = (c) => {
    if (!c || c === "transparent") return { raw: String(c ?? ""), hex: null, alpha: 0 };
    cx.fillStyle = SENTINEL;
    cx.fillStyle = c;
    if (String(cx.fillStyle).toLowerCase() === SENTINEL) return { raw: c, hex: null, alpha: null, unparsed: true };
    cx.clearRect(0, 0, 1, 1);
    cx.fillRect(0, 0, 1, 1);
    const [r, g, b, aByte] = cx.getImageData(0, 0, 1, 1).data;
    return { raw: c, hex: `#${hex2(r)}${hex2(g)}${hex2(b)}`, alpha: Number(Math.min(alpha(c), aByte / 255).toFixed(3)) };
  };

  /**
   * One element's stroke, and how much of it survives to the eye.
   *
   * The ring is a rectangular stroke around the border box occupying the band from
   * `offset` to `offset + width` *outward*, so its centre-line is `offset + width/2`
   * from each edge, measured outwards; a negative offset pulls it inside, which is
   * what the inset overrides ask for. Getting that sign backwards measures the
   * padding instead of the ink — an earlier draft of this file did exactly that, and
   * the clipping numbers it reported were meaningless as a result.
   */
  const readRing = (el) => {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const width = px(cs.outlineWidth);
    const offset = px(cs.outlineOffset);
    const stroked = cs.outlineStyle !== "none" && cs.outlineStyle !== "hidden" && width > 0;
    const mid = offset + width / 2;
    const pts = stroked
      ? [
          [rect.left + rect.width / 2, rect.top - mid],
          [rect.left + rect.width / 2, rect.bottom + mid],
          [rect.left - mid, rect.top + rect.height / 2],
          [rect.right + mid, rect.top + rect.height / 2],
          [rect.left - mid, rect.top - mid],
          [rect.right + mid, rect.bottom + mid],
        ]
      : [];

    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const inViewport = pts.filter(([x, y]) => x >= 0 && y >= 0 && x <= vw && y <= vh).length;

    let insideClips = pts.length;
    let clipper = null;
    for (let n = el.parentElement; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (!/hidden|clip/.test(s.overflowX) && !/hidden|clip/.test(s.overflowY)) continue;
      const r = n.getBoundingClientRect();
      const kept = pts.filter(([x, y]) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom).length;
      if (kept < insideClips) {
        insideClips = kept;
        clipper = n;
      }
    }

    // What sits under the stroke: from the parent when the offset is positive, from
    // the element itself when the ring is inset.
    const inset = offset + width <= 0;
    let backdropColor = null;
    let backdropFrom = null;
    for (let n = inset ? el : el.parentElement; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (alpha(s.backgroundColor) > 0.9) {
        backdropColor = s.backgroundColor;
        backdropFrom = labelOf(n);
        break;
      }
    }

    return {
      ring: stroked,
      insetRing: stroked && inset,
      outlineStyle: cs.outlineStyle,
      outlineWidth: width,
      outlineOffset: offset,
      outline: stroked ? normalize(cs.outlineColor) : null,
      backdrop: backdropColor ? { ...normalize(backdropColor), from: backdropFrom } : null,
      borders: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor].map(normalize),
      boxShadow: cs.boxShadow === "none" ? null : cs.boxShadow,
      ringPoints: pts.length,
      insideViewport: inViewport,
      insideClipEdge: insideClips,
      clipped: pts.length > 0 && insideClips < pts.length,
      clipper: clipper ? labelOf(clipper) : null,
      box: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  };

  /**
   * Every visible stroke in the document, keyed by probe id. Values are the raw
   * resolved strings: comparing this map before and after focus tells a stroke that
   * focus *caused* from one the element carries at rest, which is the difference
   * between an indicator and mere decoration.
   */
  const strokes = () => {
    const out = {};
    for (const el of document.querySelectorAll("*")) {
      if (el.nodeType !== 1) continue;
      const cs = getComputedStyle(el);
      const width = px(cs.outlineWidth);
      const has = cs.outlineStyle !== "none" && cs.outlineStyle !== "hidden" && width > 0;
      const shadow = cs.boxShadow !== "none";
      if (!has && !shadow) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      out[probeId(el)] = {
        target: labelOf(el),
        sig: `${cs.outlineStyle} ${width}px ${cs.outlineColor} @${cs.outlineOffset} | ${cs.boxShadow}`,
      };
    }
    return out;
  };

  const byId = (id) => document.querySelector(`[data-probe-id="${id}"]`);

  window.__mdprobe = { probeId, labelOf, normalize, readRing, strokes, byId, FOCUSABLE: FOCUSABLE_SELECTOR };
  return true;
}

/* ------------------------------ in-page phases ------------------------------ */

function clearFocusInPage() {
  const el = document.activeElement;
  if (el && el.blur) el.blur();
  return !document.activeElement || document.activeElement === document.body;
}

function strokesInPage() {
  return window.__mdprobe.strokes();
}

/** Stroke map plus the full ring reading for every stroked element. */
function fullStrokesInPage() {
  const P = window.__mdprobe;
  const out = {};
  for (const [id, s] of Object.entries(P.strokes())) {
    const el = P.byId(id);
    out[id] = el ? { ...s, ...P.readRing(el) } : s;
  }
  return out;
}

/** The focused element's own reading, wherever focus happens to be. */
function focusedInPage() {
  const P = window.__mdprobe;
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  return {
    ...P.readRing(el),
    probeId: P.probeId(el),
    target: P.labelOf(el),
    text: (el.textContent || el.value || "").trim().slice(0, 24),
    focusVisible: el.matches(":focus-visible"),
  };
}

/**
 * Reach every visible focusable and read it while it holds focus. Synchronous, so
 * the sweep costs one CDP round trip. The `focusVisible` flag is load-bearing: the
 * sweep is only admissible because a real Tab preceded it, and if that ever stops
 * holding the flag comes back false and the wrapper refuses the reading.
 */
/**
 * Reach every visible focusable and, for each, record the strokes the document
 * gained *while that element held focus* — not merely the strokes that element
 * itself carries.
 *
 * That distinction is the whole point. `.cm-editor:has(.cm-content:focus-visible)`
 * paints the ring on the editor wrapper and
 * `.settings__check:focus-visible + .settings__toggle` paints it on a sibling, so a
 * sweep keyed on the focused node would report "no indicator" for both and call that
 * a pass. Each stop is diffed against the at-rest map, so a stroke the element
 * carries when nothing is focused — decoration — is not counted as an indicator.
 *
 * Synchronous, so the sweep costs one CDP round trip. The `focusVisible` flag is
 * load-bearing: this is admissible only because a real Tab preceded it, and if that
 * ever stops holding the flag comes back false and the wrapper refuses the reading.
 */
function sweepInPage(restMap) {
  const P = window.__mdprobe;
  const restore = document.activeElement;
  const results = [];
  for (const el of document.querySelectorAll(P.FOCUSABLE)) {
    if (el.disabled || el.closest("[inert]")) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue; // not painted, so nothing to measure
    el.focus();
    if (document.activeElement !== el) continue;
    const gained = [];
    for (const [id, s] of Object.entries(P.strokes())) {
      if (restMap[id] && restMap[id].sig === s.sig) continue;
      const node = P.byId(id);
      // Full geometry only for the strokes that are actually new; the rest of the
      // document is not the subject and reading it per stop would cost a second walk.
      gained.push(node ? { target: s.target, ...P.readRing(node) } : { target: s.target, sig: s.sig });
    }
    const own = P.readRing(el);
    const reading = {
      probeId: P.probeId(el),
      target: P.labelOf(el),
      text: (el.textContent || el.value || "").trim().slice(0, 24),
      focusVisible: el.matches(":focus-visible"),
      ownRing: own.ring,
      own,
      gained,
      // Anywhere in the document, this stop produced a visible stroke.
      indicator: gained.length > 0,
    };
    results.push(reading);
  }
  if (restore && restore.focus) restore.focus();
  return results;
}

/**
 * Focus the controls matching `selector`, wait for any reveal transition to settle,
 * then read them.
 *
 * This is the honest pass for a control that is transparent until it is revealed:
 * `.mditor-copy` is `opacity: 0` and appears through `pre:focus-within` behind a
 * 120ms `transition: opacity` (preview.css, R-17). The synchronous `sweepInPage`
 * reads computed styles the instant it focuses, so it would capture an opacity in
 * flight — and an opacity ramp is exactly the case where "the ring is declared" and
 * "the user can see it" disagree. One await per control is the cheapest way to make
 * the reading mean "what is on screen once things have settled".
 */
async function revealFocusInPage(selector) {
  const P = window.__mdprobe;
  const settle = () => new Promise((r) => setTimeout(r, 260)); // > the 120ms opacity transition
  const restore = document.activeElement;
  const results = [];
  for (const el of document.querySelectorAll(selector)) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    el.focus();
    if (document.activeElement !== el) continue;
    await settle();
    const cs = getComputedStyle(el);
    results.push({
      probeId: P.probeId(el),
      target: P.labelOf(el),
      text: (el.textContent || el.value || "").trim().slice(0, 24),
      focusVisible: el.matches(":focus-visible"),
      opacityWhenFocused: Number.parseFloat(cs.opacity),
      ...P.readRing(el),
    });
  }
  if (restore && restore.focus) restore.focus();
  return results;
}

function readTabStopInPage(previousId) {
  const P = window.__mdprobe;
  const el = document.activeElement;
  if (!el || el === document.body) return { skipped: "focus left the document" };
  const id = P.probeId(el);
  if (id === previousId) return { trapped: true, target: P.labelOf(el) };
  const reading = P.readRing(el);
  reading.probeId = id;
  reading.target = P.labelOf(el);
  reading.text = (el.textContent || el.value || "").trim().slice(0, 24);
  reading.focusVisible = el.matches(":focus-visible");
  return reading;
}

/**
 * Put the app into one state and leave focus somewhere in it. Each surface says what
 * it could not reach, so a scenario that silently contributes nothing is visible in
 * the output rather than inferred from a suspiciously small count.
 */
async function openSurfaceInPage(which) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (id) => document.querySelector(`[data-testid="${id}"]`);
  const click = (id) => {
    const el = q(id);
    if (!el) return false;
    el.click();
    return true;
  };
  switch (which) {
    case "welcome":
      return { ready: !!q("welcome-new-file"), note: "欢迎屏：侧栏开关、三个入口、模式段、缩放" };
    case "document": {
      // The welcome screen hides the tab strip, sidebar tabs and breadcrumb, so
      // measuring only it would quietly skip most of the §5.7 surfaces.
      if (!document.querySelector(".cm-content")) click("welcome-new-file");
      await wait(500);
      const cm = document.querySelector(".cm-content");
      if (cm) {
        cm.focus();
        document.execCommand("selectAll");
        document.execCommand("insertText", false, "# 标题\n\n一段带 **加粗** 的正文。\n\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n");
        await wait(400);
      }
      return { ready: !!cm, note: "文档态：标签、标签关闭、侧栏页签、面包屑、编辑器、状态栏" };
    }
    case "preview": {
      // R-17 的复制按钮画在**预览**子树里，而预览只在分栏模式挂载（EditorArea 按
      // mode==="split" 门控），所以「document」那站（源码模式）永远扫不到它。这一站
      // 补的就是那一处：真实分栏、真实代码块、真实按钮。
      if (!document.querySelector(".cm-content")) click("welcome-new-file");
      await wait(500);
      const cm = document.querySelector(".cm-content");
      if (!cm) return { ready: false, note: "编辑器未挂载" };
      cm.focus();
      document.execCommand("selectAll");
      document.execCommand("insertText", false, "# 标题\n\n```js\nconst a = 1;\n```\n");
      await wait(400);
      click("mode-split");
      // 预览走 debounce + 分片管线，轮询等按钮出现而不是拍一个固定毫秒数
      let btn = null;
      for (let i = 0; i < 40 && !btn; i++) {
        await wait(100);
        btn = document.querySelector(".mditor-copy");
      }
      return { ready: !!btn, note: "分栏预览：代码块复制按钮（R-17，画在预览子树、随 overflow 容器最容易被裁）" };
    }
    case "menu": {
      if (!click("menu-file")) return { ready: false, note: "找不到菜单栏" };
      await wait(300);
      const row = document.querySelector(".menu__row");
      if (row) row.focus();
      // Reached by focus, not Tab: `tabIndex={-1}` on the rows is deliberate (APG —
      // Tab leaves the menu, arrows move inside it), so a Tab-only probe would
      // never see `.menu__row:focus-visible` at all.
      return { ready: !!row, note: "菜单展开后聚焦 menu__row（tabindex=-1，方向键而非 Tab 到达）" };
    }
    case "settings": {
      if (!document.querySelector(".settings__check")) {
        click("menu-view");
        await wait(250);
        const row = [...document.querySelectorAll(".menu__row")].find((r) => /设置|Settings|外观|偏好/.test(r.textContent || ""));
        if (row) row.click();
        await wait(450);
      }
      const check = document.querySelector(".settings__check");
      if (check) check.focus();
      return { ready: !!check, note: "设置面板：描边画在相邻 settings__toggle 上，不在聚焦元素本身" };
    }
    default:
      return { ready: false, note: `未知界面 ${which}` };
  }
}

/**
 * Reach a theme the way a user does: the 视图 menu's 「切换浅色/深色主题」 row, which
 * runs the app's own `view.themeToggle`.
 *
 * A bare `document.documentElement.dataset.theme = t` does *not* work, and the reason
 * is worth keeping: `applyTheme` is the sole writer of that attribute (F-16 names it
 * so a preference and a palette cannot disagree), and its effect re-applies the
 * persisted setting after mount — so a probe that wrote the attribute got it silently
 * overwritten back to dark, and an earlier draft measured the dark palette twice and
 * called the second copy "light". Driving the command changes the persisted setting
 * itself, so the effect and the probe agree.
 *
 * Returns what the page says it painted; the wrapper asserts on that rather than on
 * the request, so a theme that failed to apply cannot be reported as applied.
 */
async function setThemeInPage(want) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const painted = () => document.documentElement.dataset.theme || null;
  if (painted() === want) return { want, painted: painted(), via: "default" };
  const view = document.querySelector('[data-testid="menu-view"]');
  if (!view) return { want, painted: painted(), error: "找不到视图菜单" };
  view.click();
  await wait(250);
  const row = [...document.querySelectorAll(".menu__row")].find((r) => /切换浅色|深色主题|Toggle .*Theme/.test(r.textContent || ""));
  if (!row) return { want, painted: painted(), error: "找不到主题切换菜单项" };
  row.click();
  await wait(350);
  document.querySelector('[data-testid="settings-close"]')?.click();
  await wait(150);
  return { want, painted: painted(), via: "view.themeToggle" };
}

/* ------------------------------ node-side walk ------------------------------ */

async function tabChain(session) {
  const stops = [];
  let prev = null;
  for (let i = 0; i < MAX_TABS; i++) {
    await pressKey(session, "Tab", "Tab", 9);
    const r = await evaluate(session, readTabStopInPage, prev);
    if (r.trapped) {
      stops.push({ target: r.target, trapped: true });
      break; // a Tab-swallowing editor would trap forever; the sweep covers the rest
    }
    if (r.skipped) break;
    if (stops.some((s) => s.probeId === r.probeId)) {
      stops.push({ ...r, wrapped: true });
      break;
    }
    prev = r.probeId;
    stops.push(r);
  }
  return stops;
}

async function measureSurface(session, surface, theme) {
  // Fresh page per surface: what one scenario leaves mounted becomes the next
  // scenario's focus order otherwise — which is how an earlier draft produced a
  // light-theme run in which every surface measured the settings panel.
  //
  // The reload discards the in-page helpers and the theme along with the document, so
  // both are re-established here instead of once per session.
  //
  // §5.7 asks for the *pristine* boot per surface — and a pristine boot is a matter
  // of persisted state, not of navigation. When the web bridge restores drafts or a
  // session (`mditor:drafts.json` / `mditor:session.json` in localStorage, web.ts),
  // `App.tsx:375` renders the editor instead of `<Welcome/>` and the welcome station
  // reports "did not open". The probe itself poisons the store: the document/preview
  // stations type into an untitled tab, and once 800 ms of its debounce elapses
  // (DRAFT_WRITE_DEBOUNCE_MS) the draft survives this reload. So the keys are wiped
  // *here, in the previous page*, before the reload reads them — a clear after the
  // reload would run after the restored boot has already decided. Settings keep
  // applying across stations (theme is driven through 视图 → the app's own toggle),
  // so only the two restore feeds are touched.
  await evaluate(session, () => {
    for (const k of ["mditor:drafts.json", "mditor:session.json"]) localStorage.removeItem(k);
    return true;
  });
  await reload(session);
  await evaluate(session, installProbeInPage, FOCUSABLE);
  const appliedTheme = await evaluate(session, setThemeInPage, theme);
  const opened = await evaluate(session, openSurfaceInPage, surface);
  if (!(await evaluate(session, clearFocusInPage))) log("warning: could not blur before measuring", surface);
  const rest = await evaluate(session, fullStrokesInPage);
  await pressKey(session, "Tab", "Tab", 9); // establishes keyboard origin for the sweep
  const focused = await evaluate(session, focusedInPage);
  const active = await evaluate(session, fullStrokesInPage);
  const swept = await evaluate(session, sweepInPage, rest);
  const chain = await tabChain(session);
  // Run for every surface, not just the one expected to match: an empty array where a
  // control was expected is then visible in the report as `revealed: []` rather than
  // as a missing key, and a copy button that turns up somewhere unexpected is measured.
  const revealed = await evaluate(session, revealFocusInPage, ".mditor-copy");
  return { surface, theme: theme, appliedTheme, ...opened, rest, active, focused, swept, chain, revealed };
}

async function main() {
  if (process.argv.includes("--check")) return reportCapability();

  let session;
  try {
    session = await openSession({ url: URL_APP, timeoutMs: TIMEOUT_MS });
  } catch (e) {
    if (e && e.noApparatus) {
      log(e.message, "— this item cannot be evidenced on this machine");
      return 2;
    }
    log("error:", e && e.message ? e.message : String(e));
    return 1;
  }

  try {
    // Wide enough that no statusbar tier collapses: under 760px the zoom cell is
    // dropped (§5.5.1) and the run would measure a shell §5.7 does not describe.
    await setViewport(session, { width: 1280, height: 900 });

    const out = { url: session.url, chrome: session.chrome, ok: true, themes: {} };
    for (const theme of ["dark", "light"]) {
      const surfaces = {};
      for (const surface of ["welcome", "document", "preview", "menu", "settings"]) {
        surfaces[surface] = await measureSurface(session, surface, theme);
      }
      out.themes[theme] = { surfaces };
    }

    // Negative control on the richest surface: neutralise the very declarations the
    // feature depends on, then measure again. Strokes that survive it were never
    // produced by the feature, so the wrapper fails the run instead of certifying it.
    out.control = await measureSurface(session, "document", "dark");
    await evaluate(session, () => {
      const st = document.createElement("style");
      st.id = "probe-ring-kill";
      st.textContent = "*, *::before, *::after { outline: none !important; box-shadow: none !important; }";
      document.head.appendChild(st);
      return true;
    });
    await evaluate(session, clearFocusInPage);
    out.control.afterKill = {
      rest: await evaluate(session, fullStrokesInPage),
      swept: await evaluate(session, sweepInPage, out.control.rest),
    };

    if (!Object.values(out.themes.dark.surfaces).some((s) => s.swept.length > 0)) {
      log("no focusable surface produced a reading — nothing was measured");
      return 1;
    }
    console.log(JSON.stringify(out));
    return 0;
  } catch (e) {
    log("error:", e && e.message ? e.message : String(e));
    return 1;
  } finally {
    await session.dispose();
  }
}

process.exit(await main());
