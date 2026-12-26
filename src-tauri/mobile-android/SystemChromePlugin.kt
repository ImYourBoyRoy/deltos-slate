package com.deltos.slate

// Source of truth for the Android half of "system chrome follows the theme".
// `tauri android init` generates src-tauri/gen/android (git-ignored);
// scripts/android-versions.mjs copies this file into the generated app module.
// The Rust half is src-tauri/src/mobile_chrome.rs, which registers this class
// through `register_android_plugin` and exposes the `set_system_chrome` command.
//
// What it owns:
// - The status/navigation bar *icon contrast*. The page draws behind both bars
//   (edge-to-edge is enforced for targetSdk 35+), so their colour is whatever
//   the page paints there; only the icons need to know if that colour is light.
// - The window and webview background, visible before the first paint, under
//   the keyboard while it resizes the layout, and during overscroll.
// - The splash screen: the first call from the frontend also means "the UI has
//   painted", which releases the splash (with a hard timeout in MainActivity).
// - Persisting the page background, so the NEXT cold start already paints the
//   right colour before the webview exists (MainActivity.restore) and, on
//   Android 13+, shows the splash theme nearest to it.

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.util.Log
import android.webkit.WebView
import androidx.core.graphics.ColorUtils
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SystemChromeArgs {
    /** `#RRGGBB`, already validated in Rust. */
    lateinit var background: String
}

@InvokeArg
class ImmersiveArgs {
    var enabled: Boolean = false
}

@InvokeArg
class OrientationArgs {
    /** `auto`, `portrait` or `landscape`, already validated in Rust. */
    lateinit var mode: String
}

/** Process-wide state shared by MainActivity (cold start) and the plugin (live updates). */
object SystemChrome {
    private const val PREFS = "system_chrome"
    private const val KEY_BACKGROUND = "background"
    private const val KEY_ORIENTATION = "orientation"
    private const val TAG = "SystemChrome"

    /**
     * Splash palettes, nearest match wins. Keep in sync with SPLASH_PALETTE in
     * scripts/android-versions.mjs (a test compares them); each id has a
     * `Theme.deltos_slate.Starting.<id>` style in the generated resources.
     */
    private val SPLASH_PALETTE = listOf(
        "Light" to 0xF2EFE8,
        "Sepia" to 0xEBE1C9,
        "Mist" to 0xE9EDF2,
        "White" to 0xFFFFFF,
        "Dark" to 0x111214,
        "Slate" to 0x12161C,
        "Black" to 0x000000,
    )

    /**
     * True while the phone full-screen reader wants the system bars hidden. Never persisted: a
     * recreated process starts with the bars shown.
     */
    @Volatile var immersive = false

    @Volatile var ready = false
    @Volatile var webView: WebView? = null

