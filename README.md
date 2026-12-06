<div align="center">

# MDitor

**A Sublime-Text-style Markdown editor. One codebase, three editing modes.**

[Source](#three-editing-modes) · [Split](#three-editing-modes) · [Live Preview](#three-editing-modes)

简体中文版：[README.zh-CN.md](./README.zh-CN.md)

</div>

---

MDitor is a lightweight Markdown file tool whose whole reason to exist is one
interaction idea: **the same buffer, in three renderings you can switch between
without losing the cursor, the selection, or the undo stack.**

- **Source** — plain text with syntax colouring, exactly what is on disk.
- **Split** — source on the left, rendered preview on the right, scrolling in sync.
- **Live** — the source itself renders in place (headings grow, `**bold**` goes
  bold, `#` disappears), and reverts to raw Markdown the moment you edit it.

It is built on Tauri 2, so a document is a real file on disk — no vault, no
database, no import step. Open a folder and edit it in place.

## Contents

- [Three editing modes](#three-editing-modes)
- [Features](#features)
- [Keyboard](#keyboard)
- [Platforms and artefacts](#platforms-and-artefacts)
- [Build from source](#build-from-source)
- [Development](#development)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Design documents](#design-documents)
- [Line endings](#line-endings)
- [License](#license)

## Three editing modes

The three modes are not three editors. There is one CodeMirror 6 view, and the
mode changes how that view decorates the document:

| Mode | What you see | How |
|---|---|---|
| Source | Raw text, coloured by token | CodeMirror with `@codemirror/lang-markdown` + a theme driven by CSS custom properties |
| Split | Source + rendered HTML, in sync | A second pane renders through markdown-it; scroll sync re-binds whenever the editor view identity changes (rebuilding the view silently used to kill follow-scroll) |
| Live | WYSIWYG-ish in place | Decoration layer: replaced and hidden ranges, block-level widgets for images, maths, tables, rules |

`Ctrl+Alt+1 / 2 / 3` (`Cmd+Alt+…` on macOS) switches. Per the design contract,
switching modes never reloads the document: the cursor, the selection and the
undo stack survive every switch, and each tab remembers its own mode.

## Features

**Files and tabs**
- Multi-tab editing with a dirty marker per tab and in the window title; closing a
  dirty tab asks *Save / Discard / Cancel*.
- Recent files, quick-open (`Ctrl+P`) with fuzzy matching, open-a-folder sidebar
  with a file tree, rename/move/delete through the system trash.
- Atomic writes, BOM and line-ending detection, external-change detection with a
  conflict diff, optional autosave.
- Session restore: reopened tabs come back where you left them.
- Open-from-shell on Windows (file association installed by the NSIS package,
  forwarded to the already-running instance through single-instance IPC).

**Writing**
- Markdown formatting commands (headings, bold, italic, strike, code, links,
  tables, task lists), Markdown-aware Enter/tab/list continuation.
- Focus mode and typewriter scrolling; writing stats; word wrap.
- Find and replace in the document (`Ctrl+F` / `Ctrl+H`) and across the whole
  folder (`Ctrl+Shift+F`).
- Minimap with per-column glyph texture — not solid bars — so line lengths,
  indentation and word gaps stay readable at 90px wide.

**Reading**
- CommonMark via markdown-it, plus tables, footnotes, task lists, KaTeX maths,
  syntax-highlighted code (highlight.js) and link sanitising (DOMPurify).
- Relative image resolution through Tauri's `asset:` protocol.
- Outline tree, breadcrumbs, go-to-line (`Ctrl+G`), go-to-heading (`Ctrl+R`).
- Export the rendered document to a standalone HTML file.

**Interface**
- Two themes (dark / light) with a token contract enforced by tests, so a typo in
  a CSS variable cannot silently turn all syntax colours into body text again.
- Command palette (`Ctrl+Shift+P`), about 69 commands, all reachable from one
  command bus.
- Status bar that degrades by tiers as the window narrows instead of overlapping.
- Bilingual UI: 简体中文 / English, switchable in Settings, no restart.
- A separate mobile shell (44px touch targets, toolbar, format bar, tab sheet)
  selected by the host platform, not by window width.

## Keyboard

`Mod` is `Ctrl` on Windows/Linux and `Cmd` on macOS. Full table:
[appendix A of the design doc](./docs/design/00-设计需求文档.md).

| Chord | Action | Chord | Action |
|---|---|---|---|
| `Mod+N` / `Mod+O` | New / open file | `Mod+Shift+P` | Command palette |
| `Mod+Shift+O` | Open folder | `Mod+P` | Quick open |
| `Mod+S` / `Mod+Shift+S` | Save / save as | `Mod+G` | Go to line |
| `Mod+Alt+S` | Save all | `Mod+R` | Go to heading |
| `Mod+W` | Close tab | `Mod+B` | Toggle sidebar |
| `Mod+Tab` / `Mod+PageDown` | Next tab | `Mod+F` / `Mod+H` | Find / replace |
| `Mod+Shift+Tab` / `Mod+PageUp` | Previous tab | `Mod+Shift+F` | Search in files |
| `Mod+Alt+1/2/3` | Source / Split / Live | `Mod+=` `Mod+-` `Mod+0` | Zoom in / out / reset |

## Platforms and artefacts

Desktop is fully wired for CI. Android and iOS have scaffolding and documented
build steps but are not built by the pipeline; HarmonyOS Next has an ArkTS shell
and a bridge adapter, verified by contract tests only.

Every desktop artefact below has been produced by a real build at least once —
macOS and Linux on GitHub runners, Windows locally — but a GitHub Release only
appears when all three matrix jobs succeed, because the publish job `needs` them.
Nothing is code-signed, so both installers and the `.dmg` are unverified
publisher-wise.

| Platform | Artefacts | Status |
|---|---|---|
| Windows 10/11 x64 | NSIS installer (`.exe`), WiX (`.msi`, en-US + zh-CN) | built locally and installed; the `.msi` needs an ASCII `fileAssociations.description` (WiX codepage 1252) |
| macOS 12+ (arm64 + x86_64) | universal `.dmg` and `.app` | CI; **unsigned and un-notarised**, Gatekeeper will warn |
| Linux | `.AppImage`, `.deb`, `.rpm` | CI (`ubuntu-22.04`, glibc-compatible baseline) |
| Android 8+ | `.apk` | scaffolded under `src-tauri/android`, see `platform/android/README.md` |
| iOS 15+ | `.ipa` | config under `platform/ios`, needs Xcode + an Apple Developer ID |
| HarmonyOS Next 5+ | `.hap` | ArkTS shell under `platform/harmony`, needs DevEco Studio |

### Publishing a build

Push a tag and the pipeline builds all three desktops and attaches every
artefact to a GitHub Release:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Running the [Release workflow](./.github/workflows/release.yml) manually from the
Actions tab builds the same artefacts as workflow artefacts without publishing a
release, which is the cheap way to test a packaging change.

Nothing is code-signed. Windows SmartScreen and macOS Gatekeeper will both warn;
clearing that needs an EV/OV certificate (Windows) and an Apple Developer ID plus
notarisation credentials (macOS), which are not part of this repository.

## Build from source

Prerequisites:

- **Node.js** 22.12 or newer — vitest 5 rejects Node 20/21, so 20 can build but cannot
  run the suite (CI uses 22)
- **Rust** 1.90 or newer — the floor comes from the Tauri 2.12 line, not from this repo
- Tauri 2 system libraries: WebView2 (Windows), the WebKitGTK 4.1 stack (Linux),
  Xcode command line tools (macOS). See the Linux list in
  [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

```bash
npm ci
npm run dev:web     # frontend only, in a browser — no Rust build
npm run tauri dev   # the real desktop app
```

> **Port 1420 is reserved on some machines.** Hyper-V / WSL2 dynamically reserves
> large TCP ranges, and 1420 falls inside one of them on at least one development
> machine, so `npm run dev` fails with `EACCES`. Check with
> `netsh interface ipv4 show excludedportrange protocol=tcp`, then either re-reserve
> the port or run the web shell on another one:
> `npx vite --mode web --port 1620 --strictPort`.

Release builds:

```bash
npm run build:exe                    # Windows: type-check, vite build, NSIS installer
npx tauri build --bundles nsis,msi   # Windows
npx tauri build --bundles dmg,app    # macOS
npx tauri build --bundles appimage,deb,rpm   # Linux
```

Output lands in `src-tauri/target/release/bundle/<type>/`.

## Development

```bash
npm run typecheck    # tsc --noEmit (strict, noUncheckedIndexedAccess)
npm run lint         # eslint src --max-warnings 0
npm run test:unit    # 121 of the 123 vitest files run (jsdom); the 2 benchmarks are excluded
npm run test:perf    # m5-live-bench + m4-bench, each with the CPU to itself
npm run test         # both
cargo test           # Rust side; run from src-tauri/
```

Two things about the test setup are deliberate and will bite if "fixed":

1. **`test:unit` excludes the two benchmark files, and `test:perf` runs them
   alone.** The perf budgets are absolute (`keystroke P95 ≤ 30ms`) and were
   measured on an idle machine. With ~120 worker processes competing, the same
   code reports `91.0 ≤ 90` and `303.9 < 300` — false failures. The fix was to
   isolate the benchmarks, not to widen the budgets.
2. **Perf is informational in CI.** GitHub runners are shared hardware; the
   [CI workflow](./.github/workflows/ci.yml) runs `test:perf` with
   `continue-on-error` and says so in the job name. Gate on it locally.

## Architecture

```
 src/                     React 18 + TypeScript, renderer side
   bridge/                the ONLY platform seam
   app/                   stores, commands, keymap, settings, breakpoints
   editor/                CodeMirror 6: themes, decorations, live preview, minimap
   preview/               markdown-it pipeline, scroll sync, reading layout
   panels/                menu bar, tabs, sidebar, status bar, palette, settings, mobile shell
   fs/                    file operations, sessions, dirty guard, export
 src-tauri/src/           Rust: 25 IPC commands (fs, tree, search, watch, docs)
 platform/                HarmonyOS ArkTS shell, iOS config, Android notes
 docs/                    three design documents + per-milestone test reports
 tests/                   123 files, jsdom + real CodeMirror instances
```

**One seam.** Every platform difference lives behind `MBridge`
([`src/bridge/`](./src/bridge)). `installBridge()` probes in order — Tauri, then
HarmonyOS ArkWeb, then the web fallback — and the rest of the app never asks what
OS it is on. Even the mobile-vs-desktop shell comes from `appInfo().uiMode`
supplied by the host, **not** from the viewport width.

**Audited IPC.** The Tauri capability set grants no filesystem plugin scope at
all; every file operation goes through this project's own Rust commands, so the
attack surface is a named list of 25 functions rather than a glob.

**Single instance.** A second launch focuses the existing window and hands it the
file path, so double-clicking a `.md` opens a tab instead of a second process.

## Repository layout

```
.github/workflows/    ci.yml (gates) · release.yml (3-platform packaging)
docs/design/          00 requirements · 01 UX optimisation · 02 visual spec
docs/test-reports/    FUNCTIONAL.md + one report per milestone (M0…M11)
shots/                forensic frames cited by name and sha256 from the reports
platform/             HarmonyOS / iOS / Android host code and notes
```

`shots/` is not decoration: `docs/test-reports/FUNCTIONAL.md` cites specific
frames by filename **and sha256** as evidence. Renaming or re-saving anything in
there invalidates a recorded measurement, so treat those files as immutable.

## Design documents

The design documents are the specification — in Chinese, and unusually detailed
(every feature is an `FR-*` id with acceptance criteria, and every release has a
ledger row saying which test suite covers it). They are the fastest way to
understand *why* the code looks the way it does.

| Document | What it is |
|---|---|
| [`00-设计需求文档.md`](./docs/design/00-设计需求文档.md) | Requirements master: architecture, all `FR-*` requirements, testing gates, milestone ledger, change log |
| [`01-体验优化设计文档.md`](./docs/design/01-体验优化设计文档.md) | UX optimisation pass (F-01…F-23) with an acceptance checklist |
| [`02-页面设计稿.md`](./docs/design/02-页面设计稿.md) | Visual spec: artboards, metrics, tokens |

## Line endings

`docs/design/00-设计需求文档.md` and `docs/test-reports/FUNCTIONAL.md` must stay
CRLF — `tests/m-doc-structure-contract.test.ts` imports them raw and asserts "CR
count == LF count", which is how a double-spacing corruption got caught
originally. `.gitattributes` pins these, the visual spec, and everything under
`shots/` as `-text` so no checkout and no platform rewrite can break them.
Everything else in the repository is LF everywhere.

If `npm run test:unit` fails only the doc-contract suite after a fresh clone,
your working tree has wrong line endings; re-clone, or
`git rm --cached -r . && git reset --hard` to re-checkout under the committed
`.gitattributes`.

## License

MIT — see [LICENSE](./LICENSE).
