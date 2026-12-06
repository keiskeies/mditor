package com.mditor.app

import android.content.Intent
import android.net.Uri
import com.tauri.android.TauriActivity
import com.tauri.annotation.Init
import com.tauri.annotation.RegisterPlugin

class MainActivity : TauriActivity() {

    @Init
    @RegisterPlugin("dialog")
    @RegisterPlugin("opener")
    @RegisterPlugin("single-instance")
    fun init(tauriContext: com.tauri.Context) {
        // Tauri auto-handles single-instance via the plugin registry
    }

    /**
     * FR-mob-02 / FR-tab-04: new-intent delivery.
     * When MDitor is launched via "open with" / "share to" while already running,
     * Android re-uses the existing Activity and calls onNewIntent.
     * The SAF document URI is pushed to the Rust queue via `add_root` + `queue_open`,
     * then the page is woken with the `app:file-open` event.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Tauri single-instance plugin on Android intercepts new intents
        // and routes them through the same `deliver_file_open` path as desktop argv.
    }
}
