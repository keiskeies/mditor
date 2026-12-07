/*
 * Shared real-browser harness for the out-of-band forensic probes.
 *
 * Why this exists: several claims in 《01》 are settled by *rendering*, not by the
 * DOM tree — glyph advance, whether a focus ring is actually painted, whether a
 * clipping edge cuts it. jsdom cannot answer any of them (`tests/setup.ts` pins
 * `getClientRects`; `css: false` means no stylesheet is applied at all), and for
 * years the docs recorded that as 「本机无法取证」. That premise is false: a
 * Chromium engine ships on the developer machine, and CDP speaks over Node's
 * built-in global `WebSocket`, so a probe needs **no new dependency** — not in
 * the shipped product, not in devDependencies.
 *
 * Two rules this file exists to enforce, because both were learned the hard way:
 *
 *   - **Serve in-process.** Booting vite through `createServer` and closing it via
 *     `server.close()` cannot orphan a listener; spawning `npm run dev:web` did.
 *   - **Report "no apparatus" distinctly from "measured nothing".** Exit 2 means
 *     this machine cannot run the probe (skip); a probe that ran and produced no
 *     reading is a failure (exit 1). Collapsing the two is how a broken probe
 *     issues a green certificate.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

export function findChrome() {
  for (const p of CHROME_CANDIDATES) if (existsSync(p)) return p;
  return null;
}

/** The wrapper skips a suite only when this says the apparatus is absent. */
export function reportCapability() {
  const chrome = findChrome();
  console.log(JSON.stringify({ chromium: !!chrome, chrome, webSocket: typeof WebSocket === "function" }));
  return chrome && typeof WebSocket === "function" ? 0 : 2;
}

/**
 * `localhost`, not `127.0.0.1`: vite's dev server binds the dual-stack loopback,
 * and on Windows a literal-IPv4 fetch can be refused while the hostname resolves.
 * The in-process server below binds IPv4 explicitly, so fetch and Chrome agree.
 */
const FALLBACK_URL = "http://localhost:1420/";

/**
 * Serve the app **in-process** unless a URL is handed in explicitly.
 *
 * The earlier shape here was `if (await reachable(url)) reuse it`. That silently
 * made every reading depend on whatever process happened to hold port 1420. It
 * cost a false green: a dev server started before an out-of-band stylesheet edit
 * had stopped picking the file up, so the probe measured the *pre-edit* CSS, the
 * negative control "passed", and the mutation we ran to prove the gate bites
 * looked inert. The gate was green because the harness measured a stranger.
 * Port 1420 belongs to `npm run dev:web` — a human's server — so a probe may not
 * borrow it by default.
 *
 * `url` therefore means "measure *this* server", opt-in via the probes' `--url`.
 * Equivalent for everything the probes assert: no `.env*` exists, `vite.config.ts`
 * carries no mode-specific logic, and `src` reads one env flag
 * (`import.meta.env.DEV`, `src/main.tsx:31`) which an in-process dev server also
 * sets — but that is a claim about today's tree, and an explicit `--url` keeps the
 * deliberate hand-off to a live server possible without making it the default.
 */
export async function ensureServer(url = null) {
  if (url) return { url, kill: async () => {}, external: true };
  const { createServer } = await import("vite");
  const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
  const server = await createServer({ configFile, logLevel: "silent", server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false } });
  await server.listen();
  return { url: server.resolvedUrls?.local?.[0] ?? FALLBACK_URL, kill: () => server.close(), external: false };
}

export class Cdp {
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

/**
 * Launch the engine, serve the app, navigate, and hand back a session.
 *
 * `dispose()` is idempotent and safe to call from a `finally`: the profile
 * directory is removed and the browser is killed by process group on POSIX,
 * because a headless Chrome that survives a probe leaks a profile into tmp on
 * every CI run.
 *
 * @returns {Promise<{cdp: Cdp, sessionId: string, url: string, chrome: string, dispose: () => Promise<void>}>}
 */
export async function openSession({ url = null, viewport = { width: 1280, height: 900 }, timeoutMs = 45000 } = {}) {
  const chrome = findChrome();
  if (!chrome) {
    const e = new Error("no Chromium (Chrome/Edge) found");
    e.noApparatus = true;
    throw e;
  }
  let server;
  try {
    server = await ensureServer(url);
  } catch (e) {
    const err = new Error(`could not serve the app: ${e && e.message ? e.message : String(e)}`);
    err.noApparatus = true;
    throw err;
  }

  const profile = mkdtempSync(join(tmpdir(), "mditor-probe-"));
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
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
  const dispose = async () => {
    cdp?.close();
    try { if (child.pid) process.kill(process.platform === "win32" ? child.pid : -child.pid); } catch { /* gone */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
    try { await server.kill(); } catch { /* gone */ }
  };

  try {
    const version = await waitForJson(`http://127.0.0.1:${cdpPort}/json/version`, (j) => j && j.webSocketDebuggerUrl, timeoutMs);
    cdp = await Cdp.connect(version.webSocketDebuggerUrl);
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    sessionId = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;

    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false }, sessionId);

    const loaded = new Promise((resolve) => {
      const off = cdp.on((msg) => {
        if (msg.method === "Page.loadEventFired" && msg.sessionId === sessionId) { off(); resolve(); }
      });
      setTimeout(() => { off(); resolve(); }, timeoutMs);
    });
    await cdp.send("Page.navigate", { url: server.url }, sessionId);
    await loaded;
    await new Promise((r) => setTimeout(r, 500));

    return { cdp, sessionId, url: server.url, chrome, dispose };
  } catch (e) {
    await dispose();
    throw e;
  }
}

/**
 * Resize the page a session is already showing.
 *
 * A second `Emulation.setDeviceMetricsOverride` replaces the first, so a probe can
 * reach a different breakpoint without paying for another browser launch — and the
 * app's own `matchMedia` listeners fire, which is what actually switches the layout.
 * Resizing the OS window instead would change nothing the app can see.
 */
export async function setViewport(session, viewport) {
  await session.cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false }, session.sessionId);
}

/**
 * Reload a session's page and wait for it to settle.
 *
 * A probe that measures several app states in one page load inherits the previous
 * state: a settings panel left mounted makes the next surface's focus order longer,
 * its element count higher, and its verdict about a surface the user never saw. Where
 * a scenario is supposed to start from the app's own default, say so by reloading.
 */
export async function reload(session, timeoutMs = 45000) {
  const loaded = new Promise((resolve) => {
    const off = session.cdp.on((msg) => {
      if (msg.method === "Page.loadEventFired" && msg.sessionId === session.sessionId) {
        off();
        resolve();
      }
    });
    setTimeout(() => {
      off();
      resolve();
    }, timeoutMs);
  });
  await session.cdp.send("Page.navigate", { url: session.url }, session.sessionId);
  await loaded;
  await new Promise((r) => setTimeout(r, 400));
}

/** Evaluate an in-page async function with JSON arguments and return its value. */
export async function evaluate(session, fn, ...args) {
  const expr = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  const res = await session.cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, session.sessionId);
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  }
  return res.result.value;
}

/**
 * A real key press, not a synthetic `KeyboardEvent`. Chromium decides
 * `:focus-visible` from how the user last interacted, and only an input-domain
 * event counts — `el.dispatchEvent(new KeyboardEvent(...))` moves nothing and,
 * worse, would let a probe report a focus ring that no keyboard user ever sees.
 */
export async function pressKey(session, key, code, keyCode) {
  const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await session.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base }, session.sessionId);
  await session.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, session.sessionId);
}
