//! "Open with" and "Share to" on Android.
//!
//! Android delivers `ACTION_VIEW` / `ACTION_SEND` intents to `MainActivity`
//! (a `singleTask` activity, so a running app receives them in `onNewIntent`).
//! The Kotlin half (`src-tauri/mobile-android/FileIntentPlugin.kt`, copied into
//! the generated Android project by `scripts/android-versions.mjs`) collects only
//! the *references* in the intent (`content:` URIs or shared text) and pushes
//! them over a Tauri `Channel`. This module then, entirely in Rust:
//!
//! 1. validates and bounds the batch ([`parse_batch`]),
//! 2. imports each item into private storage through
//!    `mobile_files::import_shared_uri` / `import_shared_text` (size ceiling,
//!    name sanitising, heading-based naming),
//! 3. hands the private copy to the webview as an ordinary one-use document
//!    path grant, exactly like a launch argument on desktop.
//!
//! The same Kotlin plugin also owns the Android **Open file** picker
//! (`pickMarkdown`, `ACTION_OPEN_DOCUMENT` limited to the types the app opens or
//! converts) and exports documents that have no file of their own, such as
//! Google Docs, to an Office file (`describeDocument`). The dialog plugin cannot express that filter on Android (see
//! [`platform::pick_markdown_document`]). The picked URI is imported through the
//! same private-copy flow, after a strict display-name check in Rust.
//!
//! The webview never sees the URI and gets no filesystem capability. Delivery
//! has to cope with a cold start in which the webview is not listening yet, so
//! imported paths wait in [`IncomingDocuments`] until the frontend has asked for
//! its startup paths (`startup_paths`); afterwards they are pushed with the
//! `startup-paths` event the frontend already handles.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use serde::Deserialize;
use std::path::PathBuf;
use std::sync::Mutex;

/// Items accepted from one intent (the Kotlin side already caps it too).
pub(crate) const MAX_BATCH_ITEMS: usize = 5;
/// Documents waiting for the frontend at cold start.
const MAX_QUEUED_DOCUMENTS: usize = 16;
/// Largest shared-text payload accepted from a channel message (bytes).
const MAX_SHARED_TEXT_BYTES: usize = 4 * 1024 * 1024;

/// One document reference taken from an incoming intent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum IncomingItem {
    Uri(String),
    Text(String),
}

#[derive(Deserialize)]
struct RawBatch {
    #[serde(default)]
    items: Vec<RawItem>,
}

#[derive(Deserialize)]
struct RawItem {
    uri: Option<String>,
    text: Option<String>,
}

/// Parse the Kotlin plugin's JSON message. Malformed input yields no items; a
/// URI must use the `content:` scheme and text must be non-blank and bounded.
/// At most [`MAX_BATCH_ITEMS`] items are returned.
pub(crate) fn parse_batch(json: &str) -> Vec<IncomingItem> {
    let Ok(batch) = serde_json::from_str::<RawBatch>(json) else {
        return Vec::new();
    };
    batch
        .items
        .into_iter()
        .filter_map(|item| match (item.uri, item.text) {
            (Some(uri), _) if uri.len() <= 4096 && is_content_uri(&uri) => {
                Some(IncomingItem::Uri(uri))
            }
            (None, Some(text))
                if !text.trim().is_empty() && text.len() <= MAX_SHARED_TEXT_BYTES =>
            {
                Some(IncomingItem::Text(text))
            }
            _ => None,
        })
        .take(MAX_BATCH_ITEMS)
        .collect()
}

fn is_content_uri(raw: &str) -> bool {
    url::Url::parse(raw).is_ok_and(|url| url.scheme() == "content")
}

#[derive(Default)]
struct IncomingState {
    frontend_ready: bool,
    queued: Vec<PathBuf>,
    /// An "Open with" / "Share to" intent reached the app on this launch. It wins
    /// over resuming the last document, even while its import is still running.
    launched_with_items: bool,
}

