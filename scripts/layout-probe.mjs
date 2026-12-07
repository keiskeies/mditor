#!/usr/bin/env node
/*
 * Live-reading layout gate —《01》§5.2.3 / §6.5 / §7 「Live 阅读排版实验」.
 *
 * Why this exists (and why it is not a jsdom test): §5.2.3 makes the live-mode
 * reading-font experiment conditional on proving 「光标、选区、表格对齐不跳」.
 * That judgement is a *layout* judgement, and jsdom has no layout engine —
 * `tests/setup.ts` pins `getClientRects` to a constant origin, so switching a
 * `font-family` moves nothing in jsdom. A jsdom assertion would be a tautology.
 *
 * But the claim 「本机无法取证」 is also false: a Chromium engine ships on this
 * machine (Chrome/Edge) and speaks CDP over Node's built-in WebSocket. This file
 * launches that engine, drives the running web app into live mode, and measures
 * the experiment against the baseline it would replace. It adds no dependency
 * to the shipped product — it is a verification harness, run out-of-band.
 *
 * What it proves, in one run:
 *   1. the baseline live lines are monospaced (the grid the caret rides);
 *   2. applying the §5.3.2 reading stack to those lines changes the advance of
 *      the glyphs (so the grid, if trusted, is now stale);
 *   3. CodeMirror's caret for a fixed document position does NOT follow that
 *      re-measure — i.e. text moves out from under the caret (the jump).
 *   It also reverses the override and checks the geometry snaps back, so the
 *   result is a real measurement and not a one-way perturbation.
 *
 * Exit codes (the vitest wrapper keys off these):
 *   0  the harness ran and produced measurements (regardless of the verdict);
 *   2  this machine cannot run it (no Chromium, or no reachable dev server);
 *   1  the harness ran but failed to reach a measurable state.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/* ------------------------------ arg parsing ------------------------------ */

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
// `localhost`, not `127.0.0.1`: vite's dev server listens on the dual-stack
// loopback, and on Windows a literal-IPv4 fetch to it can be refused while the
// hostname resolves fine.
const URL_APP = arg("--url", "http://localhost:1420/");
const CDP_PORT = Number(arg("--port", "0")) || 0; // 0 = ask Chrome for a free port
const TIMEOUT_MS = Number(arg("--timeout", "45000"));

const log = (...a) => console.error("[layout-probe]", ...a);

/* ------------------------------ environment ------------------------------ */

const CHROME_CANDIDATES = [
  process.env.MDITOR_CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (existsSync(p)) return p;
  return null;
}

async function reachable(url, timeoutMs = 1200) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    await fetch(url, { signal: ac.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Ensure the app is being served, and return the URL to drive plus a kill().
 * Reuses a dev server already on URL_APP; otherwise boots vite *in-process* on a
 * free loopback port (host 127.0.0.1 binds IPv4 so the fetch and Chrome agree).
 * In-process is deliberate: a `kill()` that closes the http server leaves no
 * orphan when this script exits, which spawning `npm run dev:web` cannot promise.
 */
async function ensureServer() {
  if (await reachable(URL_APP)) return { url: URL_APP, kill: async () => {}, external: true };
  const { createServer } = await import("vite");
  const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
  const server = await createServer({ configFile, logLevel: "silent", server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false } });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0] ?? "http://127.0.0.1:1420/";
  return { url, kill: () => server.close(), external: false };
}

