#[path = "store_types.rs"]
mod store_types;
pub(crate) use store_types::*;
#[path = "store_workspace.rs"]
mod store_workspace;
pub(crate) use store_workspace::*;
#[path = "store_documents.rs"]
mod store_documents;
pub(crate) use store_documents::*;
#[path = "store_assets.rs"]
mod store_assets;
pub(crate) use store_assets::*;
#[path = "store_paths.rs"]
mod store_paths;
pub(crate) use store_paths::*;
#[path = "store_files.rs"]
mod store_files;
pub(crate) use store_files::*;
#[path = "store_library.rs"]
mod store_library;
pub(crate) use store_library::*;
#[path = "store_recovery.rs"]
mod store_recovery;
pub(crate) use store_recovery::*;
#[path = "store_history.rs"]
mod store_history;
pub(crate) use store_history::*;

use crate::markdown;
use crate::model::{
    ConflictResult, DocumentMeta, OpenedDocument, RecoverySnapshot, SaveResult, WorkspaceInfo,
};
use crate::performance;
use crate::security;
use crate::source_format::{decode_bytes, encode_source, infer_text_format};
use crate::workspace_scan::stable_id;
use anyhow::{Context, Result, anyhow};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_log::log;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

#[tauri::command]
pub async fn save_document(
    app: AppHandle,
    document_id: String,
    expected_revision: String,
    source: String,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SharedState>();
        save_document_inner(app.clone(), state, document_id, expected_revision, source)
    })
    .await
    .map_err(|error| CommandError::Message(format!("save worker failed: {error}")))?
}

fn save_document_inner(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    expected_revision: String,
    source: String,
) -> Result<SaveResult, CommandError> {
    let record = document_record(&state, &document_id)?;

    let result = save_record(&record, &expected_revision, &source, |replaced| {
        keep_replaced(&app, &record.path, replaced);
    })?;
    #[cfg(mobile)]
    crate::mobile_files::spawn_write_back(
        app.clone(),
        document_id,
        crate::textpack::user_path(&record.path),
    );
    if let Some(workspace_id) = record.workspace_id.as_deref()
        && let Err(error) = queue_workspace_index(&app, state.inner(), workspace_id)
    {
        log::warn!("workspace re-index after save was not queued: {error}");
        let payload = serde_json::json!({
            "workspaceId": workspace_id,
            "ok": false,
            "indexing": false,
            "error": error.to_string(),
        });
        if let Err(emit_error) = app.emit("workspace-indexed", payload) {
            log::warn!("could not emit workspace-indexed: {emit_error}");
        }
    }
    Ok(result)
}

fn save_record(
    record: &StoredDocument,
    expected_revision: &str,
    source: &str,
    before_replacing: impl FnOnce(&[u8]),
) -> Result<SaveResult, CommandError> {
    if !crate::textpack::user_path(&record.path).is_file() {
        return Err(CommandError::Message(
            "The original file is missing. Use Save As to choose a new Markdown path.".into(),
        ));
    }

    let _write_lock = acquire_write_lock(&record.path);
    if let Some(parent) = record.path.parent() {
        remove_legacy_lock_files(parent);
    }
    crate::textpack::sync_locked(&record.path)?;
    let current_bytes = fs::read(&record.path)?;
    let current_revision = revision_for(&current_bytes);
    if current_revision != expected_revision {
        let (disk_source, encoding, _bom, line_ending, final_newline, _sequences) =
            decode_bytes(&current_bytes, &record.path)?;
        let shown = crate::textpack::user_path(&record.path);
        let disk_meta = DocumentMeta {
            path: crate::display_path::display_string(&shown),
            file_name: shown
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_owned(),
            bytes: current_bytes.len() as u64,
            encoding,
            line_ending,
            final_newline,
            modified_at: fs::metadata(&shown)
                .ok()
                .and_then(|metadata| metadata.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|time| time.as_secs().to_string()),
            profile: "github".to_owned(),
        };
        return Err(CommandError::Conflict(Box::new(ConflictResult {
            current_revision,
            disk_source,
            disk_meta,
        })));
    }

    let bytes = encode_source(
        source,
        &record.encoding,
        record.bom,
        &record.line_ending,
        record.final_newline,
        &record.newline_sequences,
    )?;
    before_replacing(&current_bytes);
    if !crate::textpack::save_locked(&record.path, &bytes, source)? {
        atomic_write_locked(&record.path, &bytes)?;
    }
    let meta = document_meta(&record.path, &bytes, record, "github")?;
    Ok(SaveResult {
        revision: revision_for(&bytes),
        meta,
    })
}

