use super::*;
use crate::model::{RecoveryInfo, RecoverySnapshot};
use crate::source_format::encode_source;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_log::log;

#[tauri::command]
pub async fn save_recovery(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    source: String,
    base_revision: String,
) -> Result<(), CommandError> {
    let record = document_record(&state, &document_id)?;
    // An acceptance run edits a throwaway file: leave nothing in the user's own recovery folder.
    if crate::acceptance::is_enabled() {
        return Ok(());
    }
    if source.len() > 50 * 1024 * 1024 {
        return Err(CommandError::Message(
            "recovery snapshot exceeds the 50 MB safety limit".into(),
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        save_recovery_snapshot(&app, record, document_id, source, base_revision)
    })
    .await
    .map_err(|error| CommandError::Message(format!("recovery worker failed: {error}")))?
}

fn save_recovery_snapshot(
    app: &AppHandle,
    record: StoredDocument,
    document_id: String,
    source: String,
    base_revision: String,
) -> Result<(), CommandError> {
    let recovery_folder = recovery_dir(app)?;
    fs::create_dir_all(&recovery_folder).map_err(|e| CommandError::Message(e.to_string()))?;
    let payload = RecoverySnapshot {
        document_id: document_id.clone(),
        original_path: record.path.to_string_lossy().into_owned(),
        saved_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        source,
        base_revision,
        encoding: Some(record.encoding),
        bom: Some(record.bom),
        line_ending: Some(record.line_ending),
        final_newline: Some(record.final_newline),
        newline_sequences: Some(record.newline_sequences),
    };
    write_snapshot_files(&recovery_folder, &payload)
}

/// Write the snapshot and its preview sidecar into `recovery_folder`.
fn write_snapshot_files(
    recovery_folder: &Path,
    payload: &RecoverySnapshot,
) -> Result<(), CommandError> {
    let preview = RecoveryMeta::from_snapshot(payload);
    let bytes =
        serde_json::to_vec_pretty(payload).map_err(|e| CommandError::Message(e.to_string()))?;
    let snapshot_path = recovery_folder.join(recovery_file_name(&payload.document_id));
    atomic_write(&snapshot_path, &bytes).map_err(CommandError::from)?;
    // The sidecar lets `list_recovery` show previews without reading every
    // (possibly large) snapshot. It is advisory: a missing or stale sidecar
    // only makes the listing fall back to reading the snapshot itself.
    let meta_path = meta_path_for(&snapshot_path);
    match serde_json::to_vec(&preview) {
        Ok(meta_bytes) => {
            if let Err(error) = atomic_write(&meta_path, &meta_bytes) {
                log::warn!("recovery preview sidecar was not written: {error}");
                remove_file_logged(&meta_path);
            }
        }
        Err(error) => log::warn!("recovery preview sidecar was not serialised: {error}"),
    }
    Ok(())
}

/// Small summary of a recovery snapshot stored next to it as `<id>.meta`.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryMeta {
    document_id: String,
    original_path: String,
    saved_at: u64,
    preview: String,
    source_chars: usize,
}

impl RecoveryMeta {
    fn from_snapshot(snapshot: &RecoverySnapshot) -> Self {
        Self {
            document_id: snapshot.document_id.clone(),
            original_path: snapshot.original_path.clone(),
            saved_at: snapshot.saved_at,
            preview: snapshot.source.chars().take(180).collect(),
            source_chars: snapshot.source.chars().count(),
        }
    }

    fn into_info(self) -> RecoveryInfo {
        RecoveryInfo {
            document_id: self.document_id,
            // Shown to the user: name the Slate file, not its unpacked Markdown.
            original_path: crate::textpack::user_path(Path::new(&self.original_path))
                .to_string_lossy()
                .into_owned(),
            saved_at: self.saved_at,
            preview: self.preview,
            source_chars: self.source_chars,
        }
    }
}

fn meta_path_for(snapshot_path: &Path) -> PathBuf {
    snapshot_path.with_extension("meta")
}

