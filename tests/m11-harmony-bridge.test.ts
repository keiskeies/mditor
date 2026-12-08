/**
 * M11 contract: the HarmonyOS bridge must implement MBridge (§3.4).
 *
 * Three halves must agree:
 *   1. `src/bridge/index.ts`      — the MBridge interface (the contract)
 *   2. `src/bridge/harmony.ts`    — the page-side adapter around the ETS proxy
 *   3. `platform/harmony/.../model/bridge.ets` — the ETS host implementation
 *
 * ArkWeb's `javaScriptProxy` only exposes methods listed in `methodList`
 * (the `BRIDGE_METHODS` export), so the ETS side can be cross-checked
 * mechanically: every MBridge method except the page-local `onEvent`
 * must appear in BRIDGE_METHODS *and* as a class method in bridge.ets.
 *
 * The adapter itself is functionally exercised against a mock proxy:
 * promise marshalling, error wrapping into BridgeError, the `__mditorEmit`
 * event sink, and the sync `assetUrl` path.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setBridge, BridgeError, type MBridge } from "../src/bridge/index";
import { createHarmonyBridge, isHarmonyEnv } from "../src/bridge/harmony";
import bridgeEts from "../platform/harmony/entry/src/main/ets/model/bridge.ets?raw";
import indexSrc from "../src/bridge/index.ts?raw";

/** Method names declared on the MBridge interface, in source order. */
function mbridgeMethods(): string[] {
  const body = indexSrc.slice(
    indexSrc.indexOf("export interface MBridge"),
    indexSrc.indexOf("let impl")
  );
  const re = /^\s{2}([a-zA-Z]+)(\??\()|^\s{2}([a-zA-Z]+)(\??):/gm;
  const names: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const name = m[1] ?? m[3];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

describe("m11: HarmonyOS bridge honors the MBridge contract", () => {
  const methods = mbridgeMethods();
  const PAGE_LOCAL = ["onEvent"];

  it("MBridge really declares 36 methods (regression canary on the extractor)", () => {
    expect(methods).toContain("appInfo");
    expect(methods).toContain("takePendingOpens");
    // F-18 added `readBinary`, the mirror of `writeBinary` (HTML export inlining).
    expect(methods).toContain("readBinary");
    // R-07 (《03》 插入图片) added `openImageFile`, the mirror of `openMarkdownFile`
    // (35 -> 36): every host implements it, so the canary must count it.
    expect(methods).toContain("openImageFile");
    expect(methods.length).toBe(36);
  });

  it("the ETS BRIDGE_METHODS list covers every non-page-local MBridge method", () => {
    const listMatch = bridgeEts.match(/export const BRIDGE_METHODS: string\[\] = \[([\s\S]*?)\];/);
    expect(listMatch, "BRIDGE_METHODS not found in bridge.ets").not.toBeNull();
    const body = listMatch?.[1] ?? "";
    const listed = Array.from(body.matchAll(/'([a-zA-Z]+)'/g)).map((m) => m[1]);
    for (const name of methods) {
      if (PAGE_LOCAL.includes(name)) continue;
      expect(listed, `bridge.ets BRIDGE_METHODS is missing '${name}'`).toContain(name);
    }
  });

  it("the ETS class implements every proxied method by name", () => {
    for (const name of methods) {
      if (PAGE_LOCAL.includes(name)) continue;
      const decl = new RegExp(`^\\s{2}(?:async\\s+)?${name}\\s*\\(`, "m");
      expect(bridgeEts, `bridge.ets has no method '${name}'`).toMatch(decl);
    }
  });

  it("the page adapter exposes the same method surface as MBridge", async () => {
    const mod = await import("../src/bridge/harmony");
    // Compile-time guard: the factory result must satisfy MBridge *structurally*.
    const b: MBridge = mod.createHarmonyBridge();
    for (const name of methods) {
      expect(typeof (b as never)[name], `harmony adapter missing '${name}'`).toBe("function");
    }
  });

  it("the install order is tauri -> harmony -> web (harmony before the dev fallback)", async () => {
    const installSrc = (await import("../src/bridge/install.ts?raw")).default;
    // Match the *call sites* (with parens), not the import lines.
    const t = installSrc.indexOf("isTauriEnv()");
    const h = installSrc.indexOf("isHarmonyEnv()");
    const w = installSrc.indexOf("createWebBridge(");
    expect(t).toBeGreaterThan(-1);
    expect(h).toBeGreaterThan(t);
    expect(w).toBeGreaterThan(h);
  });
});

describe("m11: harmony adapter wraps the ETS proxy (mock proxy in jsdom)", () => {
  let calls: Array<[string, unknown[]]>;
  let proxy: Record<string, unknown>;

  beforeEach(() => {
    calls = [];
    proxy = {
      appInfo: () => Promise.resolve({ version: "0.1.0", platform: "harmony", uiMode: "mobile" }),
      listDir: (p: string) => Promise.resolve([{ name: "a.md", path: p + "/a.md", dir: false, size: 2, mtimeMs: 1 }]),
      readFile: () => Promise.resolve({ text: "hi", mtimeMs: 2, size: 2, eol: "crlf", hadBom: true }),
      writeFile: (_p: string, _t: string, eol?: string) => Promise.resolve({ mtimeMs: eol === "crlf" ? 9 : 8 }),
      assetUrl: (p: string) => `harmony-url:${p}`,
      remove: () => {
        throw new Error("busy");
      },
      takePendingOpens: () => Promise.resolve(["file://docs/x.md"]),
    };
    for (const key of Object.keys(proxy)) {
      const orig = proxy[key] as (...a: unknown[]) => unknown;
      proxy[key] = (...a: unknown[]) => {
        calls.push([key, a]);
        return orig(...a);
      };
    }
    (window as unknown as { mditorBridge?: unknown }).mditorBridge = proxy;
  });

  afterEach(() => {
    delete (window as unknown as { mditorBridge?: unknown }).mditorBridge;
    delete (window as unknown as { __mditorEmit?: unknown }).__mditorEmit;
  });

  it("isHarmonyEnv() keys off the injected proxy", () => {
    expect(isHarmonyEnv()).toBe(true);
  });

  it("proxies async calls and passes arguments through verbatim", async () => {
    const b = createHarmonyBridge();
    const info = await b.appInfo();
    expect(info.uiMode).toBe("mobile");
    const entries = await b.listDir("/docs");
    expect(entries[0]?.name).toBe("a.md");
    expect(calls.find(([n]) => n === "listDir")?.[1]).toEqual(["/docs"]);
  });

  it("normalizes eol/hadBom on readFile like the tauri adapter", async () => {
    const b = createHarmonyBridge();
    const r = await b.readFile("/docs/a.md");
    expect(r.eol).toBe("crlf");
    expect(r.hadBom).toBe(true);
  });

  it("passes eol/bom through to the proxy on writeFile", async () => {
    const b = createHarmonyBridge();
    const r = await b.writeFile("/a.md", "x", "crlf", true);
    expect(r.mtimeMs).toBe(9);
  });

  it("assetUrl is synchronous", () => {
    const b = createHarmonyBridge();
    expect(b.assetUrl("/img.png")).toBe("harmony-url:/img.png");
  });

  it("maps proxy throws to BridgeError('Io', msg)", async () => {
    const b = createHarmonyBridge();
    await expect(b.remove("/a.md")).rejects.toBeInstanceOf(BridgeError);
    await expect(b.remove("/a.md")).rejects.toMatchObject({ code: "Io", message: "busy" });
  });

  it("the __mditorEmit sink fans out to all listeners and unsubscribes", () => {
    const b = createHarmonyBridge();
    const seenA: string[] = [];
    const seenB: string[] = [];
    const offA = b.onEvent((e) => seenA.push(e.kind));
    b.onEvent((e) => seenB.push(e.kind));
    const emit = (window as unknown as { __mditorEmit: (j: string) => void }).__mditorEmit;
    expect(typeof emit).toBe("function");
    emit(JSON.stringify({ kind: "app:file-open" }));
    expect(seenA).toEqual(["app:file-open"]);
    expect(seenB).toEqual(["app:file-open"]);
    offA();
    emit(JSON.stringify({ kind: "app:file-open" }));
    expect(seenA.length).toBe(1); // A unsubscribed; still exactly the first event
    expect(seenB.length).toBe(2);
  });

  it("the sink survives malformed JSON and a throwing listener", () => {
    const b = createHarmonyBridge();
    const good: string[] = [];
    b.onEvent(() => { throw new Error("listener blew up"); });
    b.onEvent((e) => good.push(e.kind));
    const emit = (window as unknown as { __mditorEmit: (j: string) => void }).__mditorEmit;
    emit("{not json");
    emit(JSON.stringify({ kind: "app:folder-open", path: "/x" }));
    expect(good).toEqual(["app:folder-open"]);
  });

  it("takePendingOpens returns the host queue verbatim", async () => {
    const b = createHarmonyBridge();
    expect(await b.takePendingOpens()).toEqual(["file://docs/x.md"]);
  });

  it("setBridge(createHarmonyBridge()) installs cleanly (boot-path parity)", async () => {
    const b = createHarmonyBridge();
    setBridge(b);
    const info = await (await import("../src/bridge/index")).bridge().appInfo();
    expect(info.platform).toBe("harmony");
  });
});