#[tauri::command]
pub async fn check_document_revision(
    app: AppHandle,
    document_id: String,
    expected_revision: String,
) -> Result<bool, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let record = document_record(state.inner(), &document_id)?;
        crate::textpack::sync(&record.path)?;
        let bytes = fs::read(&record.path)?;
        Ok(revision_for(&bytes) == expected_revision)
    })
    .await
}

#[tauri::command]
pub async fn save_document_as(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    path_grant: String,
    source: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let target = take_path_grant(state.inner(), path_grant, PathGrantKind::Save)?;
    let target_identity = fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
    let record = document_record(state.inner(), &document_id)?;
    if !security::is_document(&target) {
        return Err(CommandError::Invalid(
            "Save As requires a Markdown or Slate file path.".into(),
        ));
    }
    let target_already_open = lock_state(&state).documents.values().any(|candidate| {
        candidate.id != document_id
            && crate::textpack::user_path(&candidate.path) == target_identity
    });
    if target_already_open {
        return Err(CommandError::Invalid(
            "Save As cannot replace a file that is already open in another tab.".into(),
        ));
    }
    {
        let target = target.clone();
        let export_app = app.clone();
        let workspace_root = explicit_workspace_root(state.inner(), &record);
        let profile = profile.clone().unwrap_or_else(|| "github".into());
        run_blocking(move || {
            let _write_lock = acquire_write_lock(&target);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            if crate::textpack::is_pack(&target) {
                return save_as_pack(
                    &export_app,
                    &record,
                    &source,
                    &profile,
                    workspace_root.as_deref(),
                    &target,
                );
            }
            // A bundle saved as plain Markdown needs its images beside it.
            copy_companion_files(&record.path, &source, &target)?;
            let bytes = encode_source(
                &source,
                &record.encoding,
                record.bom,
                &record.line_ending,
                record.final_newline,
                &record.newline_sequences,
            )?;
            // Mobile: `target` is a private working copy; also export the same
            // bytes to the URI the user picked (see mobile_files.rs).
            #[cfg(mobile)]
            crate::mobile_files::export_to_destination(&export_app, &target, &bytes)?;
            atomic_write_locked(&target, &bytes)?;
            Ok(())
        })
        .await?;
    }
    let opened = open_path(
        app.clone(),
        state.clone(),
        target,
        profile,
        compatibility_target,
    )
    .await?;
    // The UI decides whether the old tab was replaced or retained after the
    // native I/O completes. Keep the old record and recovery snapshot here so
    // a raced edit can remain saveable in its original tab.
    crate::render_frame::response_for_opened(&opened)
}

/// The root local references may use besides the document's own folder.
pub(crate) fn explicit_workspace_root(
    state: &SharedState,
    record: &StoredDocument,
) -> Option<PathBuf> {
    let id = record.workspace_id.as_deref()?;
    workspace_record(state, id)
        .ok()
        .map(|workspace| workspace.root)
}

fn save_as_pack(
    app: &AppHandle,
    record: &StoredDocument,
    source: &str,
    profile: &str,
    workspace_root: Option<&Path>,
    target: &Path,
) -> Result<(), CommandError> {
    use crate::bundle_export;
    let mut bundle = bundle_export::collect(
        record,
        source,
        profile,
        workspace_root,
        &std::collections::HashMap::new(),
    );
    bundle
        .assets
        .extend(crate::convert_commands::extra_files(&record.path, source));
    let bytes = bundle_export::pack_bytes(target, &bundle)?;
    #[cfg(mobile)]
    crate::mobile_files::export_to_destination(app, target, &bytes)?;
    atomic_write_locked(target, &bytes)?;
    if let Err(error) = app.emit("textpack-saved", &bundle.report) {
        log::warn!("could not report the TextPack contents: {error}");
    }
    Ok(())
}

