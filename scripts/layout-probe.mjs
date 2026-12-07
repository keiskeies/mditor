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
 *   1. the baseline live lines are monospaced (the grid the caret rides) — three
 *      10-character runs of *distinct* glyphs are pixel-identical;
 *   2. applying the §5.3.2 reading stack makes those runs differ, i.e. the grid
 *      the caret rides stops existing;
 *   3. a table's source column, aligned to the pixel at baseline, scatters —
 *      which breaks 「表格在直出中保持等宽对齐」, a *standing* §5.2.3 rule.
 *   It also reverses the override and checks the geometry snaps back, so the
 *   result is a real measurement and not a one-way perturbation.
 *
 * CodeMirror's caret x is measured and reported, but is NOT part of the verdict;
 * see the note above `verdict()` for why that reading measures the injection
 * method rather than the feature.
 *
 * Exit codes (the vitest wrapper keys off these):
 *   0  the harness ran and produced measurements (regardless of the verdict);
 *   2  this machine cannot run it (no Chromium, or the app cannot be served);
 *   1  the harness ran but failed to reach a measurable state.
 */
import { reportCapability, openSession, evaluate } from "./browser-harness.mjs";

/* ------------------------------ arg parsing ------------------------------ */

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
// Opt-in only: with no `--url` the harness serves the app itself. Port 1420 is
// `npm run dev:web`, and borrowing whatever that process has cached is how a probe
// ends up certifying a stale bundle (see `ensureServer` in browser-harness.mjs).
const URL_APP = arg("--url", null);
const TIMEOUT_MS = Number(arg("--timeout", "45000"));

const log = (...a) => console.error("[layout-probe]", ...a);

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
    const measured = await evaluate(session, measureInPage, PROBE_DOC);
    if (!measured || measured.error) {
      log("measurement failed:", JSON.stringify(measured));
      return 1;
    }
    console.log(JSON.stringify({ url: session.url, chrome: session.chrome, ok: true, ...verdict(measured) }, null, 2));
    return 0;
  } catch (e) {
    log("error:", e && e.message ? e.message : String(e));
    return 1;
  } finally {
    await session.dispose();
  }
}

process.exit(await main());
