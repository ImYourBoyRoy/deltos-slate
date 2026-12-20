package com.markdownnative.desktop

// Source of truth for the Android half of "Open with" / "Share to Markdown".
// `tauri android init` generates src-tauri/gen/android (git-ignored);
// scripts/android-versions.mjs copies this file into the generated app module
// and adds the matching intent filters to its manifest. The Rust half is
// src-tauri/src/mobile_intents.rs, which registers this class through
// `register_android_plugin` and imports every delivered document in Rust.
//
// This class never reads a file. It only collects the *references* an incoming
// ACTION_VIEW / ACTION_SEND / ACTION_SEND_MULTIPLE intent carries (content
// URIs, or shared text) and forwards them to Rust, which opens them through
// the ContentResolver, bounds the size, sanitises the name and copies them to
// private storage. The webview is never involved.

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class FileIntentHandlerArgs {
    lateinit var handler: Channel
}

@TauriPlugin
class FileIntentPlugin(private val activity: Activity) : Plugin(activity) {
    private val lock = Any()
    private val pending = ArrayList<JSObject>()
    private var channel: Channel? = null

    // Called when the webview exists; also covers a cold start through an intent.
    override fun load(webView: WebView) {
        super.load(webView)
        collect(activity.intent)
        flush()
    }

    // MainActivity is singleTask, so "Open with" while the app runs lands here.
    override fun onNewIntent(intent: Intent) {
        collect(intent)
        flush()
    }

    // Internal: the Rust side registers its listener once, right after loading
    // the plugin. Anything collected earlier is flushed immediately.
    @Command
    fun setEventHandler(invoke: Invoke) {
        val args = invoke.parseArgs(FileIntentHandlerArgs::class.java)
        synchronized(lock) { channel = args.handler }
        invoke.resolve()
        flush()
    }

    private fun collect(intent: Intent?) {
        if (intent == null) return
        val found = ArrayList<JSObject>()
        when (intent.action) {
            Intent.ACTION_VIEW -> intent.data?.let { addUri(found, it) }
            Intent.ACTION_SEND -> {
                val stream = streamExtra(intent)
                if (stream != null) {
                    addUri(found, stream)
                } else {
                    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
                    if (!text.isNullOrBlank() && text.length <= MAX_TEXT_CHARS) {
                        found.add(JSObject().put("text", text))
                    }
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> streamListExtra(intent).forEach { addUri(found, it) }
            else -> Unit
        }
        if (found.isEmpty()) return
        synchronized(lock) {
            for (item in found) {
                if (pending.size >= MAX_ITEMS) break
                pending.add(item)
            }
        }
    }

    // Only `content:` references are forwarded, and never this app's own
    // FileProvider (another app could otherwise point us at our private files).
    private fun addUri(into: MutableList<JSObject>, uri: Uri) {
        if (into.size >= MAX_ITEMS) return
        if (!"content".equals(uri.scheme, ignoreCase = true)) return
        if ("${activity.packageName}.fileprovider".equals(uri.authority, ignoreCase = true)) return
        into.add(JSObject().put("uri", uri.toString()))
    }

    private fun flush() {
        val batch = JSArray()
        val target: Channel
        synchronized(lock) {
            val current = channel ?: return
            if (pending.isEmpty()) return
            target = current
            for (item in pending) batch.put(item)
            pending.clear()
        }
        target.send(JSObject().put("items", batch))
    }

    @Suppress("DEPRECATION")
    private fun streamExtra(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        }

    @Suppress("DEPRECATION")
    private fun streamListExtra(intent: Intent): List<Uri> =
        (if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
        }) ?: emptyList()

    private companion object {
        const val MAX_ITEMS = 5
        const val MAX_TEXT_CHARS = 2_000_000
    }
}
