/**
 * Regression tests for the release-build preview crash (M4 exe smoke).
 *
 * Symptom: the packaged app showed a blank window; the only clue was
 * `plugin.apply is not a function` inside `MarkdownIt.use`. Cause: every
 * markdown-it plugin in this app is CommonJS, but they are authored
 * differently (`module.exports = fn` vs the TS-compiled
 * `exports.default = fn` + `__esModule`), and the release bundler hands us a
 * *namespace object* where the test bundler had already unwrapped `.default`.
 *
 * Vitest can never reproduce that difference, so what is tested here is the
 * contract that keeps the app alive regardless of how a bundle resolves a
 * module: plugins are resolved structurally, a plugin that cannot be resolved
 * costs one feature and not the pane, and a preview that throws during render
 * leaves the editor usable.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

import { resolvePlugin, installPluginSafe } from "../src/preview/pluginInterop";
import { applyMath } from "../src/preview/math";
import * as katexPluginNs from "@vscode/markdown-it-katex";
import { getMarkdownIt, clearPreviewCache } from "../src/preview/renderer";
import { PaneErrorBoundary, RootErrorBoundary } from "../src/app/errorBoundary";
import { paintBootFailure } from "../src/app/bootFallback";

/** stand-in for a markdown-it instance: only `use` matters here */
function fakeMd() {
  const used: unknown[] = [];
  return {
    used,
    use(plugin: unknown) {
      // this mirrors markdown-it's own check, which is what threw in the exe
      if (typeof plugin !== "function") throw new TypeError("plugin.apply is not a function");
      used.push(plugin);
      return this;
    },
  };
}

describe("plugin interop: CJS plugin shapes must resolve", () => {
  it("resolves a plain module.exports = fn", () => {
    const fn = () => {};
    expect(resolvePlugin(fn)).toBe(fn);
  });

  it("unwraps the TS-compiled CJS shape (exports.default + __esModule)", () => {
    const fn = () => {};
    const ns = { __esModule: true, default: fn };
    expect(resolvePlugin(ns)).toBe(fn);
  });

  it("unwraps the namespace object a bundler keeps when it does NOT unwrap .default", () => {
    // this is the exact release-build shape: the module wrapper is the exports
    // object, and `ns.default` is that same object rather than the function
    const fn = () => {};
    const exportsObj: Record<string, unknown> = { __esModule: true };
    exportsObj["default"] = fn;
    const ns = { default: exportsObj };
    expect(resolvePlugin(ns)).toBe(fn);
  });

  it("stops at a cycle instead of looping forever", () => {
    const cyc: Record<string, unknown> = { __esModule: true };
    cyc["default"] = cyc;
    expect(() => resolvePlugin(cyc)).toThrow(/interop/);
  });

  it("rejects a module that never yields a function", () => {
    expect(() => resolvePlugin({ __esModule: true, default: { nope: 1 } })).toThrow(/interop/);
    expect(() => resolvePlugin(undefined)).toThrow(/interop/);
  });
});

describe("plugin install: a bad plugin costs one feature, not the pane", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("installPluginSafe returns false and warns instead of throwing", () => {
    const md = fakeMd();
    expect(installPluginSafe(md as never, "broken", { __esModule: true, default: 42 })).toBe(false);
    expect(md.used).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toMatch(/interop/);
  });

  it("installPluginSafe installs a good plugin and passes options through", () => {
    const md = fakeMd();
    const opts = { enabled: true };
    expect(installPluginSafe(md as never, "good", { default: () => {} }, opts)).toBe(true);
    expect(md.used).toEqual([expect.any(Function)]);
  });

  it("the real katex plugin resolves to a callable (the release-build shape)", () => {
    // this is the exact regression: the packaged app handed markdown-it a
    // namespace object and `MarkdownIt.use` threw `plugin.apply is not a function`
    expect(typeof resolvePlugin(katexPluginNs)).toBe("function");
  });

  it("all three preview plugins really install (a silently skipped one would pass a typeof check)", () => {
    // the defensive fix must not turn into "features quietly stop working", so
    // the installed rules are asserted through their output
    clearPreviewCache();
    const md = getMarkdownIt({ rawHtml: false, renderMath: true });
    const out = md.render('- [x] 任务 **bold** $e^{i\\pi}$\n\n引用 [^1]\n\n[^1]: 脚注\n');
    expect(out).toContain("katex");            // inline math => katex rules installed
    expect(out).toContain('type="checkbox"');  // task-lists plugin
    expect(out).toContain("footnotes");        // footnote plugin
  });

  it("applyMath never throws and reports whether the rules are in place", () => {
    // block `$$` math never depends on the plugin (the renderer has its own
    // path), so a failed install would cost only inline math
    const md = fakeMd();
    expect(typeof applyMath(md as never)).toBe("boolean");
  });
});

