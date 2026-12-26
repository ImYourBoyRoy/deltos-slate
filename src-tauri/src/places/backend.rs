//! ./src-tauri/src/places/backend.rs
//! The storage interface every kind of place implements, and the wrapper that
//! retries, stops and keeps uploads whole on top of it.
//!
//! Backends are blocking and used by one thread at a time. They only move bytes
//! and names; every rule about what may be replaced lives in the engine.

use super::path::{RelPath, TEMP_PREFIX, VERSIONS, with_suffix};
use super::vault::Secret;
use super::{Connection, Kind, PlaceError, Result};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// The size limit of one file, the same as for opening a bundle.
pub(crate) const MAX_FILE_BYTES: u64 = crate::textpack::MAX_PACK_BYTES;
/// Entries read from one folder.
pub(crate) const MAX_FOLDER_ENTRIES: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EntryKind {
    File,
    Folder,
    /// Links, devices and the like: never followed.
    Other,
}

/// What a listing says about one name. `name` is not checked yet.
#[derive(Debug, Clone)]
pub(crate) struct Entry {
    pub name: String,
    pub kind: EntryKind,
    pub meta: Meta,
}

/// `token` changes when the content does (an ETag, or size and time).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Meta {
    pub size: u64,
    pub token: String,
}

/// Bytes to upload. Owned, because one HTTP client moves it to its own thread.
pub(crate) type Upload = Box<dyn Read + Send>;

pub(crate) trait Backend: Send {
    /// The folder a new connection starts in.
    fn home(&mut self) -> Result<String>;
    fn set_root(&mut self, root: &str);
    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()>;
    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>>;
    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()>;
    /// Create `path` with exactly `len` bytes. The engine only passes fresh names.
    fn write(&mut self, path: &RelPath, bytes: Upload, len: u64) -> Result<()>;
    /// Create one folder. An existing one is fine.
    fn mkdir(&mut self, path: &RelPath) -> Result<()>;
    /// Move a file. The engine makes sure that nothing is at `to`.
    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()>;
    fn remove_file(&mut self, path: &RelPath) -> Result<()>;
    fn remove_folder(&mut self, path: &RelPath) -> Result<()>;
    /// Drop a broken connection and make a new one.
    fn reconnect(&mut self) -> Result<()>;
    /// Whether [`Meta::token`] is the same after a rename.
    fn token_survives_rename(&self) -> bool {
        true
    }
}

/// Connect to a place and sign in.
pub(crate) fn connect(
    connection: &Connection,
    secret: &Arc<Secret>,
    root: &str,
) -> Result<Box<dyn Backend>> {
    Ok(match connection.kind {
        Kind::Folder => Box::new(super::folder::FolderBackend::open(root)?),
        Kind::Webdav => Box::new(super::webdav::WebdavBackend::connect(
            connection, secret, root,
        )?),
        Kind::Sftp => Box::new(super::sftp::SftpBackend::connect(connection, secret, root)?),
        Kind::Ftp => Box::new(super::ftp::FtpBackend::connect(connection, secret, root)?),
        Kind::Smb => Box::new(super::smb::SmbBackend::connect(connection, secret, root)?),
        // Real places have no address: only the tests have a Drive of their own.
        #[cfg(test)]
        Kind::GoogleDrive if !connection.address.is_empty() => {
            Box::new(super::gdrive::DriveBackend::at(
                &connection.address,
                super::google::Access::Once(secret.password().to_owned()),
                root,
            )?)
        }
        Kind::GoogleDrive => Box::new(super::gdrive::DriveBackend::connect(
            super::google::Access::of(&connection.user, secret),
            root,
        )?),
        #[cfg(target_os = "ios")]
        Kind::Icloud => Box::new(super::icloud::IcloudBackend::open(root)?),
        #[cfg(not(target_os = "ios"))]
        Kind::Icloud => {
            return Err(PlaceError::Unsupported(
                "iCloud can only be reached from an iPhone, iPad or Mac".into(),
            ));
        }
    })
}

/// Copy everything, telling the two sides' errors apart.
pub(crate) fn pump(
    from: &mut dyn Read,
    to: &mut dyn Write,
    read_error: fn(std::io::Error) -> PlaceError,
    write_error: fn(std::io::Error) -> PlaceError,
) -> Result<u64> {
    let mut buffer = vec![0u8; 128 * 1024];
    let mut total = 0;
    loop {
        let count = match from.read(&mut buffer) {
            Ok(0) => return Ok(total),
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(read_error(error)),
        };
        to.write_all(&buffer[..count]).map_err(write_error)?;
        total += count as u64;
    }
}

