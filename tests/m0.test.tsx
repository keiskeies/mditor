import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { installBridge } from "../src/bridge/install";
import { bridge, setBridge } from "../src/bridge";
import { createWebBridge } from "../src/bridge/web";
import { App } from "../src/App";

describe("web bridge (reference impl for all shells)", () => {
  beforeEach(() => {
    setBridge(createWebBridge({ seed: { "a.md": "hello" } }));
  });

  it("appInfo returns platform & uiMode", async () => {
    const i = await bridge().appInfo();
    expect(i.platform).toBeTruthy();
    expect(i.uiMode).toBe("desktop");
  });

  it("read/write/list roundtrip", async () => {
    const b = bridge();
    const r = await b.readFile("/Root/a.md");
    expect(r.text).toBe("hello");
    const w = await b.writeFile("/Root/a.md", "hello2");
    expect(w.mtimeMs).toBeGreaterThan(0);
    const r2 = await b.readFile("/Root/a.md");
    expect(r2.text).toBe("hello2");
    const entries = await b.listDir("/Root");
    expect(entries.map((e) => e.name).sort()).toEqual(["a.md"]);
  });

  it("create / rename / remove / exists", async () => {
    const b = bridge();
    await b.createFile("/Root/n.md");
    expect((await b.exists("/Root/n.md")).exists).toBe(true);
    await b.rename("/Root/n.md", "/Root/r.md");
    expect((await b.exists("/Root/n.md")).exists).toBe(false);
    await b.remove("/Root/r.md");
    expect((await b.exists("/Root/r.md")).exists).toBe(false);
  });

  it("path traversal is refused", async () => {
    const b = bridge();
    await expect(b.readFile("/Root/../etc/passwd")).rejects.toThrow(/not under an authorized root|escapes root/);
  });

  it("appData persistence roundtrip", async () => {
    const b = bridge();
    await b.writeAppData("settings.json", JSON.stringify({ theme: "dark" }));
    const raw = await b.readAppData("settings.json");
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).theme).toBe("dark");
  });
});

describe("App mount (M0 smoke)", () => {
  it("installs bridge, mounts shell, roundtrip ok", async () => {
    const b = installBridge({ seed: { "a.md": "x" } });
    render(<App />);
    expect(await screen.findByTestId("app-shell")).toBeInTheDocument();
    // direct bridge roundtrip through the installed adapter
    await b.writeAppData("smoke.json", JSON.stringify({ ok: true, ts: Date.now() }));
    const back = await b.readAppData("smoke.json");
    expect(back).toBeTruthy();
    expect(JSON.parse(back!).ok).toBe(true);
    const info = await b.appInfo();
    expect(info.platform).toBeTruthy();
  });
});
