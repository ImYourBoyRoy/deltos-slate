//! ./src-tauri/src/places/scan.rs
//! What is on each side right now.
//!
//! A folder that could not be read is remembered as such. Files below it are
//! left alone instead of being taken for deleted.

use super::backend::{EntryKind, Meta, Remote, is_stale_temporary, now_secs};
use super::path::{FileClass, RelPath, TEMP_PREFIX, classify_in, is_ignored_in};
use super::{PlaceError, Result};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// More files than this in one place are refused rather than half handled.
pub(crate) const MAX_FILES: usize = 200_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LocalFile {
    pub path: RelPath,
    pub class: FileClass,
    pub size: u64,
    pub modified: i64,
    /// Reading it would make a cloud storage app download it.
    pub online_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteFile {
    pub path: RelPath,
    pub class: FileClass,
    pub meta: Meta,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub path: String,
    pub reason: String,
}

/// One side: files by [`RelPath::key`].
#[derive(Debug)]
pub(crate) struct Side<T> {
    pub files: HashMap<String, T>,
    /// Keys of folders whose content is unknown.
    unread: Vec<String>,
    pub skipped: Vec<Skipped>,
}

impl<T> Default for Side<T> {
    fn default() -> Self {
        Self {
            files: HashMap::new(),
            unread: Vec::new(),
            skipped: Vec::new(),
        }
    }
}

impl<T> Side<T> {
    pub(crate) fn is_unknown(&self, key: &str) -> bool {
        self.unread.iter().any(|folder| {
            folder.is_empty()
                || key
                    .strip_prefix(folder.as_str())
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
    }

    fn skip(&mut self, path: impl Into<String>, reason: impl ToString) {
        self.skipped.push(Skipped {
            path: path.into(),
            reason: reason.to_string(),
        });
    }

    fn add(&mut self, path: &RelPath, file: T) -> Result<()> {
        let key = path.key();
        // Which of the two is meant is anyone's guess, so touch neither.
        if self.files.remove(&key).is_some() || self.unread.contains(&key) {
            self.unread.push(key);
            self.skip(
                path.as_str(),
                "Another file has the same name, apart from capital letters.",
            );
            return Ok(());
        }
        if self.files.len() >= MAX_FILES {
            return Err(PlaceError::Invalid(format!(
                "There are more than {MAX_FILES} files. Choose a smaller folder."
            )));
        }
        self.files.insert(key, file);
        Ok(())
    }
}

pub(crate) fn modified_of(metadata: &fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|elapsed| i64::try_from(elapsed.as_nanos()).ok())
        .unwrap_or_default()
}

/// For names that are no [`RelPath`].
fn below(folder: &RelPath, name: &str) -> String {
    if folder.is_root() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

pub(crate) fn root_missing() -> PlaceError {
    PlaceError::Local(
        "Your documents folder can't be found. If it is on a disk or a network share, connect it and try again. Nothing was changed."
            .into(),
    )
}

/// When a document was last changed, added or moved here, in milliseconds.
pub(crate) fn newest_change(root: &Path) -> u64 {
    let millis = |metadata: &fs::Metadata| {
        metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|time| u64::try_from(time.as_millis()).ok())
            .unwrap_or_default()
    };
    let mut newest = 0;
    let mut folders = vec![RelPath::root()];
    while let Some(folder) = folders.pop() {
        let path = folder.on_disk(root);
        // A folder changes when something is moved into it.
        newest = newest.max(fs::metadata(&path).as_ref().map_or(0, millis));
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|name| !is_ignored_in(&folder, name)) else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if metadata.is_dir() {
                folders.extend(folder.join(name));
            } else if classify_in(&folder, name).is_some() {
                newest = newest.max(millis(&metadata));
            }
        }
    }
    newest
}

