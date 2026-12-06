/**
 * Packaging contract: the frontend's assumptions about the Tauri shell must
 * match what the shell actually ships.
 *
 * Why this exists: preview images go through `convertFileSrc` (FR-pv-03), which
 * produces `http://asset.localhost/...` URLs. That only works if the shell
 * enables the asset protocol — CSP allowing `asset:` is not enough, and the Rust
 * side needs the `protocol-asset` cargo feature. The exe rendered every relative
 * image as a broken icon while every jsdom test stayed green, because the web
 * bridge never touches the asset protocol at all. A CSP typo or a leftover empty
 * `beforeBuildCommand` is equally invisible to the JS suite.
 *
 * Read via JSON imports (not node:fs): the test project is browser-shaped and
 * deliberately has no @types/node, and `resolveJsonModule` already covers this.
 */
import { describe, it, expect } from "vitest";
import confJson from "../src-tauri/tauri.conf.json";
import capJson from "../src-tauri/capabilities/default.json";
// vite's `?raw` suffix: the only way to read a non-JSON build file from a test
// project that intentionally has no @types/node
import cargoToml from "../src-tauri/Cargo.toml?raw";
import libRs from "../src-tauri/src/lib.rs?raw";
import commandsMod from "../src-tauri/src/commands/mod.rs?raw";
import bridgeTauri from "../src/bridge/tauri.ts?raw";

interface TauriConf {
  identifier: string;
  build: { beforeBuildCommand: string; frontendDist: string; devUrl?: string };
  app: {
    security?: {
      csp?: string;
      assetProtocol?: { enable?: boolean; scope?: unknown[] };
    };
    windows?: { label?: string }[];
  };
  bundle?: { active?: boolean; targets?: string[] };
}

interface Capability {
  windows?: string[];
  permissions?: string[];
}

// cast, not a literal type: the point is to *assert* the shape at runtime, so a
// missing key shows up as a readable test failure rather than a compile error
// buried in an unrelated typecheck run.
const conf = confJson as unknown as TauriConf;
const cap = capJson as unknown as Capability;

function directive(csp: string, name: string): string | undefined {
  return csp
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(name + " "));
}

describe("tauri.conf.json contract (FR-pv-03, §7.6)", () => {
  it("enables the asset protocol so relative preview images load", () => {
    const ap = conf.app.security?.assetProtocol;
    expect(ap, "app.security.assetProtocol must exist: convertFileSrc needs it").toBeTruthy();
    expect(ap!.enable).toBe(true);
    expect(Array.isArray(ap!.scope) && ap!.scope!.length).toBeGreaterThan(0);
  });

  it("CSP lets images come from the asset protocol", () => {
    const imgSrc = directive(conf.app.security?.csp ?? "", "img-src");
    expect(imgSrc, "img-src directive missing").toBeTruthy();
    expect(imgSrc).toContain("asset:");
    // WebView2 addresses the asset protocol through this host
    expect(imgSrc).toContain("http://asset.localhost");
    // data: is needed by the broken-image placeholder
    expect(imgSrc).toContain("data:");
  });

  it("CSP still forbids inline/remote scripts (§7.6 security baseline)", () => {
    const csp = conf.app.security?.csp ?? "";
    expect(directive(csp, "script-src")).toBe("script-src 'self'");
    expect(csp).not.toContain("unsafe-eval");
    // styles need 'unsafe-inline' for the mditor-al-* table hooks + katex
    expect(directive(csp, "style-src")).toContain("'unsafe-inline'");
  });

  it("the release build actually rebuilds the frontend", () => {
    // A leftover "" (used once to embed an unminified dist for debugging) makes
    // `tauri build` ship whatever dist/ happens to contain — silently stale.
    expect(conf.build.beforeBuildCommand).toBe("npm run build");
    expect(conf.build.frontendDist).toBe("../dist");
  });

  it("packaging targets and identity are unchanged", () => {
    expect(conf.bundle?.active).toBe(true);
    expect(conf.bundle?.targets).toContain("nsis");
    expect(conf.identifier).toBe("app.mditor");
    expect(conf.app.windows?.[0]?.label).toBe("main");
  });
});