/// Copy the images of a TextPack next to a Markdown copy of its text. Nothing
/// is overwritten: a different file with the same name stops the save before
/// anything is written.
fn copy_companion_files(document: &Path, source: &str, target: &Path) -> Result<(), CommandError> {
    let folder = target.parent().unwrap_or(Path::new("."));
    let mut pending = Vec::new();
    for (relative, from) in crate::textpack::companion_files(document, source) {
        let to = folder.join(&relative);
        if to.exists() {
            if fs::read(&to)? == fs::read(&from)? {
                continue;
            }
            return Err(CommandError::Invalid(format!(
                "The folder already has a different {}. Choose an empty folder.",
                relative.display()
            )));
        }
        pending.push((from, to));
    }
    for (from, to) in pending {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        crate::asset_ops::create_asset_file_exclusive(&to, &fs::read(from)?)?;
    }
    Ok(())
}

/// Write an exported file to the place the user picked (a content URI on
/// mobile, a path on desktop).
pub(crate) fn write_export_target(
    app: &AppHandle,
    target: &Path,
    bytes: &[u8],
) -> Result<(), CommandError> {
    #[cfg(mobile)]
    {
        if !crate::mobile_files::export_to_destination(app, target, bytes)? {
            // Staged to be shared (mobile_library.rs), not saved somewhere.
            return atomic_write(target, bytes).map_err(CommandError::from);
        }
        // Only the exported copy matters; drop the empty staging folder.
        if let Some(parent) = target.parent() {
            let _ = fs::remove_dir(parent);
        }
        Ok(())
    }
    #[cfg(desktop)]
    {
        let _ = app;
        atomic_write(target, bytes).map_err(CommandError::from)
    }
}

#[tauri::command]
pub async fn close_document(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
) -> Result<(), CommandError> {
    clear_recovery(app, document_id.clone()).await?;
    drop_document(&state, &document_id);
    Ok(())
}

#[tauri::command]
pub async fn inspect_document(
    app: AppHandle,
    document_id: String,
) -> Result<ConflictResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_document_inner(app.state::<SharedState>(), document_id)
    })
    .await
    .map_err(|error| CommandError::Message(format!("inspection worker failed: {error}")))?
}

fn inspect_document_inner(
    state: State<'_, SharedState>,
    document_id: String,
) -> Result<ConflictResult, CommandError> {
    let record = document_record(&state, &document_id)?;
    crate::textpack::sync(&record.path)?;
    let current_bytes = fs::read(&record.path).map_err(|e| CommandError::Message(e.to_string()))?;
    let (disk_source, encoding, _bom, line_ending, final_newline, newline_sequences) =
        decode_bytes(&current_bytes, &record.path)?;
    let mut disk_record = record.clone();
    disk_record.encoding = encoding;
    disk_record.line_ending = line_ending;
    disk_record.final_newline = final_newline;
    disk_record.newline_sequences = newline_sequences;
    Ok(ConflictResult {
        current_revision: revision_for(&current_bytes),
        disk_source,
        disk_meta: document_meta(&record.path, &current_bytes, &disk_record, "github")?,
    })
}

#[tauri::command]
pub async fn adopt_disk_revision(
    app: AppHandle,
    document_id: String,
) -> Result<SaveResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        adopt_disk_revision_inner(app.state::<SharedState>(), document_id)
    })
    .await
    .map_err(|error| CommandError::Message(format!("revision worker failed: {error}")))?
}

fn adopt_disk_revision_inner(
    state: State<'_, SharedState>,
    document_id: String,
) -> Result<SaveResult, CommandError> {
    let mut record = document_record(&state, &document_id)?;
    crate::textpack::sync(&record.path)?;
    refresh_record_format(&mut record)?;
    let bytes = fs::read(&record.path).map_err(|e| CommandError::Message(e.to_string()))?;
    let meta = document_meta(&record.path, &bytes, &record, "github")?;
    lock_state(&state)
        .documents
        .insert(record.id.clone(), record);
    Ok(SaveResult {
        revision: revision_for(&bytes),
        meta,
    })
}

pub(crate) fn lint_context(
    state: &SharedState,
    document_id: &str,
) -> Option<(PathBuf, Option<PathBuf>)> {
    let state = state.lock().ok()?;
    let record = state.documents.get(document_id)?;
    let document_dir = record.path.parent()?.to_path_buf();
    let workspace_root = record.workspace_id.as_ref().and_then(|workspace_id| {
        state
            .workspaces
            .get(workspace_id)
            .map(|workspace| workspace.root.clone())
    });
    Some((document_dir, workspace_root))
}

