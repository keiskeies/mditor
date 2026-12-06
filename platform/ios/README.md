# MDitor iOS

M11: iOS shell code lives here.

## Status

iOS code is written but **not locally compilable** (no Xcode in this environment).
The Tauri iOS target uses UIKit + WKWebView; `UIDocumentPickerViewController`
is the native file-open mechanism (FR-mob-02 equivalent).
All files are the authoritative source that gets embedded into the
`tauri ios build`-generated Xcode project.

## Files

| File | Purpose |
|---|---|
| `AppDelegate.swift` | `TauriAppDelegate` subclass: open-with / share-sheet / universal-link intake, toolbar pickers |
| `DocumentPicker.swift` | `MDDocumentPickerDelegate` + `presentDocumentFilePicker` / `presentFolderPicker` + `TauriContext` stubs |
| `Info.plist` | Bundle ID, document types (`.md`/`.markdown`/`.mdown`/`.mdx`/`.txt`), sandbox keys |
| `MDitor.entitlements` | App Sandbox + user-selected file read/write |

## Build

Requires:
- macOS 14+ (Sonoma)
- Xcode 15+
- iOS 15 SDK

```bash
cd src-tauri
npx tauri ios build
# or for debug:
npx tauri ios dev
```

The Xcode project that Tauri generates incorporates these files
automatically (Tauri copies `platform/ios/*.swift` into
`gen/ios/Runner/`). The `Info.plist` keys and entitlements are
merged from `platform/ios/Info.plist` + `MDitor.entitlements`.

## Notes

- `TauriContext.shared()` and `queueDocumentOpen` / `queueFolderOpen`
  are stubbed in `DocumentPicker.swift` for in-repo typecheck; in the
  real Tauri-generated project they are backed by `tauri::ipc`.
- `UIDocumentPickerViewController(forOpeningDirectories: true)` is
  used for "Open Folder" (FR-mob-01 drawer source is the folder picker);
  the "Open File" path uses `forOpeningContentTypes: [md, markdown, mdown, mdx, txt]`.
