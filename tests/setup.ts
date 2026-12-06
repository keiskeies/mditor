/// <reference types="vitest/globals" />
import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { editorSessions } from "../src/editor/sessions.js";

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