fn drop_document(state: &State<'_, SharedState>, document_id: &str) {
    let mut state = lock_state(state);
    state.watchers.remove(document_id);
    state.documents.remove(document_id);
    state
        .media_grants
        .retain(|_, grant| grant.document_id != document_id);
    state.block_render_caches.remove(document_id);
    state.render_generations.remove(document_id);
    // A closed document may have been the last reference to an old workspace.
    prune_workspaces(&mut state);
    let staged = state
        .staged_assets
        .extract_if(|_, asset| asset.document_id == document_id)
        .map(|(_, asset)| asset.path)
        .collect::<Vec<_>>();
    drop(state);
    for path in staged {
        if let Err(error) = fs::remove_file(&path)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            log::warn!("could not remove staged asset {}: {error}", path.display());
        }
    }
}

pub fn revision_for(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("sha256:{}", BASE64.encode(hasher.finalize()))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let _lock = acquire_write_lock(path);
    atomic_write_locked(path, bytes)
}

/// In-process, per-path write serialisation. Revision check + atomic replace
/// for one file must not interleave with another writer of the same file in
/// this process. The lock lives in memory: an on-disk lock file next to the
/// document would be visible to the user, never cleaned up, and (when named
/// after an id containing `:`) would create an NTFS alternate data stream.
pub(crate) struct WriteLock {
    key: String,
}

fn write_lock_registry() -> &'static (
    std::sync::Mutex<std::collections::HashSet<String>>,
    std::sync::Condvar,
) {
    static REGISTRY: std::sync::OnceLock<(
        std::sync::Mutex<std::collections::HashSet<String>>,
        std::sync::Condvar,
    )> = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| {
        (
            std::sync::Mutex::new(std::collections::HashSet::new()),
            std::sync::Condvar::new(),
        )
    })
}

pub(crate) fn acquire_write_lock(path: &Path) -> WriteLock {
    let key = if cfg!(any(windows, target_os = "macos")) {
        path.to_string_lossy().to_lowercase()
    } else {
        path.to_string_lossy().into_owned()
    };
    let (locked, released) = write_lock_registry();
    let mut held = locked
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while held.contains(&key) {
        held = released
            .wait(held)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
    }
    held.insert(key.clone());
    WriteLock { key }
}

impl Drop for WriteLock {
    fn drop(&mut self) {
        let (locked, released) = write_lock_registry();
        locked
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.key);
        released.notify_all();
    }
}

/// Earlier versions wrote `.markdown-desktop-<id>.lock` beside each saved
/// document, where `<id>` contained a colon. On NTFS that created an empty
/// `.markdown-desktop-id` file with a hidden stream. Remove those leftovers
/// from the folder being saved into (exact names only, best effort).
fn remove_legacy_lock_files(parent: &Path) {
    let stray = parent.join(".markdown-desktop-id");
    if let Ok(metadata) = fs::symlink_metadata(&stray)
        && metadata.is_file()
        && metadata.len() == 0
        && let Err(error) = fs::remove_file(&stray)
    {
        log::debug!(
            "could not remove legacy lock stub {}: {error}",
            stray.display()
        );
    }
    #[cfg(not(windows))]
    if let Ok(entries) = fs::read_dir(parent) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with(".markdown-desktop-id:") && name.ends_with(".lock") {
                remove_file_logged(entry.path());
            }
        }
    }
}

pub(crate) fn atomic_write_locked(path: &Path, bytes: &[u8]) -> Result<()> {
    // The lock serializes revision checks and replacement for this path. The
    // temporary file is flushed before rename, and the parent directory is
    // flushed where the platform permits it. Directory metadata flushing is
    // best-effort on Windows, so this is crash-consistent replacement rather
    // than a claim of power-loss durability on every filesystem.
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("file has no parent directory"))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    commit_temp_file(temp, path)
}

/// Flush a finished temporary file and move it over `path`.
pub(crate) fn commit_temp_file(temp: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("file has no parent directory"))?;
    #[cfg(not(windows))]
    if let Ok(metadata) = fs::metadata(path) {
        temp.as_file().set_permissions(metadata.permissions())?;
    }
    temp.as_file().sync_all()?;
    replace_file(temp, path)?;
    let _ = fs::File::open(parent).and_then(|directory| directory.sync_all());
    Ok(())
}

