/**
 * F-16 主题预设 — 「跟随系统」的纯模型半边（《01》 §6.3 「主题预设（MDitor Dark/Light + 跟随系统）」,
 * §7 验收 「主题支持"跟随系统"」）。渲染半边在 `p2-theme-system-dom.test.tsx`。
 *
 * The disease this pins is the one F-19 just closed on the chord column: a *preference* being
 * printed as if it were a *fact*. `theme: "system"` is not a palette, so every surface that
 * needs one — `data-theme`, the export stylesheet, the token sampler — must ask
 * `resolveTheme`. A test that only checks "the setting round-trips" would pass while the app
 * painted an attribute that matches no token block.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  resolveTheme,
  nextTheme,
  systemPreference,
  watchSystemTheme,
  applyTheme,
  useTheme,
} from "../src/app/themeMode";
import { sanitizeSettings, DEFAULT_SETTINGS } from "../src/app/settings";
import { FIELDS } from "../src/panels/settings";
import { t, setLang, getLang } from "../src/i18n";
import { installFakeOs, type FakeOs } from "./fakeOsTheme";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const tokensCss = read("../src/theme/tokens.css");
const lightCss = read("../src/theme/light.css");

let os: FakeOs | null = null;

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme");
  useTheme.setState({ resolved: "dark" });
});

afterEach(() => {
  os?.restore();
  os = null;
});

/* ------------------------------------------------------------------ */