describe("pane error boundary: a throwing preview cannot blank the window", () => {
  const Boom = (): never => {
    throw new Error("render exploded");
  };

  let err: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    err = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    err.mockRestore();
    cleanup();
  });

  it("renders a notice instead of unmounting the tree", () => {
    render(
      <PaneErrorBoundary label="Preview" title="预览渲染失败，编辑器仍可使用" retryLabel="重试">
        <Boom />
      </PaneErrorBoundary>,
    );
    expect(screen.getByTestId("pane-error")).toBeTruthy();
    expect(screen.getByText("预览渲染失败，编辑器仍可使用")).toBeTruthy();
    expect(screen.getByText("render exploded")).toBeTruthy();
    expect(err).toHaveBeenCalled();
  });

  it("recovers when the retry button is pressed and the child stops throwing", () => {
    let shouldThrow = true;
    const Child = () => {
      if (shouldThrow) throw new Error("boom");
      return <div data-testid="pane-body">preview</div>;
    };
    render(
      <PaneErrorBoundary label="Preview" title="failed" retryLabel="Retry">
        <Child />
      </PaneErrorBoundary>,
    );
    expect(screen.getByTestId("pane-error")).toBeTruthy();
    shouldThrow = false;
    fireEvent.click(screen.getByTestId("pane-error-retry"));
    expect(screen.getByTestId("pane-body")).toBeTruthy();
  });

  it("recovers automatically when the reset key changes (doc / options / mode)", () => {
    let shouldThrow = true;
    const Child = () => {
      if (shouldThrow) throw new Error("boom");
      return <div data-testid="pane-body">preview</div>;
    };
    const view = render(
      <PaneErrorBoundary label="Preview" resetKey="a|1|false|true">
        <Child />
      </PaneErrorBoundary>,
    );
    expect(screen.getByTestId("pane-error")).toBeTruthy();
    shouldThrow = false;
    view.rerender(
      <PaneErrorBoundary label="Preview" resetKey="a|2|false|true">
        <Child />
      </PaneErrorBoundary>,
    );
    expect(screen.getByTestId("pane-body")).toBeTruthy();
  });

  it("the root boundary keeps a readable message rather than an empty tree", () => {
    render(
      <RootErrorBoundary title="MDitor 界面异常 (UI failure)">
        <Boom />
      </RootErrorBoundary>,
    );
    const box = screen.getByTestId("pane-error");
    expect(box.getAttribute("style")).toContain("padding");
    expect(screen.getByText("MDitor 界面异常 (UI failure)")).toBeTruthy();
    expect(screen.getByText("render exploded")).toBeTruthy();
  });
});

describe("boot fallback: a throwing boot still paints something", () => {
  it("writes a data-testid'd notice into #root when mounting fails", () => {
    document.body.innerHTML = '<div id="root"></div>';
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      paintBootFailure(new Error("bridge exploded"));
      const box = document.querySelector('[data-testid="boot-failure"]');
      expect(box).not.toBeNull();
      expect(box?.textContent).toContain("bridge exploded");
      // the message is plain text, so the accessibility tree (and the exe smoke)
      // can read it without devtools
      expect(box?.getAttribute("style")).toContain("padding:24px");
    } finally {
      err.mockRestore();
      document.body.innerHTML = "";
    }
  });

  it("survives a non-Error reason and a missing #root", () => {
    document.body.innerHTML = "";
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      paintBootFailure("string failure");
      expect(document.body.textContent).toContain("string failure");
    } finally {
      err.mockRestore();
      document.body.innerHTML = "";
    }
  });
});