/// Stops a transfer that is under way, and one that never ends.
pub(crate) struct Guarded<T> {
    inner: T,
    cancel: Arc<AtomicBool>,
    left: u64,
}

impl<T> Guarded<T> {
    pub(crate) fn new(inner: T, cancel: &Arc<AtomicBool>, limit: u64) -> Self {
        Self {
            inner,
            cancel: Arc::clone(cancel),
            left: limit,
        }
    }

    fn step(&mut self, count: usize) -> std::io::Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("stopped"));
        }
        self.left = self
            .left
            .checked_sub(count as u64)
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::FileTooLarge))?;
        Ok(())
    }
}

impl<T: Read> Read for Guarded<T> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buffer)?;
        self.step(count)?;
        Ok(count)
    }
}

impl<T: Write> Write for Guarded<T> {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.step(buffer.len())?;
        self.inner.write_all(buffer)?;
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// A connected place as the engine uses it.
pub(crate) struct Remote {
    backend: Box<dyn Backend>,
    cancel: Arc<AtomicBool>,
    waits: &'static [u64],
    /// Folders known to exist, so each is created and checked once.
    folders: HashSet<String>,
}

/// What must be at the destination of an upload.
pub(crate) enum Expect<'a> {
    Nothing,
    Exactly(&'a Meta),
}

const WAITS_MS: &[u64] = &[500, 2_000, 6_000];

impl Remote {
    pub(crate) fn new(backend: Box<dyn Backend>, cancel: Arc<AtomicBool>) -> Self {
        Self {
            backend,
            cancel,
            waits: if cfg!(test) { &[5, 10, 20] } else { WAITS_MS },
            folders: HashSet::from([String::new()]),
        }
    }

    pub(crate) fn check_cancel(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(PlaceError::Cancelled)
        } else {
            Ok(())
        }
    }

    fn pause(&self, millis: u64) -> Result<()> {
        let mut left = millis;
        while left > 0 {
            self.check_cancel()?;
            let step = left.min(100);
            std::thread::sleep(Duration::from_millis(step));
            left -= step;
        }
        self.check_cancel()
    }

    /// Run `work`, again after a pause and on a new connection when the network
    /// failed. `work` must be safe to repeat from the start.
    pub(crate) fn attempt<T>(&mut self, mut work: impl FnMut(&mut Self) -> Result<T>) -> Result<T> {
        let mut waits = self.waits.iter();
        loop {
            self.check_cancel()?;
            let error = match work(self) {
                Ok(value) => return Ok(value),
                Err(error) => error,
            };
            // A stopped transfer looks like a network error to the client.
            self.check_cancel()?;
            if !matches!(error, PlaceError::Unreachable(_)) {
                return Err(error);
            }
            let mut last = error;
            loop {
                let Some(wait) = waits.next() else {
                    return Err(last);
                };
                self.pause(*wait)?;
                match self.backend.reconnect() {
                    Ok(()) => break,
                    Err(error @ PlaceError::Unreachable(_)) => last = error,
                    Err(error) => return Err(error),
                }
            }
        }
    }

    pub(crate) fn list(&mut self, folder: &RelPath) -> Result<Vec<Entry>> {
        self.attempt(|remote| {
            let mut entries = Vec::new();
            remote.backend.list(folder, &mut |entry| {
                if entries.len() >= MAX_FOLDER_ENTRIES {
                    return Err(PlaceError::Invalid(
                        "A folder has too many files to check.".into(),
                    ));
                }
                entries.push(entry);
                Ok(())
            })?;
            Ok(entries)
        })
    }

    pub(crate) fn knows_folder(&mut self, folder: &RelPath) {
        self.folders.insert(folder.as_str().to_owned());
    }

