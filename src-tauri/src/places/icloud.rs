//! ./src-tauri/src/places/icloud.rs
//! The app's own folder in the person's iCloud Drive, on iPhone and iPad. Apple
//! signs people in through the device and offers no other way in: there is no
//! iCloud Drive for Android, and on a computer it is an ordinary folder
//! ([`super::folder`]).
//!
//! Needs the iCloud entitlement (docs/STORE-RELEASE.md, "iCloud"). Type-checked
//! only: no iPhone build has been made yet.

use super::backend::{Backend, Entry, Meta, Upload};
use super::folder::FolderBackend;
use super::path::{RelPath, check_server_folder};
use super::{PlaceError, Result};
use objc2_foundation::{NSFileManager, NSString, NSURL};
use std::io::Write;
use std::path::{Path, PathBuf};

pub(crate) struct IcloudBackend {
    documents: PathBuf,
    folder: FolderBackend,
}

fn documents() -> Result<PathBuf> {
    // Slow the first time, and not allowed on the main thread; runs and
    // commands have threads of their own.
    let container = NSFileManager::defaultManager()
        .URLForUbiquityContainerIdentifier(None)
        .and_then(|url| url.path())
        .ok_or_else(|| {
            PlaceError::Invalid(
                "iCloud Drive is switched off. Sign in to iCloud in the Settings of this device and allow Deltos Slate to use iCloud Drive."
                    .into(),
            )
        })?;
    // Only what is in "Documents" shows in the Files app.
    let documents = PathBuf::from(container.to_string()).join("Documents");
    std::fs::create_dir_all(&documents).map_err(super::local)?;
    Ok(documents)
}

fn inside(documents: &Path, root: &str) -> Result<String> {
    let folder = check_server_folder(root)?;
    let path = documents.join(folder.trim_start_matches('/'));
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| PlaceError::Invalid("The folder's name can't be used.".into()))
}

/// `.note.md.icloud` stands for a file that is still only in iCloud.
fn placeholder(name: &str) -> Option<&str> {
    name.strip_prefix('.')?.strip_suffix(".icloud")
}

fn fetch(path: &Path) {
    if let Some(text) = path.to_str() {
        let url = NSURL::fileURLWithPath(&NSString::from_str(text));
        let _ = NSFileManager::defaultManager().startDownloadingUbiquitousItemAtURL_error(&url);
    }
}

impl IcloudBackend {
    pub(crate) fn open(root: &str) -> Result<Self> {
        let documents = documents()?;
        let folder = FolderBackend::open(&inside(&documents, root)?)?;
        Ok(Self { documents, folder })
    }
}

impl Backend for IcloudBackend {
    fn home(&mut self) -> Result<String> {
        Ok("/".into())
    }

    fn set_root(&mut self, root: &str) {
        if let Ok(root) = inside(&self.documents, root) {
            self.folder.set_root(&root);
        }
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        let base = folder.on_disk(self.folder.root());
        let mut waiting = false;
        self.folder.list(folder, &mut |entry| {
            if placeholder(&entry.name).is_some() {
                fetch(&base.join(&entry.name));
                waiting = true;
                return Ok(());
            }
            visit(entry)
        })?;
        if waiting {
            // Its files must not look deleted.
            return Err(PlaceError::Unreachable(
                "iCloud is still fetching some documents. This goes on later by itself.".into(),
            ));
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        self.folder.stat(path)
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        self.folder.read(path, out)
    }

    fn write(&mut self, path: &RelPath, bytes: Upload, len: u64) -> Result<()> {
        self.folder.write(path, bytes, len)
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        self.folder.mkdir(path)
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        self.folder.rename(from, to)
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        self.folder.remove_file(path)
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        self.folder.remove_folder(path)
    }

    fn reconnect(&mut self) -> Result<()> {
        self.folder.reconnect()
    }
}
