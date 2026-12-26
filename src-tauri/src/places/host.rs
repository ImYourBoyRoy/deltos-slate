//! ./src-tauri/src/places/host.rs
//! What the engine needs from the rest of the app before it touches a local
//! document: is it being edited, keep the old text, move it to the trash.

use super::path::DELETED;
use super::{PlaceError, Result};
use crate::store::{self, SharedState, WriteLock};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub(crate) trait Host: Send + Sync {
    /// Whether the file is open with text that is not saved yet.
    fn is_being_edited(&self, path: &Path) -> bool;
    /// Hold these while checking and replacing a file, so that a save cannot
    /// come in between.
    fn lock(&self, path: &Path) -> Vec<WriteLock>;
    /// Keep the current text in "Earlier versions". False when that does not
    /// hold everything the file has.
    fn keep_version(&self, path: &Path) -> bool;
    /// Never a permanent deletion.
    fn move_to_trash(&self, root: &Path, path: &Path) -> Result<()>;
}

pub(crate) struct AppHost(pub(crate) AppHandle);

impl AppHost {
    /// Id and working file of the open documents behind `path`. A bundle is
    /// edited as an unpacked copy elsewhere.
    fn open_documents(&self, path: &Path) -> Vec<(String, PathBuf)> {
        let state = self.0.state::<SharedState>();
        let open: Vec<_> = store::lock_state(state.inner())
            .documents
            .values()
            .map(|record| (record.id.clone(), record.path.clone()))
            .collect();
        open.into_iter()
            .filter(|(_, working)| same_file(&crate::textpack::user_path(working), path))
            .collect()
    }
}

fn same_file(left: &Path, right: &Path) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    } else {
        left == right
    }
}

impl Host for AppHost {
    fn is_being_edited(&self, path: &Path) -> bool {
        // The recovery copy exists from the first unsaved change until it is
        // saved. A change younger than that is caught by the revision check of
        // the save itself, which then shows both versions.
        let Ok(folder) = store::recovery_dir(&self.0) else {
            return true;
        };
        // An open bundle is edited as an unpacked copy, which would not notice.
        let bundle = crate::textpack::is_pack(path);
        self.open_documents(path).iter().any(|(id, _)| {
            bundle || store::recovery_path(&folder, id).map_or(true, |snapshot| snapshot.exists())
        })
    }

    fn lock(&self, path: &Path) -> Vec<WriteLock> {
        let mut paths: Vec<PathBuf> = self
            .open_documents(path)
            .into_iter()
            .map(|(_, working)| working)
            .filter(|working| !same_file(working, path))
            .collect();
        paths.sort();
        paths.dedup();
        paths.push(path.to_path_buf());
        paths
            .iter()
            .map(|path| store::acquire_write_lock(path))
            .collect()
    }

    fn keep_version(&self, path: &Path) -> bool {
        self.0
            .path()
            .app_data_dir()
            .is_ok_and(|data| store::keep_before_replacing(&data, path))
    }

    fn move_to_trash(&self, root: &Path, path: &Path) -> Result<()> {
        #[cfg(desktop)]
        if trash_keeps(path) {
            return trash::delete(crate::display_path::reveal_path(path)).map_err(|_| {
                PlaceError::Local(
                    "It could not be moved to the trash, so it was not deleted.".into(),
                )
            });
        }
        move_to_deleted_folder(root, path)
    }
}

/// A run without the app's window (src/places/background.rs). Should the app
/// be opened meanwhile, it is asked from then on.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
pub(crate) struct BackgroundHost {
    pub(crate) data: PathBuf,
    pub(crate) app: fn() -> Option<AppHandle>,
}

impl Host for BackgroundHost {
    fn is_being_edited(&self, path: &Path) -> bool {
        // Text that was not saved when the app was closed is still waiting.
        (self.app)().is_some_and(|app| AppHost(app).is_being_edited(path))
            || store::has_recovery_of(&self.data, path)
    }

    fn lock(&self, path: &Path) -> Vec<WriteLock> {
        match (self.app)() {
            Some(app) => AppHost(app).lock(path),
            None => vec![store::acquire_write_lock(path)],
        }
    }

    fn keep_version(&self, path: &Path) -> bool {
        store::keep_before_replacing(&self.data, path)
    }

    fn move_to_trash(&self, root: &Path, path: &Path) -> Result<()> {
        move_to_deleted_folder(root, path)
    }
}

/// Windows deletes for good, without asking, on network and removable drives.
#[cfg(desktop)]
fn trash_keeps(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        const DRIVE_FIXED: u32 = 3;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
            return false;
        };
        let root: Vec<u16> = format!("{}:\\", char::from(letter))
            .encode_utf16()
            .chain(Some(0))
            .collect();
        // SAFETY: the buffer is NUL-terminated and only read.
        unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        true
    }
}

/// "Recently deleted" at the top of the documents folder.
pub(crate) fn move_to_deleted_folder(root: &Path, path: &Path) -> Result<()> {
    if path.starts_with(root.join(DELETED)) {
        return Err(PlaceError::Local("It is deleted already.".into()));
    }
    crate::mobile_library::delete(root, path).map_err(|_| {
        PlaceError::Local(
            "It could not be moved to “Recently deleted”, so it was not deleted.".into(),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deletion_keeps_the_file() {
        let root = tempfile::tempdir().unwrap();
        let note = root.path().join("a.md");
        std::fs::write(&note, "text").unwrap();
        move_to_deleted_folder(root.path(), &note).unwrap();
        let kept = root.path().join(DELETED).join("a.md");
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "text");
        assert!(move_to_deleted_folder(root.path(), &kept).is_err());
        assert!(kept.exists());
    }

    #[cfg(windows)]
    #[test]
    fn the_windows_trash_is_not_trusted_on_network_drives() {
        assert!(!trash_keeps(Path::new(r"\\nas\share\a.md")));
        assert!(!trash_keeps(Path::new(r"\\?\UNC\nas\share\a.md")));
    }
}