#[tauri::command]
pub async fn clear_recovery(app: AppHandle, document_id: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || clear_recovery_file(&app, &document_id))
        .await
        .map_err(|error| CommandError::Message(format!("recovery worker failed: {error}")))?
}

fn clear_recovery_file(app: &AppHandle, document_id: &str) -> Result<(), CommandError> {
    let dir = recovery_dir(app)?;
    let path = recovery_path(&dir, document_id)?;
    remove_file_logged(meta_path_for(&path));
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

#[tauri::command]
pub async fn list_recovery(app: AppHandle) -> Result<Vec<RecoveryInfo>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || list_recovery_files(&app))
        .await
        .map_err(|error| CommandError::Message(format!("recovery worker failed: {error}")))?
}

fn list_recovery_files(app: &AppHandle) -> Result<Vec<RecoveryInfo>, CommandError> {
    list_recovery_in_dir(&recovery_dir(app)?)
}

/// Whether unsaved text of `path` is waiting to be recovered. Unknown counts as
/// yes: then the file is left alone.
pub(crate) fn has_recovery_of(data: &Path, path: &Path) -> bool {
    list_recovery_in_dir(&data.join("recovery")).map_or(true, |waiting| {
        waiting
            .iter()
            .any(|info| Path::new(&info.original_path) == path)
    })
}

fn list_recovery_in_dir(dir: &Path) -> Result<Vec<RecoveryInfo>, CommandError> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut records = Vec::new();
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else {
            continue;
        };
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        if let Some(meta) = fs::read(meta_path_for(&entry.path()))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<RecoveryMeta>(&bytes).ok())
        {
            records.push(meta.into_info());
            continue;
        }
        // No usable sidecar (snapshot written by an older version): read the
        // snapshot once and cache its summary for the next listing.
        let Ok(bytes) = read_snapshot_bytes(&entry.path()) else {
            continue;
        };
        let Ok(snapshot) = serde_json::from_slice::<RecoverySnapshot>(&bytes) else {
            continue;
        };
        let meta = RecoveryMeta::from_snapshot(&snapshot);
        if let Ok(meta_bytes) = serde_json::to_vec(&meta)
            && let Err(error) = fs::write(meta_path_for(&entry.path()), meta_bytes)
        {
            log::debug!("recovery preview sidecar was not cached: {error}");
        }
        records.push(meta.into_info());
    }
    records.sort_by_key(|record| std::cmp::Reverse(record.saved_at));
    Ok(records)
}

#[tauri::command]
pub async fn read_recovery(
    app: AppHandle,
    document_id: String,
) -> Result<RecoverySnapshot, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        load_recovery_snapshot(&recovery_dir(&app)?, &document_id)
    })
    .await
    .map_err(|error| CommandError::Message(format!("recovery worker failed: {error}")))?
}

#[tauri::command]
pub async fn discard_recovery(app: AppHandle, document_id: String) -> Result<(), CommandError> {
    clear_recovery(app, document_id).await
}

#[tauri::command]
pub async fn restore_recovery(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let snapshot = read_recovery(app.clone(), document_id).await?;
    let profile = profile.unwrap_or_else(|| "github".into());
    let compatibility_target =
        markdown::normalize_compatibility_target(compatibility_target.as_deref());
    let original = PathBuf::from(&snapshot.original_path);
    if original.exists() {
        // Open the file once: its record, watcher, and metadata come from
        // disk, while the snapshot text is what gets rendered. Saving the
        // recovered edits must compare against the disk revision they were
        // based on, not the revision observed at restoration.
        let opened = open_path_with_source(
            app,
            state,
            original,
            Some(profile),
            Some(compatibility_target.to_owned()),
            Some(RecoveredSource {
                source: snapshot.source,
                base_revision: snapshot.base_revision,
            }),
        )
        .await?;
        return crate::render_frame::response_for_opened(&opened);
    }

    // The original path can disappear between the recovery snapshot and the
    // next launch. Keep the recovered source editable in memory so the user
    // can use Save As; do not manufacture a file or silently overwrite a
    // different path.
    let record = recovery_record(&snapshot);
    let bytes = encode_source(
        &snapshot.source,
        &record.encoding,
        record.bom,
        &record.line_ending,
        record.final_newline,
        &record.newline_sequences,
    )?;
    let opened = load_opened_document_from_source(
        &record,
        &snapshot.source,
        &profile,
        Some(compatibility_target),
        None,
        &bytes,
        snapshot.base_revision.clone(),
    )?;
    lock_state(&state)
        .documents
        .insert(record.id.clone(), record);
    crate::render_frame::response_for_opened(&opened)
}

