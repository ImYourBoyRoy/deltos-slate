//! Earlier versions of saved documents, kept in the app's own data folder.
//!
//! A save keeps the text it is about to replace, unless a copy was kept in the
//! last few minutes. The versions are plain Markdown text: a document's images
//! are not part of them. Losing history must never stop a save, so a failure
//! here is logged and nothing more.
use super::*;
use crate::source_format::decode_bytes;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_log::log;

/// Saves closer together than this share one version.
const SPACING_MS: u64 = 5 * 60 * 1000;
const KEEP_COUNT: usize = 50;
const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_BYTES: usize = 5 * 1024 * 1024;

#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    /// Milliseconds since 1970; also the version's id.
    pub saved_at: u64,
    pub bytes: u64,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}

/// The folder holding the versions of the document the user knows as `path`.
fn versions_dir(app: &AppHandle, path: &Path) -> Result<PathBuf, CommandError> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::Message(error.to_string()))?;
    Ok(versions_in(&root, path))
}

fn versions_in(data: &Path, path: &Path) -> PathBuf {
    data.join("versions").join(folder_name(path))
}

fn folder_name(path: &Path) -> String {
    let shown = crate::textpack::user_path(path);
    let digest = Sha256::digest(shown.to_string_lossy().as_bytes());
    digest[..20]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn version_file(dir: &Path, saved_at: u64) -> PathBuf {
    dir.join(format!("{saved_at}.md"))
}

/// Newest first.
fn list(dir: &Path) -> Vec<VersionInfo> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut versions: Vec<VersionInfo> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()?.to_str()? != "md" {
                return None;
            }
            Some(VersionInfo {
                saved_at: path.file_stem()?.to_str()?.parse().ok()?,
                bytes: entry.metadata().ok()?.len(),
            })
        })
        .collect();
    versions.sort_by_key(|version| std::cmp::Reverse(version.saved_at));
    versions
}

/// Keep `source` as a version made at `now`. Returns whether one was written.
fn keep(dir: &Path, source: &str, now: u64, spacing: u64) -> std::io::Result<bool> {
    if source.trim().is_empty() || source.len() > MAX_BYTES {
        return Ok(false);
    }
    let existing = list(dir);
    if let Some(newest) = existing.first() {
        if now.saturating_sub(newest.saved_at) < spacing {
            return Ok(false);
        }
        let file = version_file(dir, newest.saved_at);
        if fs::read(&file).is_ok_and(|bytes| bytes == source.as_bytes()) {
            return Ok(false);
        }
    }
    fs::create_dir_all(dir)?;
    // Two versions in the same millisecond would share a name.
    let saved_at = existing
        .first()
        .map_or(now, |newest| now.max(newest.saved_at + 1));
    atomic_write(&version_file(dir, saved_at), source.as_bytes()).map_err(std::io::Error::other)?;
    for (index, old) in existing.iter().enumerate() {
        if index + 1 >= KEEP_COUNT || now.saturating_sub(old.saved_at) > KEEP_MS {
            fs::remove_file(version_file(dir, old.saved_at))?;
        }
    }
    Ok(true)
}

/// Called with the bytes a save is about to replace.
pub(crate) fn keep_replaced(app: &AppHandle, path: &Path, bytes: &[u8]) {
    if crate::acceptance::is_enabled() {
        return;
    }
    let kept = versions_dir(app, path)
        .map_err(|error| error.to_string())
        .and_then(|dir| {
            let (source, ..) = decode_bytes(bytes, path).map_err(|error| error.to_string())?;
            keep(&dir, &source, now_ms(), SPACING_MS).map_err(|error| error.to_string())
        });
    if let Err(error) = kept {
        log::warn!("an earlier version was not kept: {error}");
    }
}

/// A newer copy from a place (src/places/) is about to replace `path`. Unlike a
/// save this always keeps the text, however recent the last version is. Returns
/// whether the whole document is safe: a bundle's images are not.
pub(crate) fn keep_before_replacing(data: &Path, path: &Path) -> bool {
    if !crate::security::is_markdown(path) {
        return false;
    }
    let kept = fs::read(path)
        .map_err(|error| error.to_string())
        .and_then(|bytes| {
            let (source, ..) = decode_bytes(&bytes, path).map_err(|error| error.to_string())?;
            keep(&versions_in(data, path), &source, now_ms(), 0)
                .map_err(|error| error.to_string())?;
            Ok(source.len() <= MAX_BYTES)
        });
    kept.unwrap_or_else(|error: String| {
        log::warn!("the text before a synced copy was not kept: {error}");
        false
    })
}

/// The document was renamed or moved inside the app.
pub(crate) fn move_versions(app: &AppHandle, from: &Path, to: &Path) {
    let (Ok(old), Ok(new)) = (versions_dir(app, from), versions_dir(app, to)) else {
        return;
    };
    if old.is_dir()
        && !new.exists()
        && let Err(error) = fs::rename(&old, &new)
    {
        log::warn!("earlier versions did not follow the renamed document: {error}");
    }
}