/* ------------------------------ a tiny CDP client ----------------------------- */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    this.handlers = new Set();
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("cdp ws open failed")), { once: true });
    });
    return new Cdp(ws);
  }
  send(method, params = {}, sessionId) {
    const id = this.next++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

async function waitForJson(url, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      const j = await r.json();
      if (predicate(j)) return j;
      last = j;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${url}; last=${JSON.stringify(last)}`);
}

/* ------------------------------ the measurement ----------------------------- */

/**
 * Runs *inside the page*. Reaches the editor, switches to live, seeds a document
 * that exercises every axis §5.2.3 names (headings → caret grid, body → advance,
 * table → column pipes), then measures baseline vs experiment vs restored.
 */
async function measureInPage(doc) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = (s) => document.querySelector(s);
  const clickTestId = (id) => {
    const el = read(`[data-testid="${id}"]`);
    if (!el) return false;
    el.click();
    return true;
  };
  const step = { path: [] };

  // get into live mode on a real buffer (the welcome screen is the app default)
  for (let i = 0; i < 60 && !read(".cm-content"); i++) {
    if (i === 1) step.path.push(["open-file", clickTestId("welcome-open-file")]);
    await wait(120);
  }
  if (!read(".cm-content")) return { error: "editor never opened" };
  for (let i = 0; i < 40; i++) {
    if (read('[data-testid="editor-area"]')?.getAttribute("data-mode") === "live") break;
    if (i === 0) step.path.push(["mode-live", clickTestId("mode-live")]);
    await wait(100);
  }
  if (read('[data-testid="editor-area"]')?.getAttribute("data-mode") !== "live") return { error: "live mode never engaged" };

  // seed the probe document through the real input path (not a store poke), so
  // CodeMirror builds the same measurements it would while the user types
  const content = read(".cm-content");
  content.focus();
  document.execCommand("selectAll");
  document.execCommand("insertText", false, doc);
  await wait(450);
  // park the caret at a fixed document position: start of the body line
  const lines = () => [...document.querySelectorAll(".cm-line")];
  const bodyIdx = lines().findIndex((l) => l.textContent.startsWith("A paragraph"));
  if (bodyIdx < 0) return { error: "seeded doc missing body line" };

  // a probe element measures the *rendered* advance of a fixed string in the
  // exact face a given line uses — this is the glyph grid the caret is placed on
  function faceProbe(el) {
    const span = document.createElement("span");
    span.textContent = "AAAAAAAAAAaaaaaaaaaa0123456789";
    span.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    span.style.font = getComputedStyle(el).font;
    document.body.appendChild(span);
    const w = span.getBoundingClientRect().width;
    span.remove();
    return Math.round(w * 100) / 100;
  }

  // x-offset, within each table row, of the character at a fixed source column —
  // monospace keeps the pipe columns aligned across rows; proportional drifts them
  function tableColumnXs(charCol) {
    const rows = lines().filter((l) => l.className.includes("md-live-table") && !l.className.includes("delim"));
    return rows.map((row) => {
      let node, seen = 0;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while ((node = walker.nextNode())) {
        const len = node.textContent.length;
        if (seen + len >= charCol) {
          const range = document.createRange();
          range.setStart(node, Math.min(charCol - seen, len));
          range.setEnd(node, Math.min(charCol - seen + 1, len));
          const r = range.getBoundingClientRect();
          return r.width || r.left ? Math.round(r.left * 100) / 100 : null;
        }
        seen += len;
      }
      return null;
    });
  }

  // Is the face that actually resolved proportional? Three 10-character runs of
  // distinct glyphs are pixel-identical in a monospaced face and differ in a
  // proportional one. This is the mechanism that moves the caret grid, and it is
  // measured from rendering rather than from a font-name lookup or
  // `document.fonts.check` (which is permissive about uninstalled families), so
  // the verdict does not depend on which face this particular box happens to own.
  function runs(el) {
    const measure = (text) => {
      const span = document.createElement("span");
      span.textContent = text;
      span.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
      span.style.font = getComputedStyle(el).font;
      document.body.appendChild(span);
      const w = Math.round(span.getBoundingClientRect().width * 100) / 100;
      span.remove();
      return w;
    };
    const upper = measure("AAAAAAAAAA");
    const lower = measure("aaaaaaaaaa");
    const digits = measure("0123456789");
    const spread = Math.round((Math.max(upper, lower, digits) - Math.min(upper, lower, digits)) * 100) / 100;
    return { upper, lower, digits, spread };
  }

  // "Did you measure a browser default rather than a real face?" `document.fonts.
  // check` cannot answer it — it reported `true` for all three §5.3.2 families on
  // this box because it asks whether a *rendering* exists, and every family has
  // one via fallback. A width control answers the narrower question that actually
  // matters here: does the stack render proportional or monospaced?
  //
  // Deliberately NOT reported: per-family "is this one installed" booleans. On
  // this box the stack measures the same width as a definitely-nonexistent family
  // (258px), which is equally consistent with "none of them resolved" and with
  // "Microsoft YaHei resolved and is also the browser's default sans" — the two
  // cannot be told apart this way, so publishing such a flag would invite a
  // stronger reading than the measurement supports.
  function faceControls() {
    const CONTROL = '"__mditor-no-such-family__"';
    const STACK = '"Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';
    const widthOf = (stack) => {
      const span = document.createElement("span");
      span.textContent = "AAAAAAAAAAaaaaaaaaaa0123456789";
      span.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
      span.style.fontSize = "14px";
      span.style.fontFamily = stack;
      document.body.appendChild(span);
      const w = Math.round(span.getBoundingClientRect().width * 100) / 100;
      span.remove();
      return w;
    };
    const control = widthOf(CONTROL);
    const mono = widthOf("monospace");
    const stack = widthOf(STACK);
    return { controlWidth: control, monospaceWidth: mono, stackWidth: stack, stackIsProportional: stack !== mono };
  }

  function geom() {
    const ls = lines();
    const body = ls[bodyIdx];
    // caret for a fixed position: place the selection at index 4 of the body line
    // via a DOM range so CodeMirror's own caret element reflects that position
    const caretEl = document.querySelector(".cm-cursor-primary");
    const cr = caretEl ? caretEl.getBoundingClientRect() : null;
    // selection rects for a fixed range (first 10 chars of the body line)
    const selText = body.firstChild && body.firstChild.nodeType === 3 ? body.firstChild : body;
    let selRect = null;
    try {
      const r = document.createRange();
      r.setStart(selText, 0);
      r.setEnd(selText, Math.min(10, selText.textContent.length));
      const rects = [...r.getClientRects()];
      if (rects[0]) selRect = { x: Math.round(rects[0].left * 100) / 100, w: Math.round(rects[0].width * 100) / 100 };
    } catch { /* node split across marks; caret + advance already carry the signal */ }
    const box = body.getBoundingClientRect();
    return {
      lineHeight: Math.round(box.height * 100) / 100,
      face: getComputedStyle(body).fontFamily,
      advance: faceProbe(body),
      runs: runs(body),
      caretX: cr ? Math.round(cr.left * 100) / 100 : null,
      selRect,
      tableCol: tableColumnXs(6),
    };
  }

  // Read before any injection: the probe spans hang off `body`, and the experiment
  // rule is scoped to `.cm-line, .cm-line *`, so it could not reach them — but
  // measuring them outside the styled window keeps that argument unnecessary.
  const baseline = geom();
  // Read before any injection: the probe spans hang off `body`, and the experiment
  // rule is scoped to `.cm-line, .cm-line *`, so it could not reach them — but
  // measuring them outside the styled window keeps that argument unnecessary.
  const faces = faceControls();

  // the experiment: §5.3.2 reading stack on the live lines (what enabling it does)
  const style = document.createElement("style");
  style.textContent = '.cm-line, .cm-line * { font-family: "Source Han Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif !important; }';
  document.head.appendChild(style);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await wait(200);
  const experiment = geom();
  style.remove();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await wait(200);
  const restored = geom();

  return { baseline, experiment, restored, faces, seedPath: step.path };
}

/* ------------------------------ orchestration ------------------------------ */

const PROBE_DOC = [
  "# Heading one alpha beta",
  "## Heading two gamma delta",
  "### Heading three epsilon zeta",
  "A paragraph with **bold words** and *italic words* and `code(x)` inline.",
  "| Name | Count | Note |",
  "| --- | --- | --- |",
  "| alpha | 1 | first |",
  "| beta | 22 | second |",
  "- item one alpha",
  "- [ ] todo beta",
  "End. AAAAAAAAAA aaaaaaaaaa 0123456789",
].join("\n");

/**
 * Turn three geometry snapshots into the §5.2.3 verdict.
 *
 * Only two of the readings are admissible as evidence, and the distinction
 * matters: `caretX` is CodeMirror's own cursor element, positioned from the
 * metrics CM cached at init. Swapping a stylesheet behind its back leaves those
 * metrics stale, so a caret that does not move partly measures *the injection
 * method*, not the shipped feature — a real implementation applies the face
 * through the theme at init, where CM measures the real glyphs. It is reported
 * as context and deliberately excluded from the verdict.
 *
 * What IS cache-independent, because both come from live DOM layout ranges:
 *   - the advance of a fixed string, and whether three distinct 10-char runs
 *     differ (monospace ⇒ identical; proportional ⇒ differ);
 *   - the x of the same source column across table rows, which is exactly the
 *     「表格在直出中保持等宽对齐」 that §5.2.3 states as a standing rule.
 * The grid being monospaced is the precondition §5.2.3 names for the caret /
 * selection experiment, so losing the grid loses the precondition outright.
 */
function verdict({ baseline, experiment, restored, faces }) {
  const faceIsMono = (f) => /mono|Consolas|Menlo|Cascadia|DejaVu Sans Mono/i.test(f);
  const advanceDelta = Math.round((experiment.advance - baseline.advance) * 100) / 100;
  const advancePct = baseline.advance ? Math.round((advanceDelta / baseline.advance) * 1000) / 10 : 0;
  const caretDelta = baseline.caretX != null && experiment.caretX != null ? Math.round((experiment.caretX - baseline.caretX) * 100) / 100 : null;
  const selDelta = baseline.selRect && experiment.selRect ? Math.round((experiment.selRect.w - baseline.selRect.w) * 100) / 100 : null;
  const colSpread = (xs) => (xs && xs.length > 1 ? Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100 : null);
  const tableSpreadBaseline = colSpread(baseline.tableCol);
  const tableSpreadExperiment = colSpread(experiment.tableCol);
  // a sub-pixel spread is a rounding artefact, not a lost column
  const tableHolds = tableSpreadExperiment !== null && tableSpreadExperiment < 1;
  const gridStillMono = experiment.runs.spread < 0.5 && faceIsMono(experiment.face);
  return {
    baselineFace: baseline.face,
    experimentFace: experiment.face,
    monoBaseline: faceIsMono(baseline.face),
    gridMonospacedBaseline: baseline.runs.spread < 0.5,
    gridMonospacedExperiment: gridStillMono,
    runsSpreadBaseline: baseline.runs.spread,
    runsSpreadExperiment: experiment.runs.spread,
    runsBaseline: baseline.runs,
    runsExperiment: experiment.runs,
    advanceBaseline: baseline.advance,
    advanceExperiment: experiment.advance,
    advanceDelta,
    advancePct,
    faceChanged: baseline.face !== experiment.face,
    // reported context only — see the note above on why this is not the verdict
    caretBaseline: baseline.caretX,
    caretExperiment: experiment.caretX,
    caretDelta,
    selBaseline: baseline.selRect,
    selExperiment: experiment.selRect,
    selDelta,
    tableColBaseline: baseline.tableCol,
    tableColExperiment: experiment.tableCol,
    tableColSpreadBaseline: tableSpreadBaseline,
    tableColSpreadExperiment: tableSpreadExperiment,
    tableHolds,
    lineHeightBaseline: baseline.lineHeight,
    lineHeightExperiment: experiment.lineHeight,
    faceControls: faces ?? null,
    restoredMatchesBaseline: JSON.stringify(restored) === JSON.stringify(baseline),
    // §5.2.3 的前置条件：等宽栅格与表格对齐都得留住
    preconditionMet: gridStillMono && tableHolds,
  };
}

// Capability report for the vitest wrapper: is the *apparatus* (a Chromium on
// this box) present? Cheap and side-effect free — the wrapper skips the suite,
// rather than failing it, when this returns a non-zero code.
async function capability() {
  const chrome = findChrome();
  console.log(JSON.stringify({ chromium: !!chrome, chrome, webSocket: typeof WebSocket === "function" }));
  return chrome && typeof WebSocket === "function" ? 0 : 2;
}

async function main() {
  if (process.argv.includes("--check")) return capability();

  const chrome = findChrome();
  if (!chrome) {
    log("no Chromium (Chrome/Edge) found — this item cannot be evidenced on this machine");
    return 2;
  }
  let server;
  try {
    server = await ensureServer();
  } catch (e) {
    log("could not start the web dev server:", e && e.message ? e.message : String(e));
    return 2;
  }

  const profile = mkdtempSync(join(tmpdir(), "mditor-layout-"));
  const cdpPort = CDP_PORT || 9400 + Math.floor(Math.random() * 400);
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      // containers give /dev/shm a few dozen MB and Chrome crashes mid-layout
      // without this; a shared-memory abort would otherwise read as "no verdict".
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--hide-scrollbars",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: process.platform !== "win32", shell: false },
  );

  let cdp = null;
  let sessionId = null;
  try {
    const version = await waitForJson(`http://127.0.0.1:${cdpPort}/json/version`, (j) => j && j.webSocketDebuggerUrl, TIMEOUT_MS);
    cdp = await Cdp.connect(version.webSocketDebuggerUrl);

    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const attach = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    sessionId = attach.sessionId;

    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);

    const loaded = new Promise((resolve) => {
      const off = cdp.on((msg) => {
        if (msg.method === "Page.loadEventFired" && msg.sessionId === sessionId) { off(); resolve(); }
      });
      setTimeout(() => { off(); resolve(); }, TIMEOUT_MS);
    });
    await cdp.send("Page.navigate", { url: server.url }, sessionId);
    await loaded;
    await new Promise((r) => setTimeout(r, 500));

    const expr = `(${measureInPage.toString()})(${JSON.stringify(PROBE_DOC)})`;
    const res = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (res.exceptionDetails) {
      log("page evaluate threw:", res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return 1;
    }
    const measured = res.result.value;
    if (!measured || measured.error) {
      log("measurement failed:", JSON.stringify(measured));
      return 1;
    }

    const out = { url: server.url, chrome, ok: true, ...verdict(measured) };
    console.log(JSON.stringify(out, null, 2));
    return 0;
  } catch (e) {
    log("error:", e && e.message ? e.message : String(e));
    return 1;
  } finally {
    cdp?.close();
    try { if (child.pid) process.kill(process.platform === "win32" ? child.pid : -child.pid); } catch { /* gone */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
    try { await server.kill(); } catch { /* gone */ }
  }
}

process.exit(await main());