/// Imported documents waiting for (or being pushed to) the webview.
#[derive(Default)]
pub(crate) struct IncomingDocuments(Mutex<IncomingState>);

impl IncomingDocuments {
    fn state(&self) -> std::sync::MutexGuard<'_, IncomingState> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// An import finished. Returns the path back when the frontend is already
    /// listening (push it now); otherwise it is queued for `startup_paths`.
    pub(crate) fn offer(&self, path: PathBuf) -> Option<PathBuf> {
        let mut state = self.state();
        if state.frontend_ready {
            return Some(path);
        }
        if state.queued.len() >= MAX_QUEUED_DOCUMENTS {
            state.queued.remove(0);
        }
        state.queued.push(path);
        None
    }

    /// The launch intent carried documents (noted before their import finishes).
    pub(crate) fn note_incoming_items(&self) {
        self.state().launched_with_items = true;
    }

    /// True once any intent delivered documents; resuming the last document stands down.
    pub(crate) fn launched_with_items(&self) -> bool {
        self.state().launched_with_items
    }

    /// The frontend asked for its startup paths: everything queued so far is
    /// returned, and later imports are pushed by event instead.
    pub(crate) fn mark_ready_and_take(&self) -> Vec<PathBuf> {
        let mut state = self.state();
        state.frontend_ready = true;
        std::mem::take(&mut state.queued)
    }
}

#[cfg(target_os = "android")]
mod platform {
    use super::*;
    use crate::store::CommandError;
    use crate::{mobile_files, store};
    use tauri::{
        AppHandle, Emitter, Manager,
        ipc::{Channel, InvokeResponseBody},
        plugin::{Builder, PluginHandle, TauriPlugin},
    };
    use tauri_plugin_log::log;

    /// Kotlin class registered through `register_android_plugin` (same package
    /// as the generated `MainActivity`).
    const PLUGIN_CLASS: &str = "FileIntentPlugin";

    #[derive(serde::Serialize)]
    struct EventHandler {
        handler: Channel,
    }

    /// Handle to the Kotlin plugin, kept so Rust can start the Markdown picker.
    struct MarkdownPicker(PluginHandle<tauri::Wry>);

    /// Reply of the Kotlin `pickMarkdown` command. Both fields are absent when
    /// the user dismissed the picker.
    #[derive(Deserialize)]
    struct PickedDocument {
        uri: Option<String>,
        name: Option<String>,
    }

    /// Show the system document picker restricted to Markdown-capable types and
    /// import the choice into private storage.
    ///
    /// `tauri-plugin-dialog` cannot do this: its Android `showFilePicker` turns
    /// each filter extension into a MIME type with `MimeTypeMap`, silently drops
    /// the ones the device does not know (`mdown`, `mkdown`, and `md` on devices
    /// whose map lacks it) and falls back to `intent.type = "*/*"` when nothing
    /// is left, so the user sees every file. The Kotlin `pickMarkdown` command
    /// launches `ACTION_OPEN_DOCUMENT` with an explicit MIME list instead. That
    /// list must include `text/plain` and `application/octet-stream`, so the
    /// display name is validated here before the document is opened or copied.
    ///
    /// `Ok(None)` means the user cancelled. Blocks until the picker closes: call
    /// it from a worker thread, never the Android main thread.
    pub(crate) fn pick_markdown_document(app: &AppHandle) -> Result<Option<PathBuf>, CommandError> {
        let picker = app.try_state::<MarkdownPicker>().ok_or_else(|| {
            CommandError::Unavailable("The document picker is not ready yet.".into())
        })?;
        let picked: PickedDocument = picker
            .0
            .run_mobile_plugin("pickMarkdown", serde_json::json!({}))
            .map_err(|error| CommandError::Io(format!("The document picker failed: {error}")))?;
        let Some(raw) = picked.uri else {
            return Ok(None); // the user cancelled
        };
        let url = url::Url::parse(&raw)
            .ok()
            .filter(|url| url.scheme() == "content")
            .ok_or_else(|| CommandError::Invalid("The selected item is not a document.".into()))?;
        mobile_files::import_picked_markdown(app, url, picked.name).map(Some)
    }