/// Original document paths named by the recovery snapshots on disk. The
/// stale-copy cleanups (mobile imports, TextPack working folders) use it so a
/// private copy that an unrestored snapshot still points at is not pruned.
/// Empty when nothing can be listed.
pub(crate) fn recovery_original_paths(app: &AppHandle) -> Vec<PathBuf> {
    list_recovery_files(app)
        .map(|records| {
            records
                .into_iter()
                .map(|record| PathBuf::from(record.original_path))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn recovery_dir(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("recovery"))
        .map_err(|e| CommandError::Message(e.to_string()))
}

pub(crate) fn recovery_file_name(document_id: &str) -> String {
    format!("{}.json", document_id.replace([':', '/', '\\'], "_"))
}

pub(crate) fn recovery_path(dir: &Path, document_id: &str) -> Result<PathBuf, CommandError> {
    if document_id.is_empty() || document_id.contains("..") || document_id.contains(['/', '\\']) {
        return Err(CommandError::Message("invalid recovery document id".into()));
    }
    let path = dir.join(recovery_file_name(document_id));
    if path.parent() != Some(dir) {
        return Err(CommandError::Message("invalid recovery path".into()));
    }
    Ok(path)
}

pub(crate) fn load_recovery_snapshot(
    dir: &Path,
    document_id: &str,
) -> Result<RecoverySnapshot, CommandError> {
    let path = recovery_path(dir, document_id)?;
    let bytes = read_snapshot_bytes(&path)?;
    serde_json::from_slice(&bytes).map_err(|e| CommandError::Message(e.to_string()))
}

fn read_snapshot_bytes(path: &Path) -> Result<Vec<u8>, CommandError> {
    use std::io::Read;
    const LIMIT: u64 = 301 * 1024 * 1024;
    let file = fs::File::open(path).map_err(|error| CommandError::Message(error.to_string()))?;
    if file
        .metadata()
        .map_err(|error| CommandError::Message(error.to_string()))?
        .len()
        > LIMIT
    {
        return Err(CommandError::Message(
            "recovery snapshot exceeds the safety limit".into(),
        ));
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| CommandError::Message(error.to_string()))?;
    if bytes.len() as u64 > LIMIT {
        return Err(CommandError::Message(
            "recovery snapshot exceeds the safety limit".into(),
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn recovery_snapshot_round_trips_from_directory() {
        let dir = tempdir().unwrap();
        let snapshot = RecoverySnapshot {
            document_id: "id:abc".into(),
            original_path: "C:/notes/a.md".into(),
            saved_at: 1,
            source: "# recovered".into(),
            base_revision: "sha256:x".into(),
            ..RecoverySnapshot::default()
        };
        fs::write(
            dir.path().join(recovery_file_name(&snapshot.document_id)),
            serde_json::to_vec(&snapshot).unwrap(),
        )
        .unwrap();
        let loaded = load_recovery_snapshot(dir.path(), "id:abc").unwrap();
        assert_eq!(loaded.source, "# recovered");
        assert_eq!(recovery_file_name("id:abc"), "id_abc.json");
    }

    #[test]
    fn recovery_record_preserves_format_and_infers_legacy_metadata() {
        let snapshot = RecoverySnapshot {
            document_id: "id:format".into(),
            original_path: "C:/notes/a.md".into(),
            saved_at: 1,
            source: "one\r\ntwo\rthree\n".into(),
            base_revision: "sha256:x".into(),
            encoding: Some("UTF-16 LE".into()),
            bom: Some(true),
            line_ending: Some("CRLF".into()),
            final_newline: Some(true),
            newline_sequences: Some(vec!["CRLF".into(), "CR".into(), "LF".into()]),
        };
        let record = recovery_record(&snapshot);
        assert_eq!(record.encoding, "UTF-16 LE");
        assert!(record.bom);
        assert_eq!(record.line_ending, "CRLF");
        assert!(record.final_newline);
        assert_eq!(record.newline_sequences, ["CRLF", "CR", "LF"]);

        let legacy = RecoverySnapshot {
            document_id: "id:legacy".into(),
            original_path: "C:/notes/legacy.md".into(),
            saved_at: 1,
            source: "one\r\ntwo\rthree\n".into(),
            base_revision: "sha256:y".into(),
            ..RecoverySnapshot::default()
        };
        let legacy_record = recovery_record(&legacy);
        assert_eq!(legacy_record.encoding, "UTF-8");
        assert!(!legacy_record.bom);
        assert_eq!(legacy_record.line_ending, "CRLF");
        assert!(legacy_record.final_newline);
        assert_eq!(legacy_record.newline_sequences, ["CRLF", "CR", "LF"]);
    }

    #[test]
    fn recovery_path_rejects_traversal_ids() {
        let dir = tempdir().unwrap();
        assert!(recovery_path(dir.path(), "..\\outside").is_err());
        assert!(recovery_path(dir.path(), "../outside").is_err());
    }

    fn snapshot(id: &str, source: &str, saved_at: u64) -> RecoverySnapshot {
        RecoverySnapshot {
            document_id: id.into(),
            original_path: "C:/docs/a.md".into(),
            saved_at,
            source: source.into(),
            base_revision: "sha256:x".into(),
            encoding: None,
            bom: None,
            line_ending: None,
            final_newline: None,
            newline_sequences: None,
        }
    }

    #[test]
    fn listing_uses_the_sidecar_without_reading_the_snapshot() {
        let dir = tempdir().unwrap();
        let long = "é".repeat(500);
        write_snapshot_files(dir.path(), &snapshot("id:one", &long, 10)).unwrap();
        // Corrupt the big snapshot: a listing that still works proves the
        // preview came from the small sidecar, not from a full read.
        fs::write(dir.path().join(recovery_file_name("id:one")), b"not json").unwrap();
        let listed = list_recovery_in_dir(dir.path()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].document_id, "id:one");
        assert_eq!(listed[0].preview.chars().count(), 180);
        assert_eq!(listed[0].source_chars, 500);
    }

    #[test]
    fn legacy_snapshots_without_a_sidecar_are_listed_and_get_one() {
        let dir = tempdir().unwrap();
        let payload = snapshot("id:legacy", "# Hello", 5);
        fs::write(
            dir.path().join(recovery_file_name("id:legacy")),
            serde_json::to_vec(&payload).unwrap(),
        )
        .unwrap();
        let listed = list_recovery_in_dir(dir.path()).unwrap();
        assert_eq!(listed[0].preview, "# Hello");
        assert!(dir.path().join("id_legacy.meta").exists());
        // The sidecar is never mistaken for a snapshot.
        assert_eq!(list_recovery_in_dir(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn listing_is_newest_first_and_clearing_removes_the_sidecar() {
        let dir = tempdir().unwrap();
        write_snapshot_files(dir.path(), &snapshot("id:old", "old", 1)).unwrap();
        write_snapshot_files(dir.path(), &snapshot("id:new", "new", 2)).unwrap();
        let listed = list_recovery_in_dir(dir.path()).unwrap();
        assert_eq!(
            listed
                .iter()
                .map(|info| info.document_id.as_str())
                .collect::<Vec<_>>(),
            ["id:new", "id:old"]
        );
        let path = recovery_path(dir.path(), "id:old").unwrap();
        remove_file_logged(meta_path_for(&path));
        remove_file_logged(&path);
        assert_eq!(list_recovery_in_dir(dir.path()).unwrap().len(), 1);
    }
}
