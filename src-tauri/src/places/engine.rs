//! ./src-tauri/src/places/engine.rs
//! One run of a place: look at both sides, compare them with the record of the
//! last run, and copy.
//!
//! | here            | there           | keep in sync                       |
//! |-----------------|-----------------|------------------------------------|
//! | changed or new  | as recorded     | send                               |
//! | as recorded     | changed or new  | fetch                              |
//! | changed         | changed         | keep both                          |
//! | as recorded     | gone            | move ours to the trash             |
//! | gone            | as recorded     | move theirs to "Recently deleted"  |
//! | changed         | gone            | send: an edit beats a deletion     |
//! | gone            | changed         | fetch                              |
//!
//! The file with the user's groups is the exception: two changed ones are
//! merged, and one that is gone is put back.
//!
//! A backup only ever sends, and never deletes at the place. Deletions come
//! last, after everything else is safe, and many of them need the user's word.
//! What could not be read is never taken for deleted.

use super::backend::{Expect, MAX_FILE_BYTES, Meta, Remote, Upload, now_secs};
use super::host::Host;
use super::manifest::{Manifest, Row};
use super::path::{
    DELETED, FileClass, MARKER, RelPath, TEMP_PREFIX, VERSIONS, check_name, is_groups, with_suffix,
};
use super::references::media_of;
use super::scan::{
    LocalFile, RemoteFile, Side, Skipped, modified_of, root_missing, scan_local, scan_remote,
};
use super::{Mode, Place, PlaceError, Result, local};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

/// Older copies at the place are kept this long.
const KEEP_DAYS: i64 = 30;
/// More deletions than this, and more than a quarter of all files, need a yes.
const MANY: usize = 20;
const MAX_CONFLICTS_SHOWN: usize = 50;
const MAX_SKIPPED_SHOWN: usize = 100;
/// Longer documents are not searched for media.
const MAX_SEARCHED_BYTES: u64 = 20 * 1024 * 1024;