    /// What the provider says about a document, from the Kotlin
    /// `describeDocument` command.
    #[derive(Deserialize)]
    pub(crate) struct DescribedDocument {
        pub(crate) mime: Option<String>,
        /// Set for a document without a file of its own, such as a Google Doc:
        /// the private file the provider exported it to, and its extension.
        pub(crate) path: Option<PathBuf>,
        pub(crate) extension: Option<String>,
    }

    /// Ask for a document's type and, when it has no bytes of its own, for an
    /// Office copy of it. Blocks while the provider exports.
    pub(crate) fn describe_document(
        app: &AppHandle,
        url: &url::Url,
    ) -> Result<DescribedDocument, CommandError> {
        let plugin = app
            .try_state::<MarkdownPicker>()
            .ok_or_else(|| CommandError::Unavailable("The app is still starting.".into()))?;
        let described: DescribedDocument = plugin
            .0
            .run_mobile_plugin(
                "describeDocument",
                serde_json::json!({ "uri": url.as_str() }),
            )
            .map_err(|error| CommandError::Message(error.to_string()))?;
        Ok(described)
    }

    /// Run one of the plugin's commands that only reports success.
    pub(crate) fn run(
        app: &AppHandle,
        command: &str,
        args: serde_json::Value,
    ) -> Result<(), CommandError> {
        app.try_state::<MarkdownPicker>()
            .ok_or_else(|| CommandError::Unavailable("The app is still starting.".into()))?
            .0
            .run_mobile_plugin::<()>(command, args)
            .map_err(|error| CommandError::Message(error.to_string()))
    }

    /// Ask Android to keep read and write access to a chosen document across
    /// restarts. Providers may refuse; the document then works until the app
    /// closes, and a later save reports that the original is unavailable.
    pub(crate) fn persist_access(app: &AppHandle, url: &url::Url) {
        if let Some(plugin) = app.try_state::<MarkdownPicker>()
            && let Err(error) = plugin.0.run_mobile_plugin::<()>(
                "persistAccess",
                serde_json::json!({ "uri": url.as_str() }),
            )
        {
            log::warn!("document access will not outlive this session: {error}");
        }
    }

    pub(crate) fn init() -> TauriPlugin<tauri::Wry> {
        Builder::new("file-intents")
            .setup(|app, api| {
                let handle = api.register_android_plugin(&app.config().identifier, PLUGIN_CLASS)?;
                app.manage(MarkdownPicker(handle.clone()));
                let app = app.clone();
                let handler = Channel::new(move |body| {
                    if let InvokeResponseBody::Json(json) = body {
                        let items = parse_batch(&json);
                        if !items.is_empty() {
                            if let Some(incoming) = app.try_state::<IncomingDocuments>() {
                                incoming.note_incoming_items();
                            }
                            let app = app.clone();
                            // The channel callback must not block the Android
                            // main thread; importing reads through it.
                            std::thread::spawn(move || import_items(&app, items));
                        }
                    }
                    Ok(())
                });
                handle.run_mobile_plugin::<()>("setEventHandler", EventHandler { handler })?;
                Ok(())
            })
            .build()
    }

    fn import_items(app: &AppHandle, items: Vec<IncomingItem>) {
        for item in items {
            let imported = match &item {
                IncomingItem::Uri(uri) => mobile_files::import_shared_uri(app, uri),
                IncomingItem::Text(text) => mobile_files::import_shared_text(app, text),
            };
            match imported {
                Ok(path) => deliver(app, path),
                Err(error) => {
                    log::warn!("could not open the shared document: {error}");
                    let _ = app.emit("open-with-failed", error.to_string());
                }
            }
        }
    }

