//! ./src-tauri/src/mobile_library.rs
//! The phone's own documents, plus sharing and printing.
//!
//! A phone has no folder to open, so the app keeps one: "My documents" in its
//! private storage (on iOS the Documents folder, which the Files app shows). It
//! is an ordinary workspace: the tree, search, create, rename, move and image
//! folders are the desktop code paths. There is no system trash for it, so
//! deleting moves an entry to a visible "Recently deleted" folder, and deleting
//! it there is final.
//!
//! Sharing writes the file to the cache and hands the system share sheet a
//! read-only reference to it. Nothing else in private storage is reachable.
#![cfg_attr(desktop, allow(dead_code))]

use crate::model::WorkspaceInfo;
use crate::store::{self, CommandError, PathGrant, PathGrantKind, SharedState};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

pub(crate) const FOLDER: &str = "My documents";
pub(crate) const DELETED: &str = "Recently deleted";
/// Inside the computer's Documents folder.
const DESKTOP_FOLDER: &str = "Deltos Slate";
const SHARED_DIR: &str = "shared";
/// Deep enough for any folder a person makes on a phone.
const LIBRARY_DEPTH: u32 = 12;

pub(crate) fn library_root(app: &AppHandle) -> Result<PathBuf, CommandError> {
    let path = app.path();
    let root = if cfg!(desktop) {
        // An ordinary folder people can find, back up and open with anything else.
        path.document_dir()
            .or_else(|_| path.home_dir())
            .map(|dir| dir.join(DESKTOP_FOLDER))
    } else if cfg!(target_os = "ios") {
        path.document_dir()
    } else {
        path.app_local_data_dir().map(|dir| dir.join(FOLDER))
    }
    .map_err(|error| CommandError::Unavailable(error.to_string()))?;
    fs::create_dir_all(&root)?;
    Ok(root)
}

/// Open the app's own documents: private storage on a phone, `Documents/Deltos
/// Slate` on a computer, where it is only made when someone asks for it.
#[tauri::command]
pub async fn open_library(
    app: AppHandle,
    state: State<'_, SharedState>,
    asked: bool,
) -> Result<Option<WorkspaceInfo>, CommandError> {
    if cfg!(desktop) && !asked {
        return Ok(None);
    }
    let root = {
        let app = app.clone();
        store::run_blocking(move || library_root(&app)).await?
    };
    let root = root.to_string_lossy().into_owned();
    store::open_workspace(app, state, root, Some(LIBRARY_DEPTH))
        .await
        .map(Some)
}

/// `name` in `folder`, numbered when taken.
pub(crate) fn free_path(
    folder: &Path,
    stem: &str,
    extension: &str,
) -> Result<PathBuf, CommandError> {
    (1..10_000)
        .map(|index| {
            let suffix = if index == 1 {
                String::new()
            } else {
                format!(" {index}")
            };
            folder.join(format!("{stem}{suffix}{extension}"))
        })
        .find(|candidate| fs::symlink_metadata(candidate).is_err())
        .ok_or_else(|| CommandError::Io("There are too many files with this name.".into()))
}

