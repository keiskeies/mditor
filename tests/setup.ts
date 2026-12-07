/// <reference types="vitest/globals" />
import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { editorSessions } from "../src/editor/sessions.js";
import { LOCALE_TAG } from "../src/i18n/index.js";

// ---------------------------------------------------------------------------
// Test-host locale baseline (《01》§5.8 F-19 「默认语言：首启读取系统语言」).
//
// The OS language is read *live* — `factoryLang()` = `systemLanguage() ?? PRODUCT_LANG` runs
// at every "no persisted value" site (settings `load()`/`reset()`, `sanitizeSettings(null)`,
// the first frame) rather than being captured once at import. So the suite's language tracks
// whatever `navigator` the host declares at the moment a test's store calls one of those.
// jsdom declares `en-US`, so a first launch "on this machine" is silently English — and every
// DOM test that asserts Chinese copy (the language every string was authored in) breaks.
//
// The product is right to follow the OS; the *host* is what lacks a declared locale. So the
// suite pins one: the product's primary language, which is the baseline the whole suite was
// written against. This restores a deterministic, machine-independent baseline instead of
// "English because jsdom happened to say so."
//
// Pinned in module scope because setup files run before the test's imports, so the locale is
// already set by the time a test's `load()`/`reset()` reads it; and re-pinned in `beforeEach`
// so a test that simulates a different OS (it may `Object.defineProperty(navigator, "language", …)`
// in its body) cannot leak that choice into a sibling test.
//
// Deliberately derived from `LOCALE_TAG` (the i18n single source of truth for BCP-47 tags),
// not a hand-typed "zh-CN". Only `i18n` is imported here: it is the lightest holder of the
// tag, and this file's job is to pin the host, not to reach into the app's store.
// ---------------------------------------------------------------------------
const TEST_HOST_LOCALE = LOCALE_TAG.zh;

function pinTestHostLocale(): void {
  const lang = TEST_HOST_LOCALE;
  const primary = lang.split("-")[0];
  Object.defineProperty(globalThis.navigator, "language", { value: lang, configurable: true });
  Object.defineProperty(globalThis.navigator, "languages", { value: [lang, primary], configurable: true });
}

pinTestHostLocale();

// jsdom polyfills used by CodeMirror / our utils
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// jsdom has no layout engine, so CodeMirror's measure layer needs Range metrics.
function fakeRect(): DOMRect {
  return new DOMRect(0, 0, 8, 16);
}
const rangeProto = Range.prototype as unknown as {
  getClientRects?: () => DOMRect[];
  getBoundingClientRect?: () => DOMRect;
};
if (typeof rangeProto.getClientRects !== "function") {
  rangeProto.getClientRects = () => [fakeRect()];
  rangeProto.getBoundingClientRect = () => fakeRect();
}
if (typeof window.visualViewport === "undefined") {
  Object.defineProperty(window, "visualViewport", {
    value: {
      scale: 1,
      width: window.innerWidth,
      height: window.innerHeight,
      addEventListener() {},
      removeEventListener() {},
    },
    configurable: true,
  });
}

// jsdom implements neither Element.scrollIntoView nor scrollbars: the outline
// panel and the preview scroll helpers call both.
const elProto = Element.prototype as unknown as {
  scrollIntoView?: (opts?: unknown) => void;
};
if (typeof elProto.scrollIntoView !== "function") {
  elProto.scrollIntoView = () => {};
}
for (const prop of ["scrollTop", "scrollLeft"] as const) {
  if (!(prop in Element.prototype)) {
    let value = 0;
    Object.defineProperty(Element.prototype, prop, {
      configurable: true,
      enumerable: false,
      get: () => value,
      set: (v: number) => {
        value = v;
      },
    });
  }
}

// the editor-session registry is a module singleton: clear it between tests
beforeEach(() => editorSessions.disposeAll());

// A test that simulates a different OS (`Object.defineProperty(navigator, "language", …)`) must
// not leak that choice into its sibling: restore the pinned host locale before each case. This
// runs before the test's own `beforeEach` (setup files register first), so a test that *wants*
// its own locale still sets it afterwards and wins.
beforeEach(() => pinTestHostLocale());
