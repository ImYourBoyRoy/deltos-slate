package com.deltos.slate

// Source of truth for the Android half of "Open with" / "Share to Markdown".
// `tauri android init` generates src-tauri/gen/android (git-ignored);
// scripts/android-versions.mjs copies this file into the generated app module
// and adds the matching intent filters to its manifest. The Rust half is
// src-tauri/src/mobile_intents.rs, which registers this class through
// `register_android_plugin` and imports every delivered document in Rust.
//
// For incoming files this class only collects the *references* an
// ACTION_VIEW / ACTION_SEND / ACTION_SEND_MULTIPLE intent carries (content
// URIs, or shared text) and forwards them to Rust, which opens them through
// the ContentResolver, bounds the size, sanitises the name and copies them to
// private storage. The webview is never involved.
//
// It also hosts the "Open file" picker (`pickMarkdown`). tauri-plugin-dialog
// cannot restrict the Android picker to Markdown (it derives MIME types from
// extensions with MimeTypeMap and falls back to "*/*"), so Rust calls this
// command instead. It only launches ACTION_OPEN_DOCUMENT and reports the chosen
// content URI plus its provider display name; Rust validates the name (the MIME
// list has to include text/plain and application/octet-stream, which admit
// non-Markdown files too) and imports the document. `describeDocument` is the one
// place that reads: a Google Doc, Sheet or Slides file has no bytes a file
// descriptor could give Rust, so the provider's Office export is copied to a private
// cache file that Rust reads and deletes.

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.OperationCanceledException
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.InputStream
import java.io.OutputStream

@InvokeArg
class FileIntentHandlerArgs {
    lateinit var handler: Channel
}

@InvokeArg
class ShareFileArgs {
    lateinit var path: String
    lateinit var mime: String
}

@InvokeArg
class PrintPageArgs {
    lateinit var title: String
}

@InvokeArg
class PersistAccessArgs {
    lateinit var uri: String
}

@TauriPlugin
class FileIntentPlugin(private val activity: Activity) : Plugin(activity) {
    private val lock = Any()
    private val pending = ArrayList<JSObject>()
    private var channel: Channel? = null
    private var webView: WebView? = null

