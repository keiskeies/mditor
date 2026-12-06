import UIKit
import Tauri

/// MDitor iOS AppDelegate.
///
/// M11: FR-mob-02 — `UIDocumentPicker` is the iOS equivalent of Android's SAF.
/// The user taps "Open File" → the native picker presents → the selected
/// document URL is pushed to the Rust `add_root` / `queue_open` path via
/// the Tauri single-instance queue (same as desktop argv delivery).
///
/// This file is written but NOT locally compiled — it is included in the
/// Tauri iOS project that `tauri ios build` generates.

@main
class AppDelegate: TauriAppDelegate {

    /// Weak reference to the document picker delegate so we can retain it
    /// for the duration of a pick operation.
    private var documentPickerDelegate: MDDocumentPickerDelegate?

    // MARK: - FR-mob-02: open-with intents

    /// The user shares a .md file to MDitor from the iOS share sheet, or
    /// opens one via "Open in" → MDitor.
    override func application(
        _ application: UIApplication,
        open url: URL,
        options: [UIApplication.OpenExternalURLOptionsKey : Any] = [:]
    ) -> Bool {
        guard url.isFileURL else { return false }
        guard let path = url.path, !path.isEmpty else { return false }
        TauriContext.shared()
            .queueDocumentOpen(path: path)
        return true
    }

    /// macOS / iOS 15+: universal links and deep links.
    override func application(
        _ application: UIApplication,
        continue userActivity: NSUserActivity
    ) {
        guard let url = userActivity.webpageURL, url.isFileURL else { return }
        guard let path = url.path, !path.isEmpty else { return }
        TauriContext.shared()
            .queueDocumentOpen(path: path)
    }

    // MARK: - Toolbar actions (called from JS bridge)

    /// Presented when the user taps "Open File" in the mobile toolbar.
    func presentOpenFilePicker() {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let rootVC = windowScene.windows.first(where: { $0.isKeyWindow })?.rootViewController
        else { return }
        presentDocumentFilePicker(from: rootVC, tauriContext: .shared())
    }

    /// Presented when the user taps "Open Folder" in the mobile toolbar.
    func presentOpenFolderPicker() {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let rootVC = windowScene.windows.first(where: { $0.isKeyWindow })?.rootViewController
        else { return }
        presentFolderPicker(from: rootVC, tauriContext: .shared())
    }
}
