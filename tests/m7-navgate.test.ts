/**
 * FR-tab-04 (B61-2): the document-lifetime gate.
 *
 * What this pins, and why the earlier suites could not: the delivery protocol is
 * queue-based (ruling 29) and the queue drain is a page-side action, so anything that
 * navigates the document can invalidate a drain that already emptied the queue. The
 * shipped build did exactly that — `configure_webview` applies the WebView2
 * accelerator hand-over, that setting only takes effect after the *next* navigation,
 * so the bridge reloads the page once per window (M6). On a cold start
 * (`mditor.exe some.md`, i.e. a double-clicked file) the drain took the path out of
 * the host queue, created a tab, and the reload threw both away: the file never
 * opened, while a *second* launch opened the very same file. Every jsdom suite stayed
 * green because the web bridge never navigates.
 *
 * So this suite tests the two things that are actually load-bearing:
 *
 *   1. the adapter's decision rule (`decideAccelReload`) including the case no exe
 *      smoke would ever reveal — a host that answers after the deadline, where
 *      navigating would destroy work already started, so the fix defers instead;
 *   2. the page's consequence: a document that is going away must leave the host
 *      queue alone, and a document that stays must not sit waiting on a decision the
 *      adapter already made.
 *
 * The exe-level half (a real cold start, a real reload, a real second launch) is
 * smoke tested on the packaged build; M7.md §2 rows #153+ own that.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import {
  createNavGate,
  decideAccelReload,
  getNavGate,
  mayDrainOpens,
  resetNavGate,
} from "../src/bridge/navGate";
import { drainFileOpenQueue, __resetFileOpenDelivery } from "../src/fs/docs";
import { useTabs } from "../src/app/stores";

function queueFileOpen(path: string): void {
  const fire = (globalThis as Record<string, unknown>).__mditor_queueFileOpen as
    | ((p: string) => void)
    | undefined;
  if (!fire) throw new Error("web bridge has no __mditor_queueFileOpen hook");
  fire(path);
}

/** Let pending microtasks/macrotasks run, bounded — no sleeps that could pass by luck. */
async function tick(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 2));
}

function openPaths(): string[] {
  return useTabs
    .getState()
    .tabs.map((t) => t.path)
    .filter((p): p is string => !!p);
}

describe("nav gate: the document's own lifetime answer", () => {
  it("only an explicit keep authorises taking paths out of the host queue", () => {
    const g = createNavGate();
    expect(g.state()).toBe("unknown");
    // `unknown` is not a licence: taking a path out of the queue before the adapter
    // can promise the document survives is the exact shape of the B61-2 bug
    expect(mayDrainOpens(g)).toBe(false);
    g.decide("navigating");
    expect(mayDrainOpens(g)).toBe(false);
  });

  it("settled() waits for the answer, and the first answer wins", async () => {
    const g = createNavGate();
    let settled = false;
    void g.settled().then(() => {
      settled = true;
    });
    await tick(2);
    expect(settled, "settled() resolved with no decision made").toBe(false);
    g.decide("keep");
    await g.settled();
    expect(settled).toBe(true);
    expect(mayDrainOpens(g)).toBe(true);
    // a later `navigating` must not flip a decision a caller may already be acting on
    g.decide("navigating");
    expect(g.state()).toBe("keep");
    expect(mayDrainOpens(g)).toBe(true);
  });
});

