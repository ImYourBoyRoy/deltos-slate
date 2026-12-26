package com.deltos.slate

// Source of truth for the generated MainActivity (`tauri android init` writes
// src-tauri/gen/android, which is git-ignored; scripts/android-versions.mjs
// copies this file over the generated one).
//
// Things the generated activity does not do:
//
// 1. Edge-to-edge drawing, so the page owns the system-bar insets (the web side
//    pads itself with env(safe-area-inset-*) and tracks the keyboard through
//    window.visualViewport).
// 2. Leaving the process alive after the activity finishes makes the next launch
//    open a blank window: the webview belongs to the first activity instance and
//    the Rust side never builds another. Back at the task root (or any other
//    finish) therefore ends the process, so the next launch is a clean cold
//    start. All writes are atomic and unsaved edits are covered by recovery
//    snapshots, so nothing is lost by this. A backup in the background
//    (BackupWorker.kt) that this cuts short is started again by Android.
// 3. An activity recreated from saved state (process death, then recents) is handed
//    its original VIEW/SEND intent again; it is marked handled so the file is not
//    imported a second time.
// 4. The splash screen (androidx core-splashscreen, one splash on every API level):
//    the app icon on the theme background, held until the frontend reports its
//    first paint (SystemChrome.update) or SPLASH_TIMEOUT_MS passes. The window and
//    bar icons use the page colour persisted by the last run, so a dark-theme
//    cold start never flashes light.

import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : TauriActivity() {
  private val startedAt = SystemClock.uptimeMillis()

  override fun onCreate(savedInstanceState: Bundle?) {
    val splash = installSplashScreen()
    splash.setKeepOnScreenCondition {
      !SystemChrome.ready && SystemClock.uptimeMillis() - startedAt < SPLASH_TIMEOUT_MS
    }
    enableEdgeToEdge()
    SystemChrome.restoreOrientation(this)
    SystemChrome.restore(this)
    // Recreated after process death: the system hands back the intent this task started
    // with. That open/share was already imported by the previous process, so it is spent.
    if (savedInstanceState != null) intent?.putExtra(FileIntentPlugin.HANDLED_EXTRA, true)
    if (savedInstanceState == null && intent?.action == NEW_NOTE) SystemChrome.noteAsked = true
    super.onCreate(savedInstanceState)
    // The theme's windowBackground is applied when the decor is installed (inside
    // super.onCreate) and wins over a drawable set earlier, so paint the persisted
    // colour again now that the window exists.
    SystemChrome.restore(this)
  }

  /** "New note" on the app icon while the app is already open; the page asks for the flag. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (intent.action != NEW_NOTE) return
    SystemChrome.noteAsked = true
    SystemChrome.webView?.evaluateJavascript("window.dispatchEvent(new Event('deltos-new-note'))", null)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    SystemChrome.webView = webView
    // Server passwords are kept in SecretVault only: no autofill service may offer to store them elsewhere.
    if (Build.VERSION.SDK_INT >= 26) webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    SystemChrome.saved(this)?.let { webView.setBackgroundColor(it) }
  }

  /**
   * The manifest declares fontScale/density so a system font-size or display-size change does
   * not recreate the activity (which would reload the WebView and drop the open document).
   * The WebView only reads the font scale when it is created, so apply it here: text then
   * follows the OS setting live (rem-based reader sizes scale with it).
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    SystemChrome.webView?.settings?.textZoom = Math.round(newConfig.fontScale * 100f)
    // Turning the phone decides whether the status bar shows, and can bring back bars full screen hid.
    SystemChrome.reapplyImmersive(this)
  }

  /** Back from another app, a dialog or the IME: the full-screen reader hides the bars again. */
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) SystemChrome.reapplyImmersive(this)
  }

  /** What was written goes to the person's backup soon, even if they do not come back. */
  override fun onStop() {
    super.onStop()
    if (!isChangingConfigurations) Backups.soon(this, wait = isFinishing)
  }

  override fun onDestroy() {
    val finishing = isFinishing
    SystemChrome.webView = null
    SystemChrome.immersive = false
    super.onDestroy()
    if (finishing) Process.killProcess(Process.myPid())
  }

  private companion object {
    /** Never hold the splash longer than this if the frontend does not report in. */
    const val SPLASH_TIMEOUT_MS = 2500L
    /** The shortcut in res/xml/shortcuts.xml. */
    const val NEW_NOTE = "com.deltos.slate.NEW_NOTE"
  }
}
