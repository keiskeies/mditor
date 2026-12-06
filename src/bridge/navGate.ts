/**
 * FR-tab-04 (B61-2): a document-lifetime gate answering one question —
 * **「will this JS context survive long enough to keep what it opens?」**
 *
 * The bug it fixes: `configure_webview` hands the WebView2 browser-accelerator keys
 * over to MDitor, and that setting only takes effect after the *next* navigation, so
 * the Tauri bridge reloads the page exactly once per window (M6). The FR-tab-04 queue
 * drain is a page-side action and used to race that reload: it took the cold-start
 * path out of the host queue, created the tab, and the reload then threw the whole JS
 * context away — queue empty, tab gone, nothing ever asks again. A cold start
 * (`mditor.exe some.md`, i.e. a double-clicked file) opened nothing while a *second*
 * launch opened the very same file: an asymmetry inside one FR.
 *
 * The gate removes the race by construction instead of hoping for an ordering:
 * a drain waits for the adapter's answer before taking anything out of the queue, and
 * an adapter that decided to navigate gets a flat "no". So the host queue — the single
 * authority for these paths (ruling 29) — is never emptied by a context that cannot
 * use what it took, and the reloaded document finds the request still waiting.
 *
 * Module singleton (not a bridge member) on purpose: the state belongs to the
 * document, not to an adapter object, and every layer — adapter, drain, session
 * restore — has to see the same answer without threading it through call signatures.
 */

/** `unknown` = the adapter has not answered yet; `navigating` = this document dies. */
export type NavState = "unknown" | "keep" | "navigating";

export interface NavGate {
  /** current answer; `unknown` until the adapter decides */
  state(): NavState;
  /** resolves as soon as there is an answer — any answer */
  settled(): Promise<void>;
  /** the adapter reports its decision; the first answer wins, later ones are ignored */
  decide(next: Exclude<NavState, "unknown">): void;
}

export function createNavGate(): NavGate {
  let state: NavState = "unknown";
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    state: () => state,
    settled: () => settled,
    decide: (next) => {
      // first answer wins: once a drain has been allowed (or refused) the decision
      // must not flip under a caller that is already acting on it
      if (state !== "unknown") return;
      state = next;
      settle();
    },
  };
}

let gate = createNavGate();

/** The one gate for this document. */
export function getNavGate(): NavGate {
  return gate;
}

/** Replace the gate — only for tests that need to observe the `unknown` state. */
export function resetNavGate(): NavGate {
  gate = createNavGate();
  return gate;
}

/**
 * Whether queued file opens may be taken **out of the host queue** right now.
 * Only an explicit `keep` says yes: `unknown` would take them before the adapter can
 * promise the document survives, and `navigating` means the tabs would die with this
 * context. Either would empty the queue for nobody.
 */
export function mayDrainOpens(gate: NavGate = getNavGate()): boolean {
  return gate.state() === "keep";
}

/**
 * What the adapter should do about the WebView2 accelerator fix (M6): the setting
 * only takes effect after the next navigation, so applying it means reloading the
 * page — i.e. killing this document.
 *
 * Three answers, and the third one is the one that keeps a build honest:
 *
 * - `keep` — nothing to apply (host refused, or already applied for this window),
 *   this document survives, drains may run;
 * - `reload` — the caller must set its one-shot guard and navigate; the gate already
 *   says `navigating`, so the queue drain and session restore are standing down;
 * - `deferred` — the deadline already answered `keep` and work may already be in
 *   flight, so navigating now would destroy it. The fix waits for the next launch:
 *   a deferred accelerator hand-over is a cosmetic loss, a lost file argument is not.
 *
 * Kept as a pure function over a gate so the whole rule — including the `deferred`
 * case, which is invisible to any test that only exercises the web bridge — can be
 * pinned without shipping a test-only copy of the adapter.
 */
export type AccelDecision = "keep" | "reload" | "deferred";

export function decideAccelReload(
  gate: NavGate,
  applied: boolean,
  alreadyReloaded: boolean,
): AccelDecision {
  if (!applied || alreadyReloaded) {
    gate.decide("keep");
    return "keep";
  }
  if (gate.state() !== "unknown") return "deferred";
  gate.decide("navigating");
  return "reload";
}
