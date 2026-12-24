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
//
// It also hosts the "Open Markdown" picker (`pickMarkdown`). tauri-plugin-dialog
// cannot restrict the Android picker to Markdown (it derives MIME types from
// extensions with MimeTypeMap and falls back to "*/*"), so Rust calls this
// command instead. It only launches ACTION_OPEN_DOCUMENT and reports the chosen
// content URI plus its provider display name; Rust validates the name (the MIME
// list has to include text/plain and application/octet-stream, which admit
// non-Markdown files too) and imports the document.

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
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

    // Internal: only Rust calls this (never the webview). Resolves with
    // `{ uri, name }` for a chosen document, or `{}` when the user dismisses the
    // picker. Markdown files are reported under different types depending on the
    // provider and Android version, hence the list; images, PDFs, audio, video
    // and the like are kept out of the picker by the type filter.
    @Command
    fun pickMarkdown(invoke: Invoke) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            intent.addCategory(Intent.CATEGORY_OPENABLE)
            intent.type = "*/*"
            intent.putExtra(Intent.EXTRA_MIME_TYPES, MARKDOWN_MIME_TYPES)
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
            startActivityForResult(invoke, intent, "pickMarkdownResult")
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not open the document picker")
        }
    }

    @ActivityCallback
    fun pickMarkdownResult(invoke: Invoke, result: ActivityResult) {
        try {
            when (result.resultCode) {
                Activity.RESULT_OK -> {
                    val uri = result.data?.data
                    if (uri == null) {
                        invoke.reject("No document was selected")
                        return
                    }
                    val reply = JSObject().put("uri", uri.toString())
                    displayName(uri)?.let { reply.put("name", it) }
                    invoke.resolve(reply)
                }
                Activity.RESULT_CANCELED -> invoke.resolve(JSObject())
                else -> invoke.reject("Could not pick a document")
            }
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not read the picked document")
        }
    }

    // The provider's own file name (a document URI usually carries only an id).
    private fun displayName(uri: Uri): String? =
        try {
            activity.contentResolver
                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (column >= 0 && cursor.moveToFirst() && !cursor.isNull(column)) {
                        cursor.getString(column)
                    } else {
                        null
                    }
                }
        } catch (ex: Exception) {
            null
        }

    private fun collect(intent: Intent?) {
        if (intent == null) return
        // The system re-delivers an activity's ORIGINAL intent when it restores it after
        // process death (MainActivity marks it handled when it is recreated from saved
        // state) and the same
        // intent object can reach us twice. Either would import the same file again, so
        // each intent is consumed once and a history launch is never a new share.
        if (intent.getBooleanExtra(HANDLED_EXTRA, false)) return
        intent.putExtra(HANDLED_EXTRA, true)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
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

    companion object {
        /** Set on an intent that has been consumed, or that must not be consumed again. */
        const val HANDLED_EXTRA = "com.markdownnative.desktop.intent_handled"
        // Types providers use for .md/.markdown files. text/plain and
        // application/octet-stream also admit other files; Rust checks the name.
        private val MARKDOWN_MIME_TYPES = arrayOf(
            "text/markdown",
            "text/x-markdown",
            "text/plain",
            "application/octet-stream"
        )
        private const val MAX_ITEMS = 5
        private const val MAX_TEXT_CHARS = 2_000_000
    }
}