describe("the WebView2 accelerator rule (M6 fix × FR-tab-04)", () => {
  it("nothing to apply means this document stays, so drains may run", () => {
    const g = createNavGate();
    expect(decideAccelReload(g, false, false)).toBe("keep");
    expect(g.state()).toBe("keep");
    expect(mayDrainOpens(g)).toBe(true);
  });

  it("already applied for this window means no second reload, ever", () => {
    // the sessionStorage guard is what stops a reload loop; the gate has to see the
    // same answer, or the *second* document would block its own drains on a decision
    // nobody is going to navigate for
    const g = createNavGate();
    expect(decideAccelReload(g, true, true)).toBe("keep");
    expect(g.state()).toBe("keep");
  });

  it("a fresh hand-over reloads once and tells the page first", () => {
    const g = createNavGate();
    expect(decideAccelReload(g, true, false)).toBe("reload");
    // the point of ordering: the gate says `navigating` **before** the caller
    // navigates, so the drain and session restore are already standing down when the
    // document dies — there is no window in which a drain could empty the queue and
    // then lose its tabs
    expect(g.state()).toBe("navigating");
    expect(mayDrainOpens(g)).toBe(false);
  });

  it("a late answer defers the fix rather than destroying started work", () => {
    // the deadline answered `keep`, so opens may already be in flight; navigating
    // now would kill them. A deferred accelerator hand-over is cosmetic; a lost file
    // argument is not — so the fix waits for the next launch.
    const g = createNavGate();
    g.decide("keep");
    expect(decideAccelReload(g, true, false)).toBe("deferred");
    expect(g.state()).toBe("keep");
    expect(mayDrainOpens(g)).toBe(true);
  });
});

describe("the drain obeys the document decision (B61-2 regression)", () => {
  let b: ReturnType<typeof createWebBridge>;
  beforeEach(() => {
    __resetFileOpenDelivery();
    b = createWebBridge({ seed: { "a.md": "alpha\n", "b.md": "beta\n" } });
    setBridge(b);
    useTabs.getState().closeAll();
  });

  it("a document that is going away leaves the host queue untouched", async () => {
    // the exact shipped-build sequence, in the order the exe really ran it:
    // path in the queue → drain starts → adapter decides to navigate.
    const g = resetNavGate();
    queueFileOpen("/Root/a.md");
    const drain = drainFileOpenQueue();
    await tick(2);
    expect(decideAccelReload(g, true, false)).toBe("reload");
    expect(await drain).toBe(0);
    // nothing opened, and — the load-bearing half — the queue was never emptied, so
    // the reloaded document finds the request instead of an empty shell
    expect(openPaths()).toEqual([]);
    expect(await b.takePendingOpens()).toEqual(["/Root/a.md"]);
  });

  it("a drain does not consume the queue while the answer is still unknown", async () => {
    const g = resetNavGate();
    queueFileOpen("/Root/a.md");
    const drain = drainFileOpenQueue();
    await tick(3);
    // waiting, not failing: the queue still holds the path while no answer exists
    expect(g.state()).toBe("unknown");
    g.decide("keep");
    expect(await drain).toBe(1);
    expect(openPaths()).toEqual(["/Root/a.md"]);
  });

  it("the web bridge answers keep up front, so dev and tests never wait", async () => {
    // guard against the fix becoming a new bug: if a bridge that never navigates left
    // the gate unanswered, session restore and delivery would hang in dev
    expect(getNavGate().state()).toBe("keep");
    queueFileOpen("/Root/a.md");
    expect(await drainFileOpenQueue()).toBe(1);
  });

  it("a cold start re-drained after the reload still opens the file exactly once", async () => {
    // the whole point of the gate: the first document declines, the second one
    // delivers. Both are modelled here, because the reload itself is a browser action
    // no jsdom test can perform — but the *consequence* the fix depends on is.
    const g1 = resetNavGate();
    queueFileOpen("/Root/a.md");
    expect(decideAccelReload(g1, true, false)).toBe("reload");
    expect(await drainFileOpenQueue()).toBe(0);

    // "reload": a fresh JS context — new gate, new drain singleton, same host queue
    const g2 = resetNavGate();
    __resetFileOpenDelivery();
    expect(decideAccelReload(g2, false, true)).toBe("keep");
    expect(await drainFileOpenQueue()).toBe(1);
    expect(openPaths()).toEqual(["/Root/a.md"]);
    expect(await drainFileOpenQueue()).toBe(0);
  });

  it("the gate never leaks a rejection into the drain", async () => {
    const g = resetNavGate();
    queueFileOpen("/Root/nope.md");
    g.decide("keep");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // a missing file is still a total promise (ruling 31: it must not hang a caller)
      expect(await drainFileOpenQueue()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