describe("F-16: 跟随系统 resolves to a concrete palette, never to itself", () => {
  it("dark and light are passthrough — the OS cannot overrule an explicit choice", () => {
    os = installFakeOs({ dark: true });
    expect(resolveTheme("light")).toBe("light");
    os.set(false);
    expect(resolveTheme("light")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
    expect(systemPreference()).toBe("light");
  });

  it("system follows the OS in both directions, live", () => {
    os = installFakeOs({ dark: true });
    expect(resolveTheme("system")).toBe("dark");
    os.set(false);
    expect(resolveTheme("system")).toBe("light");
    os.set(true);
    expect(resolveTheme("system")).toBe("dark");
  });

  it("a host that cannot answer resolves to dark, the palette tokens.css paints", () => {
    // `:root` in tokens.css IS the dark palette, and light.css is a `[data-theme="light"]`
    // override. So "no opinion" must resolve to dark: resolving to light would stamp
    // `data-theme="light"` on a page whose tokens are still dark.
    os = installFakeOs({ unsupported: "none" });
    expect(systemPreference()).toBeNull();
    expect(resolveTheme("system")).toBe("dark");
    // An unsupported query (`matches:false` without understanding it) is the same case.
    os.restore();
    os = installFakeOs({ unsupported: "unknown-query" });
    expect(systemPreference()).toBeNull();
    expect(resolveTheme("system")).toBe("dark");
    expect(tokensCss).toMatch(/:root\s*\{[\s\S]*?--bg-window/);
    expect(lightCss).toContain('[data-theme="light"]');
  });

  it("no input can produce the string \"system\" out of resolveTheme", () => {
    os = installFakeOs({ dark: false });
    for (const pref of ["dark", "light", "system"] as const) expect(resolveTheme(pref)).not.toBe("system");
    os.set(true);
    for (const pref of ["dark", "light", "system"] as const) expect(resolveTheme(pref)).not.toBe("system");
  });
});

describe("F-16: applyTheme is the only writer, and it writes the answer", () => {
  it("stamps the resolved value on <html> and publishes it", () => {
    os = installFakeOs({ dark: true });
    expect(applyTheme("system")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(useTheme.getState().resolved).toBe("dark");

    os.set(false);
    expect(applyTheme("system")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(useTheme.getState().resolved).toBe("light");
  });

  it("never leaves \"system\" in the attribute, whatever the preference was", () => {
    os = installFakeOs({ dark: false });
    // The literal shape of the old bug: `dataset.theme = settings.theme` with a three-value
    // union. Asserting the negative here is what stops that line coming back.
    applyTheme("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).not.toBe("system");
  });
});

describe("F-16: the watcher follows the OS and cleans up", () => {
  it("notifies on change and detaches on unsubscribe", () => {
    os = installFakeOs({ dark: true });
    let fired = 0;
    const off = watchSystemTheme(() => fired++);
    expect(os.listeners()).toBe(1);
    os.set(false);
    expect(fired).toBe(1);
    os.set(true);
    expect(fired).toBe(2);
    off();
    expect(os.listeners()).toBe(0);
    os.set(false);
    expect(fired).toBe(2);
  });

  it("is a no-op where the platform cannot report a theme", () => {
    os = installFakeOs({ unsupported: "none" });
    let fired = 0;
    const off = watchSystemTheme(() => fired++);
    expect(() => off()).not.toThrow();
    expect(fired).toBe(0);
    // A query object without addEventListener must not throw either.
    os.restore();
    os = installFakeOs({ unsupported: "no-addEventListener" });
    const off2 = watchSystemTheme(() => fired++);
    expect(() => off2()).not.toThrow();
    expect(fired).toBe(0);
  });
});

describe("F-16: the toggle switches appearance, not the three-way preference", () => {
  it("alternates the two concrete presets and never traps 跟随系统", () => {
    expect(nextTheme("dark")).toBe("light");
    expect(nextTheme("light")).toBe("dark");
    // Two presses from either start land back where they began — the contract
    // `m12-functional-sweep` asserts through `data-theme-id`.
    expect(nextTheme(nextTheme("dark"))).toBe("dark");
    expect(nextTheme(nextTheme("light"))).toBe("light");
  });

  it("from 跟随系统 a press lands on the opposite of what is on screen", () => {
    os = installFakeOs({ dark: false });
    const painted = resolveTheme("system");
    expect(painted).toBe("light");
    const after = nextTheme(painted);
    expect(after).toBe("dark");
    // …which is a concrete preference, so the user has left 跟随系统 with one press.
    expect(after).not.toBe("system");
  });
});

describe("F-16: the preference persists and is offered in the panel", () => {
  it("the loader accepts system and still rejects an invented palette", () => {
    expect(sanitizeSettings({ theme: "system" }).theme).toBe("system");
    expect(sanitizeSettings({ theme: "neon" }).theme).toBe(DEFAULT_SETTINGS.theme);
    // A persisted 跟随系统 must survive the read/write cycle, or the setting is a one-session lie.
    expect(sanitizeSettings(sanitizeSettings({ theme: "system" })).theme).toBe("system");
  });

  it("the theme row offers all three presets, each with a label in both languages", () => {
    const was = getLang();
    try {
      const f = FIELDS.find((x) => x.key === "theme");
      expect(f && f.kind).toBe("enum");
      const opts = (f as Extract<typeof f, { kind: "enum" }> | undefined)?.options ?? [];
      expect(opts.map((o) => o.value)).toEqual(["dark", "light", "system"]);
      for (const lang of ["zh", "en"] as const) {
        setLang(lang);
        for (const o of opts) {
          // `t()` falls back to zh when en lacks the key, so a missing en label has to be
          // caught against the key itself rather than against emptiness.
          expect(t(o.labelKey), `${lang} label for ${o.value}`).toBeTruthy();
          expect(t(o.labelKey), `${lang} label for ${o.value} is the bare key`).not.toBe(o.labelKey);
        }
      }
      setLang("zh");
      expect(t("settings.theme.system")).toBe("跟随系统");
    } finally {
      setLang(was);
    }
  });

  it("跟随系统 is typed-discoverable in the settings search", () => {
    // The panel's haystack is `label + key + terms + groupLabel` (the panel's `matches()`). The
    // key supplies "theme" and the label supplies 主题/Theme, but only `terms` knows the word
    // 跟随 — so a preset added without terms is a preset nobody can find by typing it.
    const f = FIELDS.find((x) => x.key === "theme") as Extract<(typeof FIELDS)[number], { kind: "enum" }>;
    const was = getLang();
    try {
      setLang("zh");
      const hayZh = (t(f.label) + " " + f.key + " " + (f.terms ?? "")).toLowerCase();
      for (const word of ["跟随", "system"]) expect(hayZh, `"${word}" finds the theme row`).toContain(word);
      setLang("en");
      const hayEn = (t(f.label) + " " + f.key + " " + (f.terms ?? "")).toLowerCase();
      for (const word of ["follow", "system"]) expect(hayEn, `"${word}" finds the theme row`).toContain(word);
    } finally {
      setLang(was);
    }
  });
});
