//! ./src-tauri/src/places/folder.rs
//! A folder this device can reach like any other: a NAS share, an external disk
//! or the folder a cloud storage app keeps in sync.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload, pump};
use super::path::RelPath;
use super::{PlaceError, Result};
use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub(crate) struct FolderBackend {
    root: PathBuf,
    /// Folders checked to be real folders and not links leading elsewhere.
    checked: HashSet<PathBuf>,
}

fn fail(error: std::io::Error) -> PlaceError {
    match error.kind() {
        ErrorKind::NotFound => PlaceError::NotFound("The file is not there any more.".into()),
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => PlaceError::Denied,
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => PlaceError::Full,
        ErrorKind::FileTooLarge => PlaceError::TooLarge,
        // Shares and external disks come and go.
        _ => PlaceError::Unreachable(format!("The folder could not be used: {error}.")),
    }
}

fn root_missing() -> PlaceError {
    PlaceError::Unreachable(
        "The folder can't be found. If it is on a disk or a network share, connect it and try again."
            .into(),
    )
}

pub(crate) fn meta_of(metadata: &fs::Metadata) -> Meta {
    let nanos = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_nanos());
    Meta {
        size: metadata.len(),
        token: format!("{}:{nanos}", metadata.len()),
    }
}

impl FolderBackend {
    pub(crate) fn open(root: &str) -> Result<Self> {
        let backend = Self {
            root: PathBuf::from(root),
            checked: HashSet::new(),
        };
        backend.check_root()?;
        Ok(backend)
    }

    #[cfg(target_os = "ios")]
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// A missing disk must never look like an empty place.
    fn check_root(&self) -> Result<()> {
        if self.root.is_absolute() && self.root.is_dir() {
            Ok(())
        } else {
            Err(root_missing())
        }
    }

    /// "Not found" may mean that the whole disk is gone.
    fn fail(&self, error: std::io::Error) -> PlaceError {
        if error.kind() == ErrorKind::NotFound
            && let Err(gone) = self.check_root()
        {
            return gone;
        }
        fail(error)
    }

    fn resolve(&mut self, path: &RelPath) -> Result<PathBuf> {
        let mut current = self.root.clone();
        for part in path.parent().parts() {
            current.push(part);
            if self.checked.contains(&current) {
                continue;
            }
            match fs::symlink_metadata(&current) {
                Ok(metadata) if metadata.is_dir() && !is_link(&metadata) => {
                    self.checked.insert(current.clone());
                }
                Ok(_) => return Err(PlaceError::Denied),
                Err(error) => return Err(self.fail(error)),
            }
        }
        Ok(path.on_disk(&self.root))
    }
}

/// Symbolic links, and on Windows also junctions. Placeholders of cloud apps
/// are reparse points too, but not links.
fn is_link(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

impl Backend for FolderBackend {
    fn home(&mut self) -> Result<String> {
        Ok(self.root.to_string_lossy().into_owned())
    }

    fn set_root(&mut self, root: &str) {
        self.root = PathBuf::from(root);
        self.checked.clear();
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        if folder.is_root() {
            self.check_root()?;
        }
        let path = self.resolve(folder)?;
        for entry in fs::read_dir(path).map_err(|error| self.fail(error))? {
            let entry = entry.map_err(|error| self.fail(error))?;
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(self.fail(error)),
            };
            let kind = if is_link(&metadata) {
                EntryKind::Other
            } else if metadata.is_dir() {
                EntryKind::Folder
            } else if metadata.is_file() {
                EntryKind::File
            } else {
                EntryKind::Other
            };
            visit(Entry {
                name: entry.file_name().to_string_lossy().into_owned(),
                kind,
                meta: meta_of(&metadata),
            })?;
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        let path = match self.resolve(path) {
            Ok(path) => path,
            Err(PlaceError::NotFound(_)) => {
                self.check_root()?;
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        match fs::symlink_metadata(path) {
            Ok(metadata) => Ok(Some(meta_of(&metadata))),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                self.check_root()?;
                Ok(None)
            }
            Err(error) => Err(self.fail(error)),
        }
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let path = self.resolve(path)?;
        if is_link(&fs::symlink_metadata(&path).map_err(|error| self.fail(error))?) {
            return Err(PlaceError::Denied);
        }
        let mut file = fs::File::open(path).map_err(|error| self.fail(error))?;
        pump(&mut file, out, fail, super::local).map(|_| ())
    }

    fn write(&mut self, path: &RelPath, mut bytes: Upload, _len: u64) -> Result<()> {
        let path = self.resolve(path)?;
        let mut file = fs::File::create(path).map_err(|error| self.fail(error))?;
        pump(&mut bytes, &mut file, super::local, fail)?;
        // The record says "copied" from here on, so it has to be on the disk.
        file.sync_all().map_err(|error| self.fail(error))
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        self.check_root()?;
        let target = self.resolve(path)?;
        match fs::create_dir(&target) {
            Ok(()) => Ok(()),
            Err(_) if fs::symlink_metadata(&target).is_ok_and(|meta| meta.is_dir()) => Ok(()),
            Err(error) => Err(self.fail(error)),
        }
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        let (from, to) = (self.resolve(from)?, self.resolve(to)?);
        refuse_existing(&to)?;
        fs::rename(from, to).map_err(|error| self.fail(error))
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        let path = self.resolve(path)?;
        fs::remove_file(path).map_err(|error| self.fail(error))
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        let path = self.resolve(path)?;
        self.checked.clear();
        fs::remove_dir(path).map_err(|error| self.fail(error))
    }

    fn reconnect(&mut self) -> Result<()> {
        self.checked.clear();
        self.check_root()
    }
}

fn refuse_existing(path: &Path) -> Result<()> {
    if fs::symlink_metadata(path).is_ok() {
        return Err(PlaceError::ChangedMeanwhile);
    }
    Ok(())
}