describe("capability + cargo contract", () => {
  it("the main window keeps core defaults and no fs-plugin scope", () => {
    expect(cap.windows).toContain("main");
    expect(cap.permissions).toContain("core:default");
    // every file IO goes through our own audited Rust commands, so granting the
    // fs plugin's scope would only widen the attack surface
    expect((cap.permissions ?? []).filter((p) => p.startsWith("fs:"))).toEqual([]);
  });

  it("the Rust side compiles the asset protocol (protocol-asset feature)", () => {
    // cargo-level counterpart of the two checks above: without this feature
    // tauri never registers the `asset:` scheme, so assetProtocol+scope in
    // tauri.conf.json are silently ignored.
    expect(cargoToml).toMatch(/tauri\s*=\s*\{[^}]*features\s*=\s*\[[^\]]*"protocol-asset"/);
  });
});

describe("FR-file-08 close-guard handshake across the language boundary", () => {
  // The dirty guard is only real if the *shell* vetoes CloseRequested and the
  // page actually hears about it. Two independent edits (Rust event name, TS
  // listener name) have to spell the same string; jsdom never compiles the Rust
  // side, and cargo never loads the page, so the assertion has to be textual.
  it("the capability still grants the window + dialog powers the guard needs", () => {
    // setTitle (the `*` marker), close (the programmatic close after the guard),
    // setFocus (re-focus after a cancel), and the confirm fallback.
    for (const p of ["core:window:allow-set-title", "core:window:allow-close", "core:window:allow-set-focus"])
      expect(cap.permissions, `${p} must stay granted for FR-file-08`).toContain(p);
    expect(cap.permissions).toContain("dialog:default");
  });

  it("the shell vetoes CloseRequested and names the event the bridge listens for", () => {
    expect(libRs).toMatch(/WindowEvent::CloseRequested\s*\{\s*api,\s*\.\.\s*\}\s*=>/);
    expect(libRs).toMatch(/api\.prevent_close\(\)/);
    // the emit string and the listen string must be byte-identical
    const emitted = libRs.match(/window\.emit\("([^"]+)"/);
    expect(emitted, "shell must emit a close-request event").toBeTruthy();
    const listened = bridgeTauri.match(/listen<[^>]*>\("([^"]+)",\s*\(\)\s*=>\s*\{[\s\S]{0,120}app:close-request/);
    expect(listened, "bridge must forward a close-request event").toBeTruthy();
    expect(listened![1]).toBe(emitted![1]);
    // the claim is released on Destroyed so a reopened window can be closed again
    expect(libRs).toMatch(/WindowEvent::Destroyed\s*=>\s*st\.clear_close\(label\)/);
  });

  it("close_window arms the release before Window::close (which re-raises CloseRequested)", () => {
    const body = commandsMod.match(/pub fn close_window\([\s\S]*?\n\}/);
    expect(body, "close_window command must exist").toBeTruthy();
    const arm = body![0].indexOf("allow_close");
    // rustfmt is free to break the method chain, so match the call, not one line
    const close = body![0].search(/window\s*\.?\s*[\r\n\s]*\.?\s*close\(\)/);
    expect(arm).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(-1);
    expect(arm, "allow_close must happen *before* window.close()").toBeLessThan(close);
    // and the cancel path exists so the page can release a veto after 取消
    expect(commandsMod).toMatch(/pub fn cancel_window_close\(/);
    expect(commandsMod).toMatch(/state\.abort_close\(/);
    // and the heartbeat, without which the stall hatch would close a window
    // whose prompt is merely still open (i.e. it would eat the guard)
    expect(commandsMod).toMatch(/pub fn touch_window_close\(/);
    expect(commandsMod).toMatch(/state\.touch_close\(/);
    expect(libRs).toMatch(/commands::close_window,/);
    expect(libRs).toMatch(/commands::cancel_window_close,/);
    expect(libRs).toMatch(/commands::touch_window_close,/);
    // the hatch only fires for a claim that is both pending *and* overdue
    expect(libRs).toMatch(/st\.close_is_pending\(label\)\s*&&\s*state::close_stalled/);
  });

  it("the page answers with closeWindow / cancelWindowClose / touchWindowClose", () => {
    expect(bridgeTauri).toMatch(/async cancelWindowClose\(\)\s*\{[\s\S]{0,80}call<null>\("cancel_window_close"\)/);
    expect(bridgeTauri).toMatch(/async touchWindowClose\(\)\s*\{[\s\S]{0,80}call<null>\("touch_window_close"\)/);
    expect(bridgeTauri).toMatch(/async setTitle\(title\)\s*\{[\s\S]{0,200}setTitle\(title\)/);
  });
});