/// The user's answer to a [`Decision`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    #[default]
    Ask,
    /// Yes, delete them on the other side too.
    Delete,
    /// No, copy them back.
    BringBack,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Question {
    ManyDeletions,
    EmptyHere,
    EmptyThere,
    /// Another device uses this folder for its own backup.
    OtherDevice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub question: Question,
    /// Files that would be deleted on this device.
    pub here: usize,
    /// Files that would be deleted at the place.
    pub there: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Outcome {
    #[default]
    Done,
    Stopped,
    Decision(Decision),
    #[serde(rename_all = "camelCase")]
    Failed {
        message: String,
        /// Trying again on our own is pointless.
        needs_user: bool,
        /// The server's identity changed or is unknown.
        identity: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Summary {
    pub outcome: Outcome,
    /// Milliseconds since 1970.
    pub finished_at: u64,
    /// Of the last run that reached the end.
    pub succeeded_at: Option<u64>,
    pub sent: usize,
    pub fetched: usize,
    pub deleted_here: usize,
    pub deleted_there: usize,
    /// Copies saved because both sides had changed.
    pub conflicts: Vec<String>,
    pub skipped: Vec<Skipped>,
    pub skipped_total: usize,
    /// Files now the same on both sides.
    pub total: usize,
}

impl Summary {
    pub(crate) fn skip(&mut self, path: &str, reason: impl ToString) {
        self.skipped_total += 1;
        if self.skipped.len() < MAX_SKIPPED_SHOWN {
            self.skipped.push(Skipped {
                path: path.into(),
                reason: reason.to_string(),
            });
        }
    }

    pub(crate) fn fail(&mut self, error: &PlaceError) {
        self.outcome = match error {
            PlaceError::Cancelled => Outcome::Stopped,
            error => Outcome::Failed {
                message: error.to_string(),
                needs_user: error.needs_user(),
                identity: matches!(error, PlaceError::Untrusted(_)),
            },
        };
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Looking,
    Copying,
    Finishing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub done: usize,
    pub total: usize,
}

/// The local calendar, for names the user reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stamp {
    pub day: String,
    pub time: String,
    day_number: i64,
}

impl Stamp {
    pub(crate) fn at(secs: u64, utc_offset_minutes: i32) -> Self {
        let local = i64::try_from(secs).unwrap_or_default() + i64::from(utc_offset_minutes) * 60;
        let day_number = local.div_euclid(86_400);
        let second = local.rem_euclid(86_400);
        let (year, month, day) = civil(day_number);
        Self {
            day: format!("{year:04}-{month:02}-{day:02}"),
            time: format!(
                "{:02}.{:02}.{:02}",
                second / 3600,
                second / 60 % 60,
                second % 60
            ),
            day_number,
        }
    }
}

/// Days since 1970 to a date, after Howard Hinnant's `civil_from_days`.
fn civil(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// `2026-12-25` to days since 1970. Anything else is not one of our folders.
fn day_number(name: &str) -> Option<i64> {
    let digits = name.as_bytes();
    if digits.len() != 10 || digits[4] != b'-' || digits[7] != b'-' {
        return None;
    }
    let part = |range: std::ops::Range<usize>| name.get(range)?.parse::<i64>().ok();
    let (year, month, day) = (part(0..4)?, part(5..7)?, part(8..10)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let shifted_year = year - i64::from(month <= 2);
    let era = shifted_year.div_euclid(400);
    let year_of_era = shifted_year.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + of_year;
    Some(era * 146_097 + of_era - 719_468)
}

/// The place's name as part of a file name.
pub(crate) fn name_for_files(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|ch| check_name(&format!("x{ch}x")).is_ok())
        .take(40)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() { "backup" } else { clean }.to_owned()
}

/// Where the older copy of `path` goes at the place.
fn version_path(path: &RelPath, stamp: &Stamp) -> Result<RelPath> {
    let day = RelPath::root().join(VERSIONS)?.join(&stamp.day)?;
    let named = with_suffix(path, &format!(" ({})", stamp.time))?;
    named
        .parts()
        .try_fold(day.clone(), |folder, part| folder.join(part))
        // Too deep below two more folders: keep it by a short, unique name.
        .or_else(|_| {
            let id = hex(&Sha256::digest(path.as_str().as_bytes()));
            let (_, extension) = path.stem_and_extension();
            day.join(&format!("{} ({}){extension}", &id[..16], stamp.time))
        })
}

fn deleted_path(path: &RelPath, attempt: usize) -> Result<RelPath> {
    let name = if attempt == 1 {
        path.name().to_owned()
    } else {
        with_suffix(path, &format!(" {attempt}"))?.name().to_owned()
    };
    RelPath::root().join(DELETED)?.join(&name)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A local file's content at one moment.
#[derive(Debug, Clone)]
struct Snapshot {
    size: u64,
    modified: i64,
    sha: String,
}

struct Hashing<W> {
    inner: W,
    hasher: Sha256,
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.inner.write_all(buffer)?;
        self.hasher.update(buffer);
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

impl<W> Hashing<W> {
    fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
        }
    }

    fn finish(self) -> (W, String) {
        (self.inner, hex(&self.hasher.finalize()))
    }
}

/// Refuses to deliver the last bytes when the file is not what was hashed, so
/// a file changed during the upload never arrives in a mixed state.
struct Verified {
    file: fs::File,
    hasher: Sha256,
    left: u64,
    sha: String,
}

impl Read for Verified {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.file.read(buffer)?;
        self.hasher.update(&buffer[..count]);
        self.left = self.left.saturating_sub(count as u64);
        if self.left == 0 && count > 0 && hex(&self.hasher.finalize_reset()) != self.sha {
            return Err(std::io::Error::other("it changed while it was copied"));
        }
        Ok(count)
    }
}

enum Here {
    Missing,
    Same,
    Changed(Snapshot),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum There {
    Missing,
    Same,
    Changed,
}

pub(crate) struct Job<'a> {
    pub place: &'a Place,
    /// The documents on this device; canonical.
    pub root: PathBuf,
    pub manifest: &'a Manifest,
    pub remote: Remote,
    pub host: &'a dyn Host,
    pub answer: Answer,
    pub utc_offset_minutes: i32,
    pub progress: &'a mut dyn FnMut(Progress),
}

struct Run<'a> {
    job: Job<'a>,
    stamp: Stamp,
    here: Side<LocalFile>,
    there: Side<RemoteFile>,
    rows: HashMap<String, Row>,
    summary: Summary,
    delete_here: Vec<String>,
    delete_there: Vec<String>,
    /// Content that newly appeared: a "deleted" file among it was moved.
    arrived: HashSet<String>,
    done: usize,
    total: usize,
}

/// Run once. Problems end up in the summary, with everything done before them.
pub(crate) fn run(job: Job<'_>) -> Summary {
    let stamp = Stamp::at(now_secs(), job.utc_offset_minutes);
    let mut run = Run {
        job,
        stamp,
        here: Side::default(),
        there: Side::default(),
        rows: HashMap::new(),
        summary: Summary::default(),
        delete_here: Vec::new(),
        delete_there: Vec::new(),
        arrived: HashSet::new(),
        done: 0,
        total: 0,
    };
    if let Err(error) = run.all() {
        run.summary.fail(&error);
    }
    let mut summary = run.summary;
    summary.finished_at = now_secs() * 1000;
    if summary.outcome == Outcome::Done {
        summary.succeeded_at = Some(summary.finished_at);
    }
    summary
}

impl Run<'_> {
    fn id(&self) -> &str {
        &self.job.place.id
    }

    fn report(&mut self, phase: Phase) {
        (self.job.progress)(Progress {
            phase,
            done: self.done,
            total: self.total,
        });
    }

    fn all(&mut self) -> Result<()> {
        self.report(Phase::Looking);
        self.rows = self.job.manifest.rows(self.id())?;
        self.look()?;
        if self.ask_first()? {
            return Ok(());
        }
        self.claim()?;

        let mut documents = self.keys(|class| class == FileClass::Document);
        documents.sort_unstable();
        self.settle_all(&documents)?;

        self.settle_all(&self.keys(|class| class == FileClass::Groups))?;

        let used = self.used_media()?;
        let mut media = self.keys(|class| class == FileClass::Media);
        media.retain(|key| used.contains(key) || self.rows.contains_key(key));
        media.sort_unstable();
        self.settle_all(&media)?;

        self.report(Phase::Finishing);
        self.forget_gone()?;
        self.delete()?;
        self.clear_old_versions();
        self.summary.total = self.rows.len();
        Ok(())
    }

    fn look(&mut self) -> Result<()> {
        let Job {
            root,
            remote,
            progress,
            ..
        } = &mut self.job;
        self.here = scan_local(root, || remote.check_cancel())?;
        self.there = scan_remote(remote, |found| {
            progress(Progress {
                phase: Phase::Looking,
                done: found,
                total: 0,
            });
        })?;
        let skipped = [
            std::mem::take(&mut self.here.skipped),
            std::mem::take(&mut self.there.skipped),
        ];
        for item in skipped.into_iter().flatten() {
            self.summary.skip(&item.path, item.reason);
        }
        Ok(())
    }

    /// Situations in which going on could do the wrong thing on a large scale.
    fn ask_first(&mut self) -> Result<bool> {
        if self.job.answer != Answer::Ask {
            return Ok(false);
        }
        // The file with the groups is not a document: alone it proves nothing.
        let total = self.rows.keys().filter(|key| !is_groups(key)).count();
        let here_empty = self
            .here
            .files
            .values()
            .all(|file| file.class == FileClass::Groups);
        let there_empty = self
            .there
            .files
            .values()
            .all(|file| file.class == FileClass::Groups);
        let question = if self.belongs_to_other_device()? {
            Question::OtherDevice
        } else if total > 0 && there_empty {
            Question::EmptyThere
        } else if total > 0 && here_empty && self.job.place.mode == Mode::Sync {
            Question::EmptyHere
        } else {
            return Ok(false);
        };
        let syncing = self.job.place.mode == Mode::Sync;
        self.summary.outcome = Outcome::Decision(Decision {
            question,
            here: if syncing && question == Question::EmptyThere {
                total
            } else {
                0
            },
            there: if question == Question::EmptyHere {
                total
            } else {
                0
            },
            total,
        });
        Ok(true)
    }

    fn belongs_to_other_device(&mut self) -> Result<bool> {
        let marker = RelPath::root().join(MARKER)?;
        let Some(note) = self
            .job
            .remote
            .read_small(&marker)?
            .and_then(|bytes| serde_json::from_slice::<Marker>(&bytes).ok())
        else {
            return Ok(false);
        };
        if note.device == self.job.manifest.device()? {
            return Ok(false);
        }
        // Any number of devices may sync with one folder.
        Ok(note.mode == Mode::Backup || self.job.place.mode == Mode::Backup)
    }

    /// Leave a note saying who uses the folder.
    fn claim(&mut self) -> Result<()> {
        let marker = RelPath::root().join(MARKER)?;
        let note = Marker {
            app: "Deltos Slate".into(),
            device: self.job.manifest.device()?,
            mode: self.job.place.mode,
        };
        let current = self
            .job
            .remote
            .read_small(&marker)?
            .and_then(|bytes| serde_json::from_slice::<Marker>(&bytes).ok());
        let fits = current.is_some_and(|current| {
            current == note || (current.mode == Mode::Sync && note.mode == Mode::Sync)
        });
        if fits {
            return Ok(());
        }
        let bytes = serde_json::to_vec_pretty(&note)
            .map_err(|_| PlaceError::Invalid("The place could not be prepared.".into()))?;
        self.job.remote.write_small(&marker, &bytes)
    }

    fn keys(&self, wanted: impl Fn(FileClass) -> bool) -> Vec<String> {
        let here = self
            .here
            .files
            .iter()
            .filter(|(_, file)| wanted(file.class))
            .map(|(key, _)| key);
        let there = self
            .there
            .files
            .iter()
            .filter(|(_, file)| wanted(file.class))
            .map(|(key, _)| key);
        here.chain(there)
            .collect::<HashSet<_>>()
            .into_iter()
            .cloned()
            .collect()
    }

    fn settle_all(&mut self, keys: &[String]) -> Result<()> {
        self.total += keys.len();
        for key in keys {
            self.job.remote.check_cancel()?;
            self.report(Phase::Copying);
            let result = self.settle(key);
            self.note(key, result)?;
            self.done += 1;
        }
        self.report(Phase::Copying);
        Ok(())
    }

    /// One file's problem is noted; a problem of the connection ends the run.
    fn note(&mut self, key: &str, result: Result<()>) -> Result<()> {
        match result {
            Err(error) if !error.ends_run() => {
                let shown = self
                    .here
                    .files
                    .get(key)
                    .map(|file| file.path.to_string())
                    .or_else(|| self.there.files.get(key).map(|file| file.path.to_string()))
                    .unwrap_or_else(|| key.to_owned());
                self.summary.skip(&shown, error);
                Ok(())
            }
            other => other,
        }
    }

    fn settle(&mut self, key: &str) -> Result<()> {
        if self.here.is_unknown(key) || self.there.is_unknown(key) {
            return Ok(());
        }
        let ours = self.here.files.get(key).cloned();
        let theirs = self.there.files.get(key).cloned();
        let row = self.rows.get(key).cloned();
        let there = match (&theirs, &row) {
            (None, _) => There::Missing,
            (Some(file), Some(row))
                if file.meta.size == row.remote_size && file.meta.token == row.token =>
            {
                There::Same
            }
            _ => There::Changed,
        };
        let here = match &ours {
            None => Here::Missing,
            Some(file) => self.compare(key, file, row.as_ref())?,
        };
        if self.job.place.mode == Mode::Backup {
            let Some(ours) = ours else {
                return Ok(());
            };
            return match (here, there) {
                (Here::Same, There::Same) => Ok(()),
                (Here::Changed(now), _) => self.back_up(key, &ours, &now, theirs.as_ref(), there),
                _ => {
                    let now = self.snapshot(&ours)?;
                    self.back_up(key, &ours, &now, theirs.as_ref(), there)
                }
            };
        }
        let groups = [
            &ours.as_ref().map(|file| file.class),
            &theirs.as_ref().map(|file| file.class),
        ]
        .contains(&&Some(FileClass::Groups));
        match (here, there, ours, theirs) {
            (Here::Same, There::Same, ..) => Ok(()),
            (Here::Same, There::Missing, Some(ours), _) if groups => {
                let now = self.snapshot(&ours)?;
                self.send(key, &ours, &now, None)
            }
            (Here::Missing, There::Same, _, Some(theirs)) if groups => {
                self.fetch(key, None, &theirs)
            }
            (Here::Changed(now), There::Changed, Some(ours), Some(theirs)) if groups => {
                self.merge_groups(key, &ours, &now, &theirs)
            }
            (Here::Changed(now), There::Same | There::Missing, Some(ours), theirs) => {
                self.send(key, &ours, &now, theirs.as_ref())
            }
            (Here::Same, There::Missing, ..) => {
                self.delete_here.push(key.to_owned());
                Ok(())
            }
            (Here::Missing, There::Same, ..) => {
                self.delete_there.push(key.to_owned());
                Ok(())
            }
            (Here::Missing | Here::Same, There::Changed, ours, Some(theirs)) => {
                self.fetch(key, ours.as_ref(), &theirs)
            }
            (Here::Changed(now), There::Changed, Some(ours), Some(theirs)) => {
                self.keep_both(key, &ours, &now, &theirs)
            }
            _ => Ok(()),
        }
    }

    fn compare(&mut self, key: &str, file: &LocalFile, row: Option<&Row>) -> Result<Here> {
        if row.is_some_and(|row| row.size == file.size && row.modified == file.modified) {
            return Ok(Here::Same);
        }
        if file.online_only {
            return Err(PlaceError::Invalid(
                "It is not on this device but only in your cloud storage. Open it once to include it."
                    .into(),
            ));
        }
        let now = self.snapshot(file)?;
        match row {
            Some(row) if row.sha == now.sha => {
                let row = Row {
                    size: now.size,
                    modified: settled(now.modified),
                    ..row.clone()
                };
                self.store_row(key, row)?;
                Ok(Here::Same)
            }
            _ => Ok(Here::Changed(now)),
        }
    }

    fn snapshot(&self, file: &LocalFile) -> Result<Snapshot> {
        if file.size > MAX_FILE_BYTES {
            return Err(PlaceError::TooLarge);
        }
        let path = file.path.on_disk(&self.job.root);
        let mut open = fs::File::open(&path).map_err(local)?;
        let before = open.metadata().map_err(local)?;
        let mut hashing = Hashing::new(std::io::sink());
        std::io::copy(&mut (&mut open).take(MAX_FILE_BYTES + 1), &mut hashing).map_err(local)?;
        let after = fs::symlink_metadata(&path).map_err(local)?;
        if before.len() != after.len() || modified_of(&before) != modified_of(&after) {
            return Err(PlaceError::ChangedMeanwhile);
        }
        Ok(Snapshot {
            size: after.len(),
            modified: modified_of(&after),
            sha: hashing.finish().1,
        })
    }

    fn store_row(&mut self, key: &str, row: Row) -> Result<()> {
        self.job.manifest.record(self.id(), key, &row)?;
        self.rows.insert(key.to_owned(), row);
        Ok(())
    }

    fn record(
        &mut self,
        key: &str,
        ours: &RelPath,
        now: &Snapshot,
        theirs: &RelPath,
        meta: &Meta,
    ) -> Result<()> {
        self.store_row(
            key,
            Row {
                path: ours.to_string(),
                size: now.size,
                modified: settled(now.modified),
                sha: now.sha.clone(),
                remote_path: theirs.to_string(),
                remote_size: meta.size,
                token: meta.token.clone(),
            },
        )
    }

    /// Someone else changed the copy at the place, or it was there before us.
    fn back_up(
        &mut self,
        key: &str,
        ours: &LocalFile,
        now: &Snapshot,
        theirs: Option<&RemoteFile>,
        there: There,
    ) -> Result<()> {
        if there == There::Changed
            && let Some(theirs) = theirs
            && theirs.meta.size == now.size
            && self.download(theirs, || Ok(std::io::sink()))?.1 == now.sha
        {
            return self.record(key, &ours.path, now, &theirs.path, &theirs.meta);
        }
        self.send(key, ours, now, theirs)
    }

    fn send(
        &mut self,
        key: &str,
        ours: &LocalFile,
        now: &Snapshot,
        theirs: Option<&RemoteFile>,
    ) -> Result<()> {
        let target = theirs.map_or(&ours.path, |file| &file.path);
        let expect = theirs.map_or(Expect::Nothing, |file| Expect::Exactly(&file.meta));
        // Its own second: one run may take hours.
        let stamp = Stamp::at(now_secs(), self.job.utc_offset_minutes);
        let aside = version_path(target, &stamp)?;
        let source = ours.path.on_disk(&self.job.root);
        let meta = self
            .job
            .remote
            .upload(target, now.size, &expect, &aside, || {
                let file = fs::File::open(&source).map_err(local)?;
                let metadata = file.metadata().map_err(local)?;
                if metadata.len() != now.size || modified_of(&metadata) != now.modified {
                    return Err(PlaceError::ChangedMeanwhile);
                }
                Ok(Box::new(Verified {
                    file,
                    hasher: Sha256::new(),
                    left: now.size,
                    sha: now.sha.clone(),
                }) as Upload)
            })?;
        if theirs.is_none() {
            self.arrived.insert(now.sha.clone());
        }
        self.record(key, &ours.path, now, target, &meta)?;
        self.summary.sent += 1;
        Ok(())
    }

    /// The content of a remote file and its hash, sure to be what was listed.
    fn download<W: Write>(
        &mut self,
        theirs: &RemoteFile,
        mut open: impl FnMut() -> Result<W>,
    ) -> Result<(W, String)> {
        let content = self
            .job
            .remote
            .download(&theirs.path, theirs.meta.size, || Ok(Hashing::new(open()?)))?;
        if self.job.remote.stat(&theirs.path)?.as_ref() != Some(&theirs.meta) {
            return Err(PlaceError::ChangedMeanwhile);
        }
        Ok(content.finish())
    }

    fn download_beside(
        &mut self,
        target: &RelPath,
        theirs: &RemoteFile,
    ) -> Result<(NamedTempFile, String)> {
        let folder = local_folder(&self.job.root, &target.parent())?;
        self.download(theirs, || temporary_in(&folder))
    }

    fn fetch(&mut self, key: &str, ours: Option<&LocalFile>, theirs: &RemoteFile) -> Result<()> {
        let target = ours.map_or(&theirs.path, |file| &file.path).clone();
        // Before downloading: a document being edited may be open for hours.
        if self
            .job
            .host
            .is_being_edited(&target.on_disk(&self.job.root))
        {
            return Err(busy());
        }
        let (content, sha) = self.download_beside(&target, theirs)?;
        if let Some(ours) = ours
            && self.rows.get(key).is_some_and(|row| row.sha == sha)
        {
            // Only touched at the place.
            let now = Snapshot {
                size: ours.size,
                modified: ours.modified,
                sha,
            };
            return self.record(key, &target, &now, &theirs.path, &theirs.meta);
        }
        let now = self.put_here(&target, content, sha, ours)?;
        if ours.is_none() {
            self.arrived.insert(now.sha.clone());
        }
        self.adopt(key, &target, theirs.class, &now);
        self.record(key, &target, &now, &theirs.path, &theirs.meta)?;
        self.summary.fetched += 1;
        Ok(())
    }

    /// The file is part of this side from now on.
    fn adopt(&mut self, key: &str, path: &RelPath, class: FileClass, now: &Snapshot) {
        self.here.files.insert(
            key.to_owned(),
            LocalFile {
                path: path.clone(),
                class,
                size: now.size,
                modified: now.modified,
                online_only: false,
            },
        );
    }

    /// Move finished content into place, unless the file there is not the one
    /// that was looked at, or is being edited.
    fn put_here(
        &self,
        target: &RelPath,
        content: NamedTempFile,
        sha: String,
        ours: Option<&LocalFile>,
    ) -> Result<Snapshot> {
        let path = target.on_disk(&self.job.root);
        content.as_file().sync_all().map_err(local)?;
        let _locks = self.job.host.lock(&path);
        if self.job.host.is_being_edited(&path) {
            return Err(busy());
        }
        match (fs::symlink_metadata(&path), ours) {
            (Err(error), None) if error.kind() == std::io::ErrorKind::NotFound => {}
            (Ok(metadata), Some(ours)) if is_unchanged(&metadata, ours) => {
                // The groups are ours to rewrite, everything else is kept first.
                if ours.class == FileClass::Groups || self.job.host.keep_version(&path) {
                    crate::store::commit_temp_file(content, &path)
                        .map_err(|error| PlaceError::Local(error.to_string()))?;
                    return here_now(&path, sha);
                }
                // Interrupted right here, the next run fetches it again.
                self.job.host.move_to_trash(&self.job.root, &path)?;
            }
            _ => return Err(PlaceError::ChangedMeanwhile),
        }
        content
            .persist_noclobber(&path)
            .map_err(|error| match error.error.kind() {
                std::io::ErrorKind::AlreadyExists => PlaceError::ChangedMeanwhile,
                _ => local(error.error),
            })?;
        here_now(&path, sha)
    }

    fn keep_both(
        &mut self,
        key: &str,
        ours: &LocalFile,
        now: &Snapshot,
        theirs: &RemoteFile,
    ) -> Result<()> {
        let (content, sha) = self.download_beside(&ours.path, theirs)?;
        if sha == now.sha {
            return self.record(key, &ours.path, now, &theirs.path, &theirs.meta);
        }
        let copy = self.save_copy(&ours.path, theirs.class, content, &sha)?;
        // The copy goes to the place as well, so every device has both.
        let copy_key = copy.path.key();
        if !self.there.files.contains_key(&copy_key) {
            let snapshot = self.snapshot(&copy)?;
            let result = self.send(&copy_key, &copy, &snapshot, None);
            self.note(&copy_key, result)?;
        }
        self.send(key, ours, now, Some(theirs))
    }

    /// Both sides get every group of either. If that is impossible, neither file
    /// is touched.
    fn merge_groups(
        &mut self,
        key: &str,
        ours: &LocalFile,
        now: &Snapshot,
        theirs: &RemoteFile,
    ) -> Result<()> {
        let (their_bytes, their_sha) = self.download(theirs, || Ok(Vec::new()))?;
        if their_sha == now.sha {
            return self.record(key, &ours.path, now, &theirs.path, &theirs.meta);
        }
        let path = ours.path.on_disk(&self.job.root);
        let our_bytes = fs::read(&path).map_err(local)?;
        let merged = crate::library_groups::merge(&our_bytes, &their_bytes).map_err(|_| {
            PlaceError::Invalid(
                "Your groups were changed on both sides and could not be combined. Both files were left as they are."
                    .into(),
            )
        })?;
        let sha = hex(&Sha256::digest(&merged));
        let (file, now) = if sha == now.sha {
            (ours.clone(), now.clone())
        } else {
            let mut content = temporary_in(&local_folder(&self.job.root, &ours.path.parent())?)?;
            content.write_all(&merged).map_err(local)?;
            let now = self.put_here(&ours.path, content, sha, Some(ours))?;
            self.adopt(key, &ours.path, FileClass::Groups, &now);
            (self.here.files[key].clone(), now)
        };
        if now.sha == their_sha {
            return self.record(key, &file.path, &now, &theirs.path, &theirs.meta);
        }
        self.send(key, &file, &now, Some(theirs))
    }

    /// "name (from <place> 2026-12-25).ext", next to the file here.
    fn save_copy(
        &mut self,
        path: &RelPath,
        class: FileClass,
        content: NamedTempFile,
        sha: &str,
    ) -> Result<LocalFile> {
        let from = format!(
            " (from {} {}",
            name_for_files(&self.job.place.name),
            self.stamp.day
        );
        content.as_file().sync_all().map_err(local)?;
        let mut content = content;
        for attempt in 1..1000 {
            let number = if attempt == 1 {
                String::new()
            } else {
                format!(" {attempt}")
            };
            let candidate = with_suffix(path, &format!("{from}{number})"))?;
            let target = candidate.on_disk(&self.job.root);
            content = match content.persist_noclobber(&target) {
                Ok(_) => {
                    let now = here_now(&target, sha.to_owned())?;
                    self.adopt(&candidate.key(), &candidate, class, &now);
                    if self.summary.conflicts.len() < MAX_CONFLICTS_SHOWN {
                        self.summary.conflicts.push(candidate.to_string());
                    }
                    return Ok(self.here.files[&candidate.key()].clone());
                }
                Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                    // Saved by a run that was interrupted afterwards.
                    if let Some(existing) = self.here.files.get(&candidate.key()).cloned()
                        && self.snapshot(&existing)?.sha == sha
                    {
                        return Ok(existing);
                    }
                    error.file
                }
                Err(error) => return Err(local(error.error)),
            };
        }
        Err(PlaceError::Invalid("There are too many copies.".into()))
    }

    /// Keys of the media the documents on this device use.
    fn used_media(&mut self) -> Result<HashSet<String>> {
        let known = self.job.manifest.media(self.id())?;
        let documents: Vec<(String, LocalFile)> = self
            .here
            .files
            .iter()
            .filter(|(_, file)| {
                file.class == FileClass::Document
                    && !file.online_only
                    && file.size <= MAX_SEARCHED_BYTES
                    && crate::security::is_markdown(Path::new(file.path.name()))
            })
            .map(|(key, file)| (key.clone(), file.clone()))
            .collect();
        let mut used = HashSet::new();
        for (key, file) in documents {
            if let Some(media) = known.get(&key) {
                used.extend(media.iter().cloned());
                continue;
            }
            self.job.remote.check_cancel()?;
            let path = file.path.on_disk(&self.job.root);
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let source = crate::source_format::decode_bytes(&bytes, &path).map_or_else(
                |_| String::from_utf8_lossy(&bytes).into_owned(),
                |(source, ..)| source,
            );
            let media = media_of(&file.path, &source);
            if self.rows.contains_key(&key) {
                self.job.manifest.set_media(self.id(), &key, &media)?;
            }
            used.extend(media);
        }
        Ok(used)
    }

    /// Gone on both sides.
    fn forget_gone(&mut self) -> Result<()> {
        if self.job.place.mode == Mode::Backup {
            return Ok(());
        }
        let gone: Vec<String> = self
            .rows
            .keys()
            .filter(|key| {
                !self.here.files.contains_key(*key)
                    && !self.there.files.contains_key(*key)
                    && !self.here.is_unknown(key)
                    && !self.there.is_unknown(key)
            })
            .cloned()
            .collect();
        for key in gone {
            self.job.manifest.forget(self.id(), &key)?;
            self.rows.remove(&key);
        }
        Ok(())
    }

    fn delete(&mut self) -> Result<()> {
        let count = |keys: &[String]| {
            keys.iter()
                .filter(|key| {
                    self.rows
                        .get(*key)
                        .is_none_or(|row| !self.arrived.contains(&row.sha))
                })
                .count()
        };
        let (here, there) = (count(&self.delete_here), count(&self.delete_there));
        let total = self.rows.len();
        let many = |count: usize| count > MANY && count * 4 > total;
        if self.job.answer == Answer::Ask && (many(here) || many(there) || many(here + there)) {
            self.summary.outcome = Outcome::Decision(Decision {
                question: Question::ManyDeletions,
                here,
                there,
                total,
            });
            return Ok(());
        }
        let bring_back = self.job.answer == Answer::BringBack;
        for key in std::mem::take(&mut self.delete_here) {
            self.job.remote.check_cancel()?;
            let result = if bring_back {
                self.send_again(&key)
            } else {
                self.delete_ours(&key)
            };
            self.note(&key, result)?;
        }
        for key in std::mem::take(&mut self.delete_there) {
            self.job.remote.check_cancel()?;
            let result = if bring_back {
                match self.there.files.get(&key).cloned() {
                    Some(theirs) => self.fetch(&key, None, &theirs),
                    None => Ok(()),
                }
            } else {
                self.delete_theirs(&key)
            };
            self.note(&key, result)?;
        }
        Ok(())
    }

    fn send_again(&mut self, key: &str) -> Result<()> {
        let Some(ours) = self.here.files.get(key).cloned() else {
            return Ok(());
        };
        let now = self.snapshot(&ours)?;
        self.send(key, &ours, &now, None)
    }

    fn delete_ours(&mut self, key: &str) -> Result<()> {
        let Some(ours) = self.here.files.get(key).cloned() else {
            return Ok(());
        };
        let path = ours.path.on_disk(&self.job.root);
        {
            let _locks = self.job.host.lock(&path);
            if self.job.host.is_being_edited(&path) {
                return Err(busy());
            }
            let metadata = fs::symlink_metadata(&path).map_err(local)?;
            if !is_unchanged(&metadata, &ours) {
                return Err(PlaceError::ChangedMeanwhile);
            }
            self.job.host.move_to_trash(&self.job.root, &path)?;
        }
        self.job.manifest.forget(self.id(), key)?;
        self.rows.remove(key);
        self.summary.deleted_here += 1;
        Ok(())
    }

    fn delete_theirs(&mut self, key: &str) -> Result<()> {
        let Some(theirs) = self.there.files.get(key).cloned() else {
            return Ok(());
        };
        // The documents folder may have gone away since it was looked at.
        if !self.job.root.is_dir() {
            return Err(root_missing());
        }
        self.job.remote.move_aside(
            &theirs.path,
            &theirs.meta,
            (1..1000).map(|attempt| deleted_path(&theirs.path, attempt)),
        )?;
        self.job.manifest.forget(self.id(), key)?;
        self.rows.remove(key);
        self.summary.deleted_there += 1;
        Ok(())
    }

    /// Once a day. Tidying up is never a reason for a run to fail.
    fn clear_old_versions(&mut self) {
        let result = (|| {
            if self.job.manifest.pruned(self.id())? == self.stamp.day {
                return Ok(());
            }
            let versions = RelPath::root().join(VERSIONS)?;
            if self.job.remote.stat(&versions)?.is_some() {
                for entry in self.job.remote.list(&versions)? {
                    let old = day_number(&entry.name)
                        .is_some_and(|day| self.stamp.day_number - day > KEEP_DAYS);
                    if old && entry.kind == super::backend::EntryKind::Folder {
                        self.job
                            .remote
                            .remove_versions_of(&versions.join(&entry.name)?)?;
                    }
                }
            }
            self.job.manifest.set_pruned(self.id(), &self.stamp.day)
        })();
        if let Err(error) = result {
            tauri_plugin_log::log::info!("older copies at a place were not cleared: {error}");
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Marker {
    app: String,
    device: String,
    mode: Mode,
}

fn busy() -> PlaceError {
    PlaceError::Local(
        "It is open in the app. It will be updated once your changes are saved or it is closed."
            .into(),
    )
}

/// A file written this very moment could change again without its time
/// changing. Have it read again next time.
fn settled(modified: i64) -> i64 {
    let now = i64::try_from(now_secs()).unwrap_or(i64::MAX);
    if modified / 1_000_000_000 + 3 > now {
        -1
    } else {
        modified
    }
}

fn is_unchanged(metadata: &fs::Metadata, file: &LocalFile) -> bool {
    metadata.is_file() && metadata.len() == file.size && modified_of(metadata) == file.modified
}

fn here_now(path: &Path, sha: String) -> Result<Snapshot> {
    let metadata = fs::symlink_metadata(path).map_err(local)?;
    Ok(Snapshot {
        size: metadata.len(),
        modified: modified_of(&metadata),
        sha,
    })
}

/// The folder below `root`, created if needed, and really below it.
fn local_folder(root: &Path, folder: &RelPath) -> Result<PathBuf> {
    // Not `create_dir_all` from the top: a documents folder on a disk that was
    // unplugged must not be made anew.
    if !root.is_dir() {
        return Err(root_missing());
    }
    let mut current = root.to_path_buf();
    for part in folder.parts() {
        current.push(part);
        match fs::create_dir(&current) {
            Ok(()) => {}
            Err(_) if fs::symlink_metadata(&current).is_ok_and(|found| found.is_dir()) => {}
            Err(error) => return Err(local(error)),
        }
    }
    let real = current.canonicalize().map_err(local)?;
    if !real.starts_with(root.canonicalize().map_err(local)?) {
        return Err(PlaceError::Invalid(
            "The folder leads outside your documents.".into(),
        ));
    }
    Ok(current)
}

fn temporary_in(folder: &Path) -> Result<NamedTempFile> {
    tempfile::Builder::new()
        .prefix(&format!("{TEMP_PREFIX}{}-", now_secs()))
        .tempfile_in(folder)
        .map_err(local)
}

/// Fetch everything at the place into the new folder `target`.
pub(crate) fn restore(
    remote: &mut Remote,
    target: &Path,
    progress: &mut dyn FnMut(Progress),
) -> Summary {
    let mut summary = Summary::default();
    let result = (|| {
        let mut report = |phase, done, total| progress(Progress { phase, done, total });
        let there = scan_remote(remote, |found| report(Phase::Looking, found, 0))?;
        for item in &there.skipped {
            summary.skip(&item.path, &item.reason);
        }
        if there.files.is_empty() {
            return Err(PlaceError::NotFound(
                "There are no documents at this place yet.".into(),
            ));
        }
        let mut files: Vec<_> = there.files.into_values().collect();
        files.sort_by(|left, right| left.path.cmp(&right.path));
        fs::create_dir(target).map_err(local)?;
        let total = files.len();
        for (done, file) in files.iter().enumerate() {
            report(Phase::Copying, done, total);
            let result = local_folder(target, &file.path.parent()).and_then(|folder| {
                let content =
                    remote.download(&file.path, file.meta.size, || temporary_in(&folder))?;
                content
                    .persist_noclobber(file.path.on_disk(target))
                    .map(|_| ())
                    .map_err(|error| local(error.error))
            });
            match result {
                Ok(()) => summary.fetched += 1,
                Err(error) if error.ends_run() => return Err(error),
                Err(error) => summary.skip(file.path.as_str(), error),
            }
        }
        report(Phase::Copying, total, total);
        Ok(())
    })();
    if let Err(error) = result {
        summary.fail(&error);
    }
    summary.finished_at = now_secs() * 1000;
    summary
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn dates_are_the_users_own() {
        let stamp = Stamp::at(1_798_243_199, 0);
        assert_eq!(stamp.day, "2026-12-25");
        assert_eq!(stamp.time, "23.59.59");
        assert_eq!(Stamp::at(1_798_243_199, 60).day, "2026-12-26");
        for day in [-1, 0, 58, 59, 60, 11_016, 19_782, 20_812] {
            let (year, month, date) = civil(day);
            assert_eq!(
                day_number(&format!("{year:04}-{month:02}-{date:02}")),
                Some(day)
            );
        }
        for other in [
            "2026-13-01",
            "notes",
            "2026-1-1",
            "2026-12-25x",
            "ab-cd-efgh",
        ] {
            assert_eq!(day_number(other), None, "{other}");
        }
    }

    #[test]
    fn names_for_older_and_other_copies() {
        let path = RelPath::parse("Notes/a.b.md").unwrap();
        let stamp = Stamp::at(1_798_243_199, 0);
        assert_eq!(
            version_path(&path, &stamp).unwrap().as_str(),
            ".deltos-versions/2026-12-25/Notes/a.b (23.59.59).md"
        );
        let long = RelPath::parse(&format!("{}/{}.md", "d/".repeat(29) + "d", "ü".repeat(110)));
        let kept = version_path(&long.unwrap(), &stamp).unwrap();
        assert!(kept.as_str().ends_with(".md"));
        assert_eq!(name_for_files("My: NAS/2 "), "My NAS2");
        assert_eq!(name_for_files("///"), "backup");
    }
}