    pub(crate) fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        self.attempt(|remote| remote.backend.stat(path))
    }

    /// Download `path` into what `open` returns. `open` runs for every attempt.
    pub(crate) fn download<W: Write>(
        &mut self,
        path: &RelPath,
        size: u64,
        mut open: impl FnMut() -> Result<W>,
    ) -> Result<W> {
        if size > MAX_FILE_BYTES {
            return Err(PlaceError::TooLarge);
        }
        let cancel = Arc::clone(&self.cancel);
        self.attempt(|remote| {
            let mut counted = Counting {
                inner: Guarded::new(open()?, &cancel, size),
                bytes: 0,
            };
            let done = remote.backend.read(path, &mut counted);
            if counted.bytes > size {
                return Err(PlaceError::ChangedMeanwhile);
            }
            done?;
            if counted.bytes != size {
                return Err(PlaceError::ChangedMeanwhile);
            }
            Ok(counted.inner.inner)
        })
    }

    fn ensure_folder(&mut self, folder: &RelPath) -> Result<()> {
        let mut current = RelPath::root();
        for part in folder.parts() {
            current = current.join(part)?;
            if !self.folders.contains(current.as_str()) {
                self.backend.mkdir(&current)?;
                self.folders.insert(current.as_str().to_owned());
            }
        }
        Ok(())
    }

    /// Put a file at `path`. What was there is moved to `aside`, never replaced.
    /// The bytes arrive under a temporary name first, so an interrupted upload
    /// leaves the old file as it was. `open` runs for every attempt.
    pub(crate) fn upload(
        &mut self,
        path: &RelPath,
        len: u64,
        expect: &Expect<'_>,
        aside: &RelPath,
        mut open: impl FnMut() -> Result<Upload>,
    ) -> Result<Meta> {
        if len > MAX_FILE_BYTES {
            return Err(PlaceError::TooLarge);
        }
        let cancel = Arc::clone(&self.cancel);
        let mut moved_aside = false;
        let mut leftover: Option<RelPath> = None;
        let mut arrived = None;
        self.attempt(|remote| {
            if let Some(leftover) = leftover.take() {
                let _ = remote.backend.remove_file(&leftover);
            }
            let parent = path.parent();
            remote.ensure_folder(&parent)?;
            let temporary = parent.join(&temporary_name())?;
            let bytes: Upload = Box::new(Guarded::new(open()?.take(len), &cancel, len));
            let result = remote.backend.write(&temporary, bytes, len).and_then(|()| {
                remote.finish_upload(
                    &temporary,
                    path,
                    len,
                    expect,
                    aside,
                    &mut moved_aside,
                    &mut arrived,
                )
            });
            match &result {
                // Removed with the next attempt, or by a run tomorrow.
                Err(PlaceError::Unreachable(_)) => leftover = Some(temporary),
                Err(_) => {
                    let _ = remote.backend.remove_file(&temporary);
                }
                Ok(_) => {}
            }
            result
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn finish_upload(
        &mut self,
        temporary: &RelPath,
        path: &RelPath,
        len: u64,
        expect: &Expect<'_>,
        aside: &RelPath,
        moved_aside: &mut bool,
        earlier: &mut Option<Meta>,
    ) -> Result<Meta> {
        let there = self.backend.stat(path)?;
        if there.is_some() && there == *earlier && self.backend.token_survives_rename() {
            // It worked the last time; only the answer was lost.
            let _ = self.backend.remove_file(temporary);
            return there.ok_or(PlaceError::ChangedMeanwhile);
        }
        let arrived = self.backend.stat(temporary)?;
        if arrived.as_ref().is_none_or(|meta| meta.size != len) {
            return Err(PlaceError::Unreachable(
                "The copy did not arrive completely.".into(),
            ));
        }
        earlier.clone_from(&arrived);
        match (&there, expect) {
            (None, Expect::Nothing) => {}
            (Some(now), Expect::Exactly(before)) if now == *before => {}
            (None, Expect::Exactly(_)) if *moved_aside => {}
            _ => return Err(PlaceError::ChangedMeanwhile),
        }
        if there.is_some() {
            self.ensure_folder(&aside.parent())?;
            let mut aside = aside.clone();
            for attempt in 2..100 {
                if self.backend.stat(&aside)?.is_none() {
                    break;
                }
                // Replaced twice within a second.
                aside = with_suffix(&aside, &format!(" {attempt}"))?;
            }
            // Before the move: its answer can get lost although it happened.
            *moved_aside = true;
            self.move_file(path, &aside)?;
        }
        self.move_file(temporary, path)?;
        match arrived {
            Some(meta) if self.backend.token_survives_rename() => Ok(meta),
            _ => self.backend.stat(path)?.ok_or(PlaceError::ChangedMeanwhile),
        }
    }

    /// Rename, or copy and remove on a server that cannot rename.
    fn move_file(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        match self.backend.rename(from, to) {
            Err(PlaceError::Unsupported(_)) => {}
            other => return other,
        }
        let mut copy = tempfile::tempfile().map_err(super::local)?;
        self.backend.read(from, &mut copy)?;
        let len = copy.metadata().map_err(super::local)?.len();
        std::io::Seek::rewind(&mut copy).map_err(super::local)?;
        self.backend.write(to, Box::new(copy), len)?;
        if self.backend.stat(to)?.is_none_or(|meta| meta.size != len) {
            return Err(PlaceError::Unreachable(
                "The copy did not arrive completely.".into(),
            ));
        }
        self.backend.remove_file(from)
    }

    /// Move a file out of the way, to the first free one of `candidates`.
    pub(crate) fn move_aside(
        &mut self,
        path: &RelPath,
        expect: &Meta,
        candidates: impl Iterator<Item = Result<RelPath>>,
    ) -> Result<()> {
        let mut target = None;
        for candidate in candidates {
            let candidate = candidate?;
            if self.stat(&candidate)?.is_none() {
                target = Some(candidate);
                break;
            }
        }
        let target =
            target.ok_or_else(|| PlaceError::Invalid("There are too many copies.".into()))?;
        let mut tried = false;
        self.attempt(|remote| {
            match remote.backend.stat(path)? {
                // The answer to an earlier attempt was lost, not the file.
                None if tried => return Ok(()),
                None => return Err(PlaceError::ChangedMeanwhile),
                Some(now) if now != *expect => return Err(PlaceError::ChangedMeanwhile),
                Some(_) => {}
            }
            remote.ensure_folder(&target.parent())?;
            tried = true;
            remote.move_file(path, &target)
        })
    }

    /// Small files of our own.
    pub(crate) fn read_small(&mut self, path: &RelPath) -> Result<Option<Vec<u8>>> {
        let cancel = Arc::clone(&self.cancel);
        self.attempt(|remote| {
            let Some(meta) = remote.backend.stat(path)? else {
                return Ok(None);
            };
            if meta.size > 64 * 1024 {
                return Err(PlaceError::TooLarge);
            }
            let mut bytes = Vec::new();
            remote
                .backend
                .read(path, &mut Guarded::new(&mut bytes, &cancel, 64 * 1024))?;
            Ok(Some(bytes))
        })
    }

    pub(crate) fn write_small(&mut self, path: &RelPath, bytes: &[u8]) -> Result<()> {
        self.attempt(|remote| {
            if remote.backend.stat(path)?.is_some() {
                remote.backend.remove_file(path)?;
            }
            remote.backend.write(
                path,
                Box::new(std::io::Cursor::new(bytes.to_vec())),
                bytes.len() as u64,
            )
        })
    }

    /// Remove an unfinished upload.
    pub(crate) fn remove_leftover(&mut self, path: &RelPath) -> Result<()> {
        debug_assert!(path.name().starts_with(TEMP_PREFIX));
        self.backend.remove_file(path)
    }

    /// Remove one day of [`VERSIONS`] for good.
    pub(crate) fn remove_versions_of(&mut self, day: &RelPath) -> Result<()> {
        if day.parent().as_str() != VERSIONS {
            return Err(PlaceError::Invalid("Not a folder of older copies.".into()));
        }
        self.remove_tree(day, 0)?;
        self.folders.clear();
        self.folders.insert(String::new());
        Ok(())
    }

    fn remove_tree(&mut self, folder: &RelPath, depth: usize) -> Result<()> {
        if depth > super::path::MAX_DEPTH {
            return Err(PlaceError::Invalid("The folder is too deep.".into()));
        }
        for entry in self.list(folder)? {
            self.check_cancel()?;
            let path = folder.join(&entry.name)?;
            match entry.kind {
                EntryKind::Folder => self.remove_tree(&path, depth + 1)?,
                _ => self.backend.remove_file(&path)?,
            }
        }
        self.backend.remove_folder(folder)
    }
}

struct Counting<T> {
    inner: T,
    bytes: u64,
}

impl<T: Write> Write for Counting<T> {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.bytes += buffer.len() as u64;
        self.inner.write_all(buffer)?;
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// The time is in the name because not every server reports one.
fn temporary_name() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!("{TEMP_PREFIX}{}-{}", now_secs(), &id[..12])
}

/// Whether a temporary name is from an upload that can no longer be running.
pub(crate) fn is_stale_temporary(name: &str, now: u64) -> bool {
    name.strip_prefix(TEMP_PREFIX)
        .and_then(|rest| rest.split('-').next())
        .and_then(|secs| secs.parse::<u64>().ok())
        .is_some_and(|made| now.saturating_sub(made) > 24 * 60 * 60)
}

pub(crate) fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}
