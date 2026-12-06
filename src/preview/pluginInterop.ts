/**
 * CommonJS-plugin interop for the preview stack (§7.4.1).
 *
 * The markdown-it plugins in this app are all CommonJS, but they are authored
 * differently: some do `module.exports = fn`, others are TypeScript-compiled
 * (`exports.default = fn` + an `__esModule` marker). Bundlers make different
 * promises about what a namespace import of such a module yields — esbuild
 * (vitest/jsdom) unwraps `.default`, Rollup (the release build) does not.
 *
 * A release-only crash of the form `plugin.apply is not a function` came from
 * exactly that gap: every test was green because the test bundler had already
 * unwrapped the plugin. So plugins are resolved *structurally* — walk
 * `.default` until a function appears — and the caller decides what to do when
 * that is impossible instead of letting a `use()` call throw at boot.
 */
export type MarkdownItPluginFn = (md: never, ...args: never[]) => void;

/** unwrap namespace/default chains (max 4 hops) to the plugin function */
export function resolvePlugin(ns: unknown): MarkdownItPluginFn {
  const seen = new Set<unknown>();
  let cur: unknown = ns;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof cur === "function") return cur as MarkdownItPluginFn;
    if (!cur || typeof cur !== "object" || seen.has(cur)) break;
    seen.add(cur);
    cur = (cur as { default?: unknown }).default;
  }
  throw new Error("markdown-it plugin could not be resolved (interop)");
}

/**
 * Install a plugin defensively. Returns false (and logs once) rather than
 * throwing, so a packaging interop problem degrades one feature instead of
 * blanking the whole preview.
 */
export function installPluginSafe(md: { use: (p: never, ...a: never[]) => unknown }, label: string, ns: unknown, ...args: unknown[]): boolean {
  try {
    md.use(resolvePlugin(ns) as never, ...(args as never[]));
    return true;
  } catch (e) {
    console.warn(`[mditor] preview plugin "${label}" not installed:`, e instanceof Error ? e.message : e);
    return false;
  }
}