/// Reserve a new file in "My documents" for a copy of the open document, which
/// the export command then writes. Never an existing file.
#[tauri::command]
pub async fn library_target(
    app: AppHandle,
    state: State<'_, SharedState>,
    file_name: String,
) -> Result<LibraryTarget, CommandError> {
    let target = store::run_blocking(move || {
        let root = library_root(&app)?.canonicalize()?;
        let name = crate::mobile_files::sanitize_file_name(&file_name);
        let (stem, extension) = name.rsplit_once('.').unwrap_or((&name, "slate"));
        let stem = if stem.is_empty() { "Document" } else { stem };
        free_path(&root, stem, &format!(".{extension}"))
    })
    .await?;
    let relative_path = target
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let grant = store::issue_path_grant(state.inner(), target, PathGrantKind::Export)?;
    Ok(LibraryTarget {
        token: grant.token,
        relative_path,
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTarget {
    pub token: String,
    pub relative_path: String,
}

/// Delete `path` inside the library at `root`: to "Recently deleted" first,
/// for good from there.
pub(crate) fn delete(root: &Path, path: &Path) -> Result<(), CommandError> {
    let bin = root.join(DELETED);
    if path == bin || path.starts_with(&bin) {
        return if path.is_dir() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
        .map_err(CommandError::from);
    }
    fs::create_dir_all(&bin)?;
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let extension = path
        .extension()
        .filter(|_| !path.is_dir())
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    let stem = if path.is_dir() {
        path.file_name().unwrap_or_default().to_string_lossy()
    } else {
        stem
    };
    fs::rename(path, free_path(&bin, &stem, &extension)?).map_err(CommandError::from)
}

fn shared_root(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(SHARED_DIR))
        .map_err(|error| CommandError::Unavailable(error.to_string()))
}

/// Reserve a cache file to share. The export commands write to it through the
/// returned grant; [`share_exported`] then offers it to other apps.
#[tauri::command]
pub async fn begin_share(
    app: AppHandle,
    state: State<'_, SharedState>,
    file_name: String,
) -> Result<PathGrant, CommandError> {
    let target = store::run_blocking(move || {
        let root = shared_root(&app)?;
        // One share at a time; the previous file has been read by now.
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root)?;
        let name = crate::mobile_files::sanitize_file_name(&file_name);
        Ok(root.canonicalize()?.join(if name.is_empty() {
            "Document.md".into()
        } else {
            name
        }))
    })
    .await?;
    store::issue_path_grant(state.inner(), target, PathGrantKind::Export)
}

fn mime_of(path: &Path) -> &'static str {
    match path.extension().and_then(|value| value.to_str()) {
        Some("slate") => "application/vnd.deltos.slate+zip",
        Some("textpack") => "application/zip",
        Some("html") => "text/html",
        // Mail and chat apps attach text/plain far more reliably than text/markdown.
        _ => "text/plain",
    }
}

/// Offer the file written after [`begin_share`] to the system share sheet.
#[tauri::command]
pub async fn share_exported(app: AppHandle) -> Result<(), CommandError> {
    store::run_blocking(move || {
        let path = fs::read_dir(shared_root(&app)?)?
            .flatten()
            .map(|entry| entry.path())
            .find(|path| path.is_file())
            .ok_or_else(|| CommandError::Invalid("There is nothing to share.".into()))?;
        platform::share(&app, &path, mime_of(&path))
    })
    .await
}

/// Print the page, or save it as a PDF, with the system's print dialog. The
/// webviews of phones have no `window.print`.
#[tauri::command]
pub async fn print_page(app: AppHandle, title: String) -> Result<(), CommandError> {
    store::run_blocking(move || platform::print(&app, title)).await
}

#[cfg(target_os = "android")]
mod platform {
    use super::{CommandError, Path};
    use tauri::AppHandle;

    pub(super) fn share(app: &AppHandle, path: &Path, mime: &str) -> Result<(), CommandError> {
        crate::mobile_intents::run(
            app,
            "shareFile",
            serde_json::json!({ "path": path, "mime": mime }),
        )
    }

    pub(super) fn print(app: &AppHandle, title: String) -> Result<(), CommandError> {
        crate::mobile_intents::run(app, "printPage", serde_json::json!({ "title": title }))
    }
}

#[cfg(not(target_os = "android"))]
mod platform {
    use super::{CommandError, Path};
    use tauri::AppHandle;

    pub(super) fn share(_: &AppHandle, _: &Path, _: &str) -> Result<(), CommandError> {
        Err(CommandError::Unavailable(
            "Sharing is not available on this device yet.".into(),
        ))
    }

    pub(super) fn print(_: &AppHandle, _: String) -> Result<(), CommandError> {
        Err(CommandError::Unavailable(
            "Printing is not available on this device yet.".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleting_keeps_a_copy_until_it_is_deleted_again() {
        let root = tempfile::tempdir().unwrap();
        let note = root.path().join("Note.slate");
        for text in ["one", "two"] {
            fs::write(&note, text).unwrap();
            delete(root.path(), &note).unwrap();
            assert!(!note.exists());
        }
        let bin = root.path().join(DELETED);
        assert_eq!(fs::read_to_string(bin.join("Note.slate")).unwrap(), "one");
        assert_eq!(fs::read_to_string(bin.join("Note 2.slate")).unwrap(), "two");

        let folder = root.path().join("v1.2");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("a.md"), "a").unwrap();
        delete(root.path(), &folder).unwrap();
        assert!(bin.join("v1.2/a.md").is_file());

        delete(root.path(), &bin.join("Note.slate")).unwrap();
        assert!(!bin.join("Note.slate").exists());
        delete(root.path(), &bin).unwrap();
        assert!(!bin.exists());
    }
}