    fn deliver(app: &AppHandle, path: PathBuf) {
        let Some(incoming) = app.try_state::<IncomingDocuments>() else {
            return;
        };
        let Some(path) = incoming.offer(path) else {
            return; // queued until the frontend asks for its startup paths
        };
        let state = app.state::<store::SharedState>();
        let grants =
            store::startup_path_grants(state.inner(), [path.to_string_lossy().into_owned()]);
        if grants.is_empty() {
            return;
        }
        if let Err(error) = app.emit("startup-paths", grants) {
            log::warn!("could not deliver the shared document: {error}");
        }
    }
}

#[cfg(target_os = "android")]
pub(crate) use platform::{describe_document, init, persist_access, pick_markdown_document, run};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_keep_only_content_uris_and_real_text() {
        let json = r##"{"items":[
            {"uri":"content://com.android.providers.downloads.documents/document/msf%3A1"},
            {"uri":"file:///data/data/app/secret.md"},
            {"uri":"https://example.com/a.md"},
            {"uri":"not a url"},
            {"text":"# Title\nbody"},
            {"text":"   \n"},
            {},
            {"uri":"content://a/b","text":"ignored text"}
        ]}"##;
        assert_eq!(
            parse_batch(json),
            vec![
                IncomingItem::Uri(
                    "content://com.android.providers.downloads.documents/document/msf%3A1".into()
                ),
                IncomingItem::Text("# Title\nbody".into()),
                IncomingItem::Uri("content://a/b".into()),
            ]
        );
    }

    #[test]
    fn malformed_or_oversized_batches_are_dropped_or_capped() {
        assert!(parse_batch("").is_empty());
        assert!(parse_batch("{").is_empty());
        assert!(parse_batch(r#"{"items":"x"}"#).is_empty());
        assert!(parse_batch(r#"{}"#).is_empty());
        let many = (0..20)
            .map(|index| format!(r#"{{"uri":"content://h/{index}"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            parse_batch(&format!(r#"{{"items":[{many}]}}"#)).len(),
            MAX_BATCH_ITEMS
        );
        let long_uri = format!("content://h/{}", "a".repeat(5000));
        assert!(parse_batch(&format!(r#"{{"items":[{{"uri":"{long_uri}"}}]}}"#)).is_empty());
        let huge = "x".repeat(MAX_SHARED_TEXT_BYTES + 1);
        assert!(parse_batch(&format!(r#"{{"items":[{{"text":"{huge}"}}]}}"#)).is_empty());
    }

    #[test]
    fn a_launch_intent_is_remembered_before_its_import_finishes() {
        let incoming = IncomingDocuments::default();
        assert!(!incoming.launched_with_items());
        incoming.note_incoming_items();
        assert!(incoming.launched_with_items());
    }

    #[test]
    fn documents_queue_until_the_frontend_is_ready_then_push() {
        let incoming = IncomingDocuments::default();
        assert!(incoming.offer(PathBuf::from("a.md")).is_none());
        assert!(incoming.offer(PathBuf::from("b.md")).is_none());
        assert_eq!(
            incoming.mark_ready_and_take(),
            vec![PathBuf::from("a.md"), PathBuf::from("b.md")]
        );
        assert_eq!(
            incoming.offer(PathBuf::from("c.md")),
            Some(PathBuf::from("c.md")),
            "after startup_paths, imports are pushed"
        );
        assert!(incoming.mark_ready_and_take().is_empty());
    }

    #[test]
    fn the_cold_start_queue_is_bounded_and_drops_the_oldest() {
        let incoming = IncomingDocuments::default();
        for index in 0..(MAX_QUEUED_DOCUMENTS + 3) {
            incoming.offer(PathBuf::from(format!("{index}.md")));
        }
        let taken = incoming.mark_ready_and_take();
        assert_eq!(taken.len(), MAX_QUEUED_DOCUMENTS);
        assert_eq!(taken[0], PathBuf::from("3.md"));
    }
}
