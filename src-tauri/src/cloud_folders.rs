//! Folders that a cloud storage app keeps in sync on this computer.
//!
//! Google Drive, iCloud Drive, OneDrive, Dropbox and others expose the user's
//! files as an ordinary folder. Opening and saving there needs no account
//! access from this app: the vendor's own client signs in, syncs and keeps
//! offline copies. This module finds those folders so a dialog can start in
//! one, and recognises files whose contents are still only online, so that
//! indexing a folder never downloads it.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageLocation {
    /// Opaque handle for the pickers; the path itself stays native.
    pub id: String,
    pub label: String,
}

struct Found {
    label: String,
    path: PathBuf,
}

fn id_of(path: &Path) -> String {
    crate::workspace_scan::stable_id(&path.to_string_lossy())
}

fn push(found: &mut Vec<Found>, label: impl Into<String>, path: PathBuf) {
    if path.is_dir() && !found.iter().any(|known| known.path == path) {
        found.push(Found {
            label: label.into(),
            path,
        });
    }
}

/// Folders with the same name on every system.
fn common(home: &Path, found: &mut Vec<Found>) {
    for (label, folder) in [
        ("Dropbox", "Dropbox"),
        ("Box", "Box"),
        ("Nextcloud", "Nextcloud"),
        ("Proton Drive", "Proton Drive"),
        ("Google Drive", "Google Drive"),
        ("Google Drive", "My Drive"),
        ("OneDrive", "OneDrive"),
        ("iCloud Drive", "iCloudDrive"),
    ] {
        push(found, label, home.join(folder));
    }
}

/// macOS keeps every File Provider client under one folder, named
/// `<Provider>-<account>`. The account is left out of the label.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn cloud_storage(library: &Path, found: &mut Vec<Found>) {
    push(
        found,
        "iCloud Drive",
        library.join("Mobile Documents/com~apple~CloudDocs"),
    );
    let Ok(entries) = fs::read_dir(library.join("CloudStorage")) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
    paths.sort();
    for path in paths {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let provider = name.split('-').next().unwrap_or(&name);
        let label = match provider {
            "GoogleDrive" => "Google Drive",
            "ProtonDrive" => "Proton Drive",
            other => other,
        };
        let my_drive = path.join("My Drive");
        let target = if my_drive.is_dir() { my_drive } else { path };
        push(found, label, target);
    }
}

/// Dropbox records its folder when the user moved it.
#[cfg_attr(not(windows), allow(dead_code))]
fn dropbox_from_info(info: &Path) -> Option<PathBuf> {
    let value: serde_json::Value = serde_json::from_slice(&fs::read(info).ok()?).ok()?;
    ["personal", "business"]
        .iter()
        .find_map(|kind| value.get(kind)?.get("path")?.as_str().map(PathBuf::from))
}

#[cfg(windows)]
fn platform(home: &Path, found: &mut Vec<Found>) {
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    const DRIVE_FIXED: u32 = 3;
    for (variable, label) in [
        ("OneDriveConsumer", "OneDrive"),
        ("OneDriveCommercial", "OneDrive for work"),
        ("OneDrive", "OneDrive"),
    ] {
        if let Some(path) = std::env::var_os(variable) {
            push(found, label, path.into());
        }
    }
    for variable in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(path) = std::env::var_os(variable)
            .and_then(|base| dropbox_from_info(&PathBuf::from(base).join("Dropbox/info.json")))
        {
            push(found, "Dropbox", path);
        }
    }
    // Google Drive for desktop streams to a virtual drive of its own. Only
    // local drives are looked at: a disconnected network drive would stall.
    // SAFETY: both calls only read; the buffer is NUL-terminated.
    let drives = unsafe { GetLogicalDrives() };
    for index in 3..26u8 {
        if drives & (1 << index) == 0 {
            continue;
        }
        let root = format!("{}:\\", char::from(b'A' + index));
        let wide: Vec<u16> = root.encode_utf16().chain(Some(0)).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED
            && Path::new(&root).join(".shortcut-targets-by-id").exists()
        {
            push(found, "Google Drive", Path::new(&root).join("My Drive"));
        }
    }
    common(home, found);
}

#[cfg(target_os = "macos")]
fn platform(home: &Path, found: &mut Vec<Found>) {
    cloud_storage(&home.join("Library"), found);
    common(home, found);
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform(home: &Path, found: &mut Vec<Found>) {
    common(home, found);
}

/// Phones reach cloud storage through the system file picker instead.
fn detect() -> Vec<Found> {
    let mut found = Vec::new();
    if cfg!(desktop)
        && let Some(home) = std::env::home_dir()
    {
        platform(&home, &mut found);
    }
    found
}

/// The folder behind an id from [`list_storage_locations`].
#[cfg_attr(mobile, allow(dead_code))]
pub(crate) fn resolve(id: &str) -> Option<PathBuf> {
    detect()
        .into_iter()
        .map(|found| found.path)
        .find(|path| id_of(path) == id)
}

#[tauri::command]
pub async fn list_storage_locations() -> Result<Vec<StorageLocation>, crate::store::CommandError> {
    crate::store::run_blocking(|| {
        let found = detect();
        Ok(found
            .iter()
            .map(|entry| {
                // Two folders of one provider need telling apart.
                let twin = found
                    .iter()
                    .filter(|other| other.label == entry.label)
                    .count()
                    > 1;
                let label = if twin {
                    let name = entry.path.file_name().unwrap_or_default();
                    format!("{} ({})", entry.label, name.to_string_lossy())
                } else {
                    entry.label.clone()
                };
                StorageLocation {
                    id: id_of(&entry.path),
                    label,
                }
            })
            .collect())
    })
    .await
}

/// Whether reading this file would make a sync client download it.
pub(crate) fn is_online_only(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_OPEN: u32 = 0x4_0000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        metadata.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        metadata.st_flags() & SF_DATALESS != 0
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = metadata;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_file_providers_are_named_without_the_account() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path();
        for folder in [
            "Mobile Documents/com~apple~CloudDocs",
            "CloudStorage/GoogleDrive-someone@example.com/My Drive",
            "CloudStorage/OneDrive-Personal",
        ] {
            fs::create_dir_all(library.join(folder)).unwrap();
        }
        let mut found = Vec::new();
        cloud_storage(library, &mut found);
        let labels: Vec<_> = found.iter().map(|entry| entry.label.as_str()).collect();
        assert_eq!(labels, ["iCloud Drive", "Google Drive", "OneDrive"]);
        assert!(found[1].path.ends_with("My Drive"));
    }

    #[test]
    fn a_moved_dropbox_folder_is_read_from_its_own_record() {
        let dir = tempfile::tempdir().unwrap();
        let info = dir.path().join("info.json");
        fs::write(&info, r#"{"personal":{"path":"D:\\Files\\Dropbox"}}"#).unwrap();
        assert_eq!(
            dropbox_from_info(&info),
            Some(PathBuf::from("D:\\Files\\Dropbox"))
        );
        assert_eq!(dropbox_from_info(&dir.path().join("none.json")), None);
    }

    #[test]
    fn ordinary_files_are_not_online_only_and_unknown_ids_resolve_to_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "x").unwrap();
        assert!(!is_online_only(&fs::metadata(&file).unwrap()));
        assert_eq!(resolve("nope"), None);
    }
}