    // Called when the webview exists; also covers a cold start through an intent.
    override fun load(webView: WebView) {
        super.load(webView)
        this.webView = webView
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
            // Without CATEGORY_OPENABLE, so that Google Docs, Sheets and Slides can be
            // chosen too: they have no file, but Drive exports one (describeDocument).
            intent.type = "*/*"
            intent.putExtra(Intent.EXTRA_MIME_TYPES, DOCUMENT_MIME_TYPES)
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
            intent.addFlags(ACCESS_FLAGS or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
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
                    persist(uri)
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

    // Internal: only Rust calls this. Resolves with the document's `mime`. A document
    // without bytes of its own (a Google Doc, Sheet or Slides file in Drive) is exported
    // to a private Office file first, reported as `path` and `extension`.
    @Command
    fun describeDocument(invoke: Invoke) {
        val uri = Uri.parse(invoke.parseArgs(PersistAccessArgs::class.java).uri)
        // The provider may download for a while; commands arrive on the main thread.
        Thread {
            try {
                invoke.resolve(describe(uri))
            } catch (ex: OperationCanceledException) {
                invoke.reject("Google Drive took too long to prepare this document. Check the connection and try again.")
            } catch (ex: Exception) {
                invoke.reject(ex.message ?: "This document could not be read")
            }
        }.start()
    }

    private fun describe(uri: Uri): JSObject {
        val resolver = activity.contentResolver
        var mime = try { resolver.getType(uri) } catch (ex: Exception) { null }
        var virtual = false
        try {
            resolver.query(uri, arrayOf(Document.COLUMN_FLAGS, Document.COLUMN_MIME_TYPE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val flags = cursor.getColumnIndex(Document.COLUMN_FLAGS)
                    if (flags >= 0 && !cursor.isNull(flags)) {
                        virtual = cursor.getInt(flags) and Document.FLAG_VIRTUAL_DOCUMENT != 0
                    }
                    val type = cursor.getColumnIndex(Document.COLUMN_MIME_TYPE)
                    if (mime == null && type >= 0 && !cursor.isNull(type)) mime = cursor.getString(type)
                }
            }
        } catch (ex: Exception) {
            // Not a document provider; the type alone decides.
        }
        val reply = JSObject()
        mime?.let { reply.put("mime", it) }
        if (!virtual && mime?.startsWith(GOOGLE_MIME_PREFIX) != true) return reply

        val offered = resolver.getStreamTypes(uri, "*/*") ?: emptyArray()
        val (type, extension) = EXPORT_TYPES.firstOrNull { (wanted, _) ->
            offered.any { it.equals(wanted, ignoreCase = true) }
        } ?: throw IllegalStateException("This kind of Google file cannot be opened. Docs, Sheets and Slides can.")
        val signal = CancellationSignal()
        val timer = Handler(Looper.getMainLooper())
        timer.postDelayed({ signal.cancel() }, EXPORT_TIMEOUT_MS)
        val file = File.createTempFile("export", ".$extension", activity.cacheDir)
        try {
            val source = resolver.openTypedAssetFileDescriptor(uri, type, null, signal)
                ?: throw IllegalStateException("Google Drive did not provide this document")
            // A transfer that stalls does not notice the signal, so close it instead.
            signal.setOnCancelListener { try { source.close() } catch (ex: Exception) { } }
            source.use { descriptor ->
                descriptor.createInputStream().use { input ->
                    file.outputStream().use { output -> copyBounded(input, output, signal) }
                }
            }
        } catch (ex: Exception) {
            file.delete()
            throw if (signal.isCanceled) OperationCanceledException() else ex
        } finally {
            timer.removeCallbacksAndMessages(null)
        }
        return reply.put("path", file.absolutePath).put("extension", extension)
    }

    private fun copyBounded(input: InputStream, output: OutputStream, signal: CancellationSignal) {
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            signal.throwIfCanceled()
            val count = input.read(buffer)
            if (count < 0) return
            total += count
            if (total > MAX_EXPORT_BYTES) {
                throw IllegalStateException("This document is larger than 30 MB, which is too large to convert.")
            }
            output.write(buffer, 0, count)
        }
    }

    // Internal: Rust calls this for a document created with the save dialog, so
    // Save can update it after a restart too.
    @Command
    fun persistAccess(invoke: Invoke) {
        val args = invoke.parseArgs(PersistAccessArgs::class.java)
        if (persist(Uri.parse(args.uri))) invoke.resolve() else invoke.reject("The provider offers no lasting access")
    }

    // Offer one file Rust wrote to the cache to other apps, read-only.
    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.parseArgs(ShareFileArgs::class.java)
        try {
            val file = File(args.path)
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType(args.mime)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_SUBJECT, file.nameWithoutExtension)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            // Lets the share sheet itself read the file for its preview.
            send.clipData = ClipData.newRawUri(file.name, uri)
            activity.startActivity(Intent.createChooser(send, null))
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not share the file")
        }
    }

    // The system print dialog, which also saves as PDF.
    @Command
    fun printPage(invoke: Invoke) {
        val args = invoke.parseArgs(PrintPageArgs::class.java)
        activity.runOnUiThread {
            try {
                val view = webView ?: throw IllegalStateException("The page is not ready")
                val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                manager.print(
                    args.title,
                    WhitePagePrintAdapter(activity, view, view.createPrintDocumentAdapter(args.title)),
                    PrintAttributes.Builder().build(),
                )
                invoke.resolve()
            } catch (ex: Exception) {
                invoke.reject(ex.message ?: "Could not print")
            }
        }
    }

    // Keep write access when the provider grants it, else at least read access.
    private fun persist(uri: Uri): Boolean {
        for (flags in intArrayOf(ACCESS_FLAGS, Intent.FLAG_GRANT_READ_URI_PERMISSION)) {
            try {
                activity.contentResolver.takePersistableUriPermission(uri, flags)
                return true
            } catch (ex: SecurityException) {
                // Not offered with these flags.
            }
        }
        return false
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
        const val HANDLED_EXTRA = "com.deltos.slate.intent_handled"
        // Types providers use for .md/.markdown files, then the ones the app converts.
        // text/plain and application/octet-stream also admit other files; Rust checks
        // the name.
        private val DOCUMENT_MIME_TYPES = arrayOf(
            "text/markdown",
            "text/x-markdown",
            "text/plain",
            "application/octet-stream",
            "application/vnd.deltos.slate+zip",
            // .slate and .textpack are zip archives.
            "application/zip",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
            "application/vnd.ms-word.document.macroEnabled.12",
            "application/vnd.ms-excel.sheet.macroEnabled.12",
            "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
            "application/vnd.ms-excel",
            "application/vnd.oasis.opendocument.text",
            "application/vnd.oasis.opendocument.spreadsheet",
            "application/vnd.oasis.opendocument.presentation",
            "text/csv",
            "text/comma-separated-values",
            "text/tab-separated-values",
            "text/html",
            "application/vnd.google-apps.document",
            "application/vnd.google-apps.spreadsheet",
            "application/vnd.google-apps.presentation"
        )
        private const val GOOGLE_MIME_PREFIX = "application/vnd.google-apps."
        // What a document without a file is exported to. Never PDF: it has no structure.
        private val EXPORT_TYPES = listOf(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to "docx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to "xlsx",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation" to "pptx",
        )
        private const val EXPORT_TIMEOUT_MS = 60_000L
        private const val MAX_EXPORT_BYTES = 30L * 1024 * 1024
        private const val ACCESS_FLAGS =
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        private const val MAX_ITEMS = 5
        private const val MAX_TEXT_CHARS = 2_000_000
    }
}

/**
 * Prints the page on white. The WebView paints its own background colour into the margins of every
 * sheet, and the app keeps that colour matched to the theme, so it is white while the job is open.
 */
private class WhitePagePrintAdapter(
    private val context: Context,
    private val view: WebView,
    private val page: PrintDocumentAdapter,
) : PrintDocumentAdapter() {
    override fun onStart() {
        view.setBackgroundColor(Color.WHITE)
        page.onStart()
    }

    override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes?,
        cancellationSignal: CancellationSignal?,
        callback: LayoutResultCallback?,
        extras: Bundle?,
    ) = page.onLayout(oldAttributes, newAttributes, cancellationSignal, callback, extras)

    override fun onWrite(
        pages: Array<out PageRange>?,
        destination: ParcelFileDescriptor?,
        cancellationSignal: CancellationSignal?,
        callback: WriteResultCallback?,
    ) = page.onWrite(pages, destination, cancellationSignal, callback)

    override fun onFinish() {
        page.onFinish()
        SystemChrome.saved(context)?.let { view.setBackgroundColor(it) }
    }
}
