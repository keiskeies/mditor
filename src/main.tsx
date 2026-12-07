import React from "react";
import ReactDOM from "react-dom/client";
import { installBridge } from "./bridge/install";
import { setBridge } from "./bridge/index";
import { App } from "./App";
import { paintBootFailure } from "./app/bootFallback";
import { RootErrorBoundary } from "./app/errorBoundary";
import { BRAND_NAME } from "./app/brand";
import { factoryLang } from "./app/uiLang";
import { initLang } from "./i18n/index";
import "./theme/tokens.css";
import "./theme/dark.css";
import "./theme/light.css";
import "./app.css";

// Seeded before the first render, not inside it: `load()` applies the persisted language once
// the settings file has been read, which is a frame later, so a first launch on an English
// machine would otherwise paint Chinese chrome and swap. `factoryLang()` is the same value the
// settings store settles on when a read comes back empty, so the first frame and the settled
// one agree.
initLang(factoryLang());

// The window must never end up blank (§10). Anything thrown while wiring the
// bridge or mounting the tree is surfaced in the root element instead — with
// inline styles, because the stylesheets may be the thing that failed.
try {
  const b = installBridge();
  // Dev-only: `?mobile=1` forces the mobile shell so F-13/F-23 can be checked in a
  // browser. The real switch is the platform's `appInfo().uiMode` (web.ts:142 pins it
  // to "desktop"), which a window width can never flip.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get("mobile") === "1") {
    setBridge({ ...b, appInfo: async () => ({ ...(await b.appInfo()), uiMode: "mobile" as const }) });
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <RootErrorBoundary title={`${BRAND_NAME} 界面异常 (UI failure)`}>
        <App />
      </RootErrorBoundary>
    </React.StrictMode>,
  );
} catch (e) {
  paintBootFailure(e);
}