pub(crate) fn scan_local(
    root: &Path,
    mut check: impl FnMut() -> Result<()>,
) -> Result<Side<LocalFile>> {
    let mut side = Side::default();
    let now = now_secs();
    // An unreadable or missing root is an error, never an empty folder.
    if !root.is_dir() || fs::read_dir(root).is_err() {
        return Err(root_missing());
    }
    let mut folders = vec![RelPath::root()];
    while let Some(folder) = folders.pop() {
        check()?;
        let entries = match fs::read_dir(folder.on_disk(root)) {
            Ok(entries) => entries,
            Err(_) if folder.is_root() => return Err(root_missing()),
            Err(_) => {
                side.unread.push(folder.key());
                side.skip(folder.as_str(), "This folder could not be opened.");
                continue;
            }
        };
        for entry in entries {
            let Ok(entry) = entry else {
                side.unread.push(folder.key());
                continue;
            };
            let name = entry.file_name();
            let lossy = name.to_string_lossy();
            if is_stale_temporary(&lossy, now) {
                let _ = fs::remove_file(entry.path());
            }
            if is_ignored_in(&folder, &lossy) {
                continue;
            }
            // Of the entry itself: links are not followed.
            let Ok(metadata) = entry.metadata() else {
                side.unread.push(
                    format!("{}/{lossy}", folder.key())
                        .trim_matches('/')
                        .to_lowercase(),
                );
                continue;
            };
            let class = classify_in(&folder, &lossy);
            if !(metadata.is_dir() || metadata.is_file() && class.is_some()) {
                continue;
            }
            let path = match name.to_str().map(|name| folder.join(name)) {
                Some(Ok(path)) => path,
                Some(Err(error)) => {
                    side.skip(below(&folder, &lossy), error);
                    continue;
                }
                None => {
                    side.skip(
                        below(&folder, &lossy),
                        "The name can't be used on every device.",
                    );
                    continue;
                }
            };
            if metadata.is_dir() {
                folders.push(path);
            } else if let Some(class) = class {
                let file = LocalFile {
                    path: path.clone(),
                    class,
                    size: metadata.len(),
                    modified: modified_of(&metadata),
                    online_only: crate::cloud_folders::is_online_only(&metadata),
                };
                side.add(&path, file)?;
            }
        }
    }
    Ok(side)
}

pub(crate) fn scan_remote(
    remote: &mut Remote,
    mut seen: impl FnMut(usize),
) -> Result<Side<RemoteFile>> {
    let mut side = Side::default();
    let now = now_secs();
    let mut folders = vec![RelPath::root()];
    while let Some(folder) = folders.pop() {
        remote.check_cancel()?;
        let entries = match remote.list(&folder) {
            Ok(entries) => entries,
            Err(PlaceError::NotFound(_)) if folder.is_root() => {
                return Err(PlaceError::NotFound(
                    "The folder at the place can't be found any more. Nothing was changed. Choose the folder again if it was moved."
                        .into(),
                ));
            }
            Err(error) if folder.is_root() || error.ends_run() => return Err(error),
            Err(error) => {
                side.unread.push(folder.key());
                side.skip(folder.as_str(), error);
                continue;
            }
        };
        remote.knows_folder(&folder);
        for entry in entries {
            let name = &entry.name;
            if name.starts_with(TEMP_PREFIX) {
                if is_stale_temporary(name, now)
                    && let Ok(path) = folder.join(name)
                {
                    let _ = remote.remove_leftover(&path);
                }
                continue;
            }
            if is_ignored_in(&folder, name) {
                continue;
            }
            let class = classify_in(&folder, name);
            if !(entry.kind == EntryKind::Folder
                || entry.kind == EntryKind::File && class.is_some())
            {
                continue;
            }
            let path = match folder.join(name) {
                Ok(path) => path,
                Err(error) => {
                    // Shown to the user, so without anything that could format.
                    let shown: String = name
                        .chars()
                        .map(|ch| if ch.is_control() { '\u{fffd}' } else { ch })
                        .take(200)
                        .collect();
                    side.skip(below(&folder, &shown), error);
                    continue;
                }
            };
            if entry.kind == EntryKind::Folder {
                folders.push(path);
            } else if let Some(class) = class {
                let file = RemoteFile {
                    path: path.clone(),
                    class,
                    meta: entry.meta,
                };
                side.add(&path, file)?;
            }
        }
        seen(side.files.len());
    }
    Ok(side)
}