/// Drop the versions of documents that have not been saved for a month,
/// including those of documents that no longer exist.
fn sweep(root: &Path, now: u64) {
    let Ok(folders) = fs::read_dir(root) else {
        return;
    };
    for folder in folders.flatten().map(|entry| entry.path()) {
        let recent = list(&folder)
            .first()
            .is_some_and(|newest| now.saturating_sub(newest.saved_at) <= KEEP_MS);
        if folder.is_dir() && !recent {
            remove_folder(&folder);
        }
    }
}

fn remove_folder(folder: &Path) {
    if let Err(error) = fs::remove_dir_all(folder) {
        log::warn!("old versions were not removed: {error}");
    }
}

/// Called once at startup, away from the main thread.
pub(crate) fn sweep_versions(app: &AppHandle) {
    if let Ok(root) = app.path().app_data_dir() {
        sweep(&root.join("versions"), now_ms());
    }
}

async fn in_versions<T: Send + 'static>(
    app: AppHandle,
    state: &State<'_, SharedState>,
    document_id: &str,
    work: impl FnOnce(PathBuf) -> std::io::Result<T> + Send + 'static,
) -> Result<T, CommandError> {
    let record = document_record(state, document_id)?;
    run_blocking(move || Ok(work(versions_dir(&app, &record.path)?)?)).await
}

#[tauri::command]
pub async fn list_versions(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
) -> Result<Vec<VersionInfo>, CommandError> {
    in_versions(app, &state, &document_id, |dir| Ok(list(&dir))).await
}

#[tauri::command]
pub async fn read_version(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    saved_at: u64,
) -> Result<String, CommandError> {
    in_versions(app, &state, &document_id, move |dir| {
        fs::read_to_string(version_file(&dir, saved_at))
    })
    .await
}

/// Keep the current text now, before an earlier version replaces it.
#[tauri::command]
pub async fn keep_version(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    source: String,
) -> Result<(), CommandError> {
    in_versions(app, &state, &document_id, move |dir| {
        keep(&dir, &source, now_ms(), 0).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn delete_versions(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
) -> Result<(), CommandError> {
    in_versions(app, &state, &document_id, |dir| {
        if dir.is_dir() {
            fs::remove_dir_all(&dir)?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: u64 = 1_800_000_000_000;

    #[test]
    fn saves_close_together_share_one_version() {
        let dir = tempfile::tempdir().unwrap();
        let at = |minutes: u64| START + minutes * 60_000;
        assert!(keep(dir.path(), "one", at(0), SPACING_MS).unwrap());
        assert!(!keep(dir.path(), "two", at(4), SPACING_MS).unwrap());
        assert!(keep(dir.path(), "three", at(6), SPACING_MS).unwrap());
        assert!(
            !keep(dir.path(), "three", at(20), SPACING_MS).unwrap(),
            "the same text is not kept twice"
        );
        let versions = list(dir.path());
        assert_eq!(
            versions
                .iter()
                .map(|item| item.saved_at)
                .collect::<Vec<_>>(),
            [at(6), at(0)]
        );
        assert_eq!(
            fs::read_to_string(version_file(dir.path(), at(0))).unwrap(),
            "one"
        );
    }

    #[test]
    fn a_version_kept_on_purpose_ignores_the_spacing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(keep(dir.path(), "one", START, 0).unwrap());
        assert!(keep(dir.path(), "two", START, 0).unwrap());
        assert_eq!(list(dir.path()).len(), 2);
    }

    #[test]
    fn old_and_surplus_versions_are_removed_and_empty_text_is_not_kept() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!keep(dir.path(), " \n", START, 0).unwrap());
        assert!(keep(dir.path(), "ancient", START - KEEP_MS - 1, 0).unwrap());
        for index in 0..60 {
            keep(dir.path(), &format!("v{index}"), START + index, 0).unwrap();
        }
        let versions = list(dir.path());
        assert_eq!(versions.len(), KEEP_COUNT);
        assert_eq!(versions[0].saved_at, START + 59);
    }

    #[test]
    fn the_sweep_removes_only_documents_untouched_for_a_month() {
        let root = tempfile::tempdir().unwrap();
        keep(&root.path().join("old"), "a", START - KEEP_MS - 1, 0).unwrap();
        keep(&root.path().join("new"), "b", START - 1000, 0).unwrap();
        sweep(root.path(), START);
        assert!(!root.path().join("old").exists() && root.path().join("new").exists());
    }

    #[test]
    fn unrelated_files_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("notes.md"), "x").unwrap();
        fs::write(dir.path().join("1.txt"), "x").unwrap();
        assert!(list(dir.path()).is_empty());
        assert!(list(&dir.path().join("missing")).is_empty());
    }

    #[test]
    fn folder_names_are_plain_and_differ_per_document() {
        let one = folder_name(Path::new("C:/notes/a.md"));
        assert_ne!(one, folder_name(Path::new("C:/notes/b.md")));
        assert!(one.len() == 40 && one.chars().all(|c| c.is_ascii_alphanumeric()));
    }
}