    fun saved(context: Context): Int? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return if (prefs.contains(KEY_BACKGROUND)) prefs.getInt(KEY_BACKGROUND, 0) else null
    }

    private fun save(context: Context, color: Int) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(KEY_BACKGROUND, color).apply()
    }

    /** Window background, bar icon contrast and webview background for an opaque page colour. */
    fun apply(activity: Activity, color: Int) {
        activity.window.setBackgroundDrawable(ColorDrawable(color))
        webView?.setBackgroundColor(color)
        val lightPage = ColorUtils.calculateLuminance(color) > 0.5
        val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        // "Light bars" means dark icons, which is what a light page needs.
        controller.isAppearanceLightStatusBars = lightPage
        controller.isAppearanceLightNavigationBars = lightPage
        if (Build.VERSION.SDK_INT >= 29) {
            // Without a scrim the three-button bar shows the page colour like the gesture bar does.
            activity.window.isNavigationBarContrastEnforced = false
        }
    }

    /**
     * Hide or show the status and navigation bars. With transient-by-swipe behaviour an edge
     * swipe reveals them briefly and they hide again by themselves, so reading is never trapped.
     */
    fun setImmersive(activity: Activity, enabled: Boolean) {
        val changed = immersive != enabled
        immersive = enabled
        if (enabled || changed) applyImmersive(activity)
    }

    /** Re-assert which bars show (focus regained, rotation): the system can reveal them. */
    fun reapplyImmersive(activity: Activity) {
        applyImmersive(activity)
    }

    /**
     * A phone on its side has little height to give away, so the status bar steps back there and a
     * swipe from the edge shows it for a moment. Tablets and portrait keep it.
     */
    private fun sideways(activity: Activity): Boolean {
        val now = activity.resources.configuration
        return now.orientation == Configuration.ORIENTATION_LANDSCAPE && now.smallestScreenWidthDp < 600
    }

    /** The app was opened with "New note" and the page has not made it yet. */
    @Volatile var noteAsked = false

    /** Keep the screen the way the reader chose; saved so the next start is already turned. */
    fun setOrientation(activity: Activity, mode: String) {
        activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_ORIENTATION, mode).apply()
        applyOrientation(activity, mode)
    }

    fun restoreOrientation(activity: Activity) {
        val mode = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_ORIENTATION, null) ?: return
        applyOrientation(activity, mode)
    }

    private fun applyOrientation(activity: Activity, mode: String) {
        activity.requestedOrientation = when (mode) {
            // Either way up, but never the other way round.
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    private fun applyImmersive(activity: Activity) {
        val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        if (immersive) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else if (sideways(activity)) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.show(WindowInsetsCompat.Type.navigationBars())
            controller.hide(WindowInsetsCompat.Type.statusBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** Cold start: paint the persisted colour before super.onCreate builds the webview. */
    fun restore(activity: Activity) {
        saved(activity)?.let { apply(activity, it) }
    }

    /** Android 13+: choose the splash theme (used on the next cold start) closest to this page colour. */
    private fun selectSplashTheme(activity: Activity, color: Int) {
        if (Build.VERSION.SDK_INT < 33) return
        val rgb = color and 0xFFFFFF
        val nearest = SPLASH_PALETTE.minByOrNull { (_, value) -> distance(rgb, value) } ?: return
        val id = activity.resources.getIdentifier(
            "Theme.deltos_slate.Starting.${nearest.first}", "style", activity.packageName,
        )
        Log.d(TAG, "splash theme ${nearest.first} -> $id")
        if (id != 0) activity.splashScreen.setSplashScreenTheme(id)
    }

    private fun distance(a: Int, b: Int): Int {
        val dr = ((a shr 16) and 0xFF) - ((b shr 16) and 0xFF)
        val dg = ((a shr 8) and 0xFF) - ((b shr 8) and 0xFF)
        val db = (a and 0xFF) - (b and 0xFF)
        return dr * dr + dg * dg + db * db
    }

    fun update(activity: Activity, color: Int) {
        save(activity, color)
        apply(activity, color)
        selectSplashTheme(activity, color)
        ready = true
    }
}

@TauriPlugin
class SystemChromePlugin(private val activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) {
        super.load(webView)
        SystemChrome.webView = webView
        SystemChrome.saved(activity)?.let { webView.setBackgroundColor(it) }
    }

    @Command
    fun setChrome(invoke: Invoke) {
        val args = invoke.parseArgs(SystemChromeArgs::class.java)
        val color = try {
            Color.parseColor(args.background) or (0xFF shl 24)
        } catch (_: IllegalArgumentException) {
            invoke.reject("invalid colour")
            return
        }
        activity.runOnUiThread {
            SystemChrome.update(activity, color)
            invoke.resolve()
        }
    }

    @Command
    fun setImmersive(invoke: Invoke) {
        val args = invoke.parseArgs(ImmersiveArgs::class.java)
        activity.runOnUiThread {
            SystemChrome.setImmersive(activity, args.enabled)
            invoke.resolve()
        }
    }
    @Command
    fun setOrientation(invoke: Invoke) {
        val args = invoke.parseArgs(OrientationArgs::class.java)
        activity.runOnUiThread {
            SystemChrome.setOrientation(activity, args.mode)
            invoke.resolve()
        }
    }

    @Command
    fun takeQuickNote(invoke: Invoke) {
        val asked = SystemChrome.noteAsked
        SystemChrome.noteAsked = false
        invoke.resolve(JSObject().put("asked", asked))
    }

    @Command
    fun showKeyboard(invoke: Invoke) {
        activity.runOnUiThread {
            SystemChrome.webView?.let { view ->
                view.requestFocus()
                WindowCompat.getInsetsController(activity.window, view).show(WindowInsetsCompat.Type.ime())
            }
            invoke.resolve()
        }
    }
}