fn replace_file(temp: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    // ReplaceFileW opens the replacement for DELETE/WRITE_DAC; release our
    // temporary-file handle before it attempts the atomic replacement.
    let temp = temp.into_temp_path();
    #[cfg(windows)]
    if path.exists() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
        let destination = path
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>();
        let replacement = temp
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>();
        // Preserve the destination ACL and attributes. Never ignore merge
        // errors or remove the old file before committing the replacement.
        if unsafe {
            ReplaceFileW(
                destination.as_ptr(),
                replacement.as_ptr(),
                std::ptr::null(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        return Ok(());
    }
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

/// Quiet period before a burst of change events for one document is reported.
const DOCUMENT_WATCH_DEBOUNCE: std::time::Duration = std::time::Duration::from_millis(150);

/// Start watching a document for external changes. Watching is an
/// enhancement: a failure (watch limits, unsupported network or removable
/// volumes, a vanished folder) is logged and the document still opens. Saves
/// keep detecting external edits through their revision check regardless.
fn watch_document(app: &AppHandle, state: &State<'_, SharedState>, record: &StoredDocument) {
    let document_id = record.id.clone();
    let workspace_id = record.workspace_id.clone();
    let handle = app.clone();
    // For a bundle, the file that changes is the pack itself.
    let watched = crate::textpack::user_path(&record.path);
    let watcher = build_document_watcher(&watched, move || {
        if let Err(error) = handle.emit("document-changed", document_id.clone()) {
            log::warn!("could not emit document-changed: {error}");
        }
        if let Some(workspace_id) = workspace_id.as_deref()
            && let Some(shared) = handle.try_state::<SharedState>()
        {
            let workspace_is_open = lock_state(shared.inner())
                .workspaces
                .contains_key(workspace_id);
            if workspace_is_open
                && let Err(error) = queue_workspace_index(&handle, shared.inner(), workspace_id)
            {
                log::warn!("workspace re-index after external change was not queued: {error}");
            }
        }
    });
    let mut state = lock_state(state);
    // Replace any previous watcher; if the new one failed the old one (for the
    // same path) would be stale too, so it is dropped either way.
    state.watchers.remove(&record.id);
    match watcher {
        Ok(watcher) => {
            state.watchers.insert(record.id.clone(), watcher);
        }
        Err(error) => log::warn!(
            "external changes to {} will not be watched: {error}",
            record.path.display()
        ),
    }
}

/// Watch the folder that contains `path` and call `on_change` (debounced)
/// when that exact file is created, modified, renamed over, or removed.
fn build_document_watcher(
    path: &Path,
    on_change: impl FnMut() + Send + 'static,
) -> Result<RecommendedWatcher, CommandError> {
    let watched_path = path.to_path_buf();
    let sender = crate::watch::debounce("document-watch", DOCUMENT_WATCH_DEBOUNCE, on_change)
        .map_err(|error| CommandError::Unavailable(error.to_string()))?;
    let mut watcher = RecommendedWatcher::new(
        {
            let watched_path = watched_path.clone();
            move |result: notify::Result<notify::Event>| match result {
                Ok(event)
                    if matches!(
                        event.kind,
                        EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
                    ) && event.paths.iter().any(|changed| changed == &watched_path) =>
                {
                    let _ = sender.try_send(());
                }
                Ok(_) => {}
                Err(error) => log::warn!("document watcher error: {error}"),
            }
        },
        Config::default(),
    )
    .map_err(|error| CommandError::Unavailable(error.to_string()))?;
    watcher
        .watch(
            watched_path.parent().unwrap_or(&watched_path),
            RecursiveMode::NonRecursive,
        )
        .map_err(|error| CommandError::Io(error.to_string()))?;
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn a_textpack_saves_through_the_normal_path_and_detects_outside_changes() {
        crate::textpack::init_for_tests();
        let dir = tempdir().unwrap();
        let folder = dir.path().canonicalize().unwrap();
        let pack = folder.join("Notes.textpack");
        let image = vec![("assets/a.png".to_owned(), b"png".to_vec())];
        let write = |text: &str| {
            fs::write(
                &pack,
                crate::textpack::build("Notes", text.as_bytes(), &image).unwrap(),
            )
            .unwrap();
        };
        write("![a](assets/a.png)\r\n");
        let working = crate::textpack::open(&pack).unwrap();
        let record = build_document_record(&working, None).unwrap();
        let bytes = fs::read(&working).unwrap();
        let meta = document_meta(&working, &bytes, &record, "github").unwrap();
        assert_eq!(meta.file_name, "Notes.textpack");

        let saved = save_record(
            &record,
            &revision_for(&bytes),
            "![a](assets/a.png)\nmore\n",
            |_| (),
        )
        .unwrap();
        // The document's own line endings survive inside the bundle too.
        assert_eq!(
            crate::textpack::read_text(&pack).unwrap(),
            b"![a](assets/a.png)\r\nmore\r\n"
        );

        write("someone else\r\n");
        assert!(matches!(
            save_record(&record, &saved.revision, "mine\n", |_| ()),
            Err(CommandError::Conflict(conflict)) if conflict.disk_source.starts_with("someone else")
        ));
        assert_eq!(
            crate::textpack::read_text(&pack).unwrap(),
            b"someone else\r\n"
        );

        // Saved as plain Markdown, the images it uses land beside the copy.
        let out = folder.join("out");
        fs::create_dir(&out).unwrap();
        let text = "![a](assets/a.png)";
        copy_companion_files(&working, text, &out.join("Notes.md")).unwrap();
        assert_eq!(fs::read(out.join("assets/a.png")).unwrap(), b"png");
        fs::write(out.join("assets/a.png"), b"different").unwrap();
        assert!(copy_companion_files(&working, text, &out.join("Notes.md")).is_err());
        assert_eq!(fs::read(out.join("assets/a.png")).unwrap(), b"different");
    }

    #[test]
    fn recovered_baseline_conflicts_with_a_later_disk_write_and_utf16_saves_stay_encoded() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("recovered.md");
        let original = encode_source("Original 😀", "UTF-16 LE", true, "LF", false, &[]).unwrap();
        fs::write(&path, &original).unwrap();
        let record = StoredDocument {
            id: "test".into(),
            path: path.clone(),
            workspace_id: None,
            encoding: "UTF-16 LE".into(),
            bom: true,
            line_ending: "LF".into(),
            final_newline: false,
            newline_sequences: vec![],
        };
        let base = revision_for(&original);
        let saved = save_record(&record, &base, "Edited é 😀", |_| ()).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(decode_bytes(&bytes, &path).unwrap().0, "Edited é 😀");
        assert_eq!(saved.revision, revision_for(&bytes));
        assert!(matches!(
            save_record(&record, &base, "Recovered edits", |_| ()),
            Err(CommandError::Conflict(_))
        ));
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    #[cfg(windows)]
    #[test]
    fn failed_atomic_replacement_keeps_the_original() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempdir().unwrap();
        let path = dir.path().join("locked.md");
        fs::write(&path, b"original").unwrap();
        let open = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert!(atomic_write(&path, b"replacement").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        drop(open);
    }

    #[test]
    fn a_document_watcher_failure_is_reported_not_fatal_to_the_caller() {
        // The folder does not exist, so the OS watch cannot start. The builder
        // must return an error (which `watch_document` logs) rather than panic.
        let dir = tempdir().unwrap();
        let missing = dir.path().join("gone").join("note.md");
        assert!(build_document_watcher(&missing, || {}).is_err());
    }

    #[test]
    fn a_document_watcher_reports_changes_to_only_its_own_file() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"one").unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&hits);
        let _watcher = build_document_watcher(&path, move || {
            observed.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
        fs::write(dir.path().join("other.md"), b"unrelated").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert_eq!(hits.load(Ordering::SeqCst), 0, "sibling files are ignored");
        atomic_write(&path, b"two").unwrap();
        for _ in 0..40 {
            if hits.load(Ordering::SeqCst) > 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert!(
            hits.load(Ordering::SeqCst) >= 1,
            "an atomic replace is seen"
        );
    }

    #[test]
    fn utf8_bom_round_trip_is_byte_stable() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("fixture.md");
        let bytes = b"\xEF\xBB\xBF# Title\r\n\r\nNo final newline";
        fs::write(&path, bytes).unwrap();
        let (source, encoding, bom, line_ending, final_newline, sequences) =
            decode_bytes(bytes, &path).unwrap();
        assert_eq!(
            encode_source(
                &source,
                &encoding,
                bom,
                &line_ending,
                final_newline,
                &sequences,
            )
            .unwrap(),
            bytes
        );
    }

    #[test]
    fn atomic_write_replaces_without_partial_content() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("atomic.md");
        fs::write(&path, b"old").unwrap();
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert!(!dir.path().join("atomic.md-native-backup").exists());
    }

    #[test]
    fn concurrent_atomic_writers_leave_one_complete_payload() {
        use std::sync::{Arc, Barrier};
        use std::thread;

        let dir = tempdir().unwrap();
        let path = dir.path().join("concurrent.md");
        fs::write(&path, b"old").unwrap();
        let barrier = Arc::new(Barrier::new(2));
        let left_path = path.clone();
        let left_barrier = Arc::clone(&barrier);
        let left = thread::spawn(move || {
            left_barrier.wait();
            atomic_write(&left_path, b"left payload").unwrap();
        });
        let right_path = path.clone();
        let right_barrier = Arc::clone(&barrier);
        let right = thread::spawn(move || {
            right_barrier.wait();
            atomic_write(&right_path, b"right payload").unwrap();
        });

        left.join().unwrap();
        right.join().unwrap();
        let final_bytes = fs::read(&path).unwrap();
        assert!(final_bytes == b"left payload" || final_bytes == b"right payload");
    }

    #[test]
    fn atomic_write_recovers_when_a_stale_backup_exists() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("atomic.md");
        let backup = path.with_extension(format!("md-native-backup-{}", std::process::id()));
        fs::write(&path, b"old").unwrap();
        fs::write(&backup, b"stale").unwrap();

        atomic_write(&path, b"new").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"new");
        // Legacy backups are retained as recoverable evidence, never deleted
        // merely because their process ID happens to match this process.
        assert_eq!(fs::read(backup).unwrap(), b"stale");
    }

    #[test]
    fn editor_lf_source_saves_with_recorded_crlf() {
        let encoded = encode_source("# Title\n\nBody", "UTF-8", false, "CRLF", false, &[]).unwrap();
        assert_eq!(encoded, b"# Title\r\n\r\nBody");
    }

    #[test]
    fn writes_leave_no_lock_files_beside_the_document() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"old").unwrap();
        atomic_write(&path, b"new").unwrap();
        let names = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(names, ["note.md"]);
    }

    #[test]
    fn the_write_lock_is_per_path_and_released_on_drop() {
        let dir = tempdir().unwrap();
        let first = dir.path().join("a.md");
        let second = dir.path().join("b.md");
        let held = acquire_write_lock(&first);
        // A different path is not blocked while the first is held.
        drop(acquire_write_lock(&second));
        let waiter_path = first.clone();
        let acquired = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&acquired);
        let waiter = std::thread::spawn(move || {
            let _lock = acquire_write_lock(&waiter_path);
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!acquired.load(std::sync::atomic::Ordering::SeqCst));
        drop(held);
        waiter.join().unwrap();
        assert!(acquired.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn colon_ids_never_become_file_names_for_locks_or_indexes() {
        let id = stable_id("C:/work/note.md");
        assert!(id.contains(':'), "ids keep their wire format");
        let index = crate::workspace_scan::index_file_name(&id);
        assert!(
            !index.contains(':') && index.ends_with(".sqlite3"),
            "{index}"
        );
        assert!(!recovery_file_name(&id).contains(':'));
    }

    #[test]
    fn legacy_lock_stubs_beside_documents_are_removed_but_real_files_are_kept() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".markdown-desktop-id"), b"").unwrap();
        fs::write(dir.path().join("note.md"), b"keep").unwrap();
        remove_legacy_lock_files(dir.path());
        assert!(!dir.path().join(".markdown-desktop-id").exists());
        assert!(dir.path().join("note.md").exists());
        // A non-empty file with the legacy name is user data: leave it.
        fs::write(dir.path().join(".markdown-desktop-id"), b"data").unwrap();
        remove_legacy_lock_files(dir.path());
        assert!(dir.path().join(".markdown-desktop-id").exists());
    }

    #[test]
    fn save_record_removes_the_legacy_stub_next_to_the_saved_document() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("saved.md");
        let original = encode_source("a", "UTF-8", false, "LF", false, &[]).unwrap();
        fs::write(&path, &original).unwrap();
        fs::write(dir.path().join(".markdown-desktop-id"), b"").unwrap();
        let record = build_document_record(&path, None).unwrap();
        save_record(&record, &revision_for(&original), "b", |_| ()).unwrap();
        assert!(!dir.path().join(".markdown-desktop-id").exists());
        assert_eq!(fs::read(&path).unwrap(), b"b");
    }
}
