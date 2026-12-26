//! ./src-tauri/src/places/manifest.rs
//! The places and, per place, what both sides looked like after the last run.
//!
//! Every copied file is recorded at once, so a run that was interrupted goes on
//! where it stopped. No secret is ever stored here.

use super::{Place, PlaceError, Result};
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

pub(crate) struct Manifest {
    db: Connection,
}

/// One file both sides had in the same state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Row {
    /// Spelled as on this device.
    pub path: String,
    pub size: u64,
    /// Nanoseconds; -1 when the file has to be read again to be sure.
    pub modified: i64,
    pub sha: String,
    /// Spelled as at the place.
    pub remote_path: String,
    pub remote_size: u64,
    pub token: String,
}

fn failed(error: rusqlite::Error) -> PlaceError {
    if matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DiskFull)
    ) {
        return PlaceError::Local("There is no space left on this device.".into());
    }
    PlaceError::Local(format!("The backup records could not be used: {error}"))
}

fn as_db(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn from_db(value: i64) -> u64 {
    u64::try_from(value).unwrap_or_default()
}

impl Manifest {
    pub(crate) fn open(path: &Path) -> Result<Self> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).map_err(super::local)?;
        }
        let db = Connection::open(path).map_err(failed)?;
        db.busy_timeout(Duration::from_secs(15)).map_err(failed)?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS places (
                id TEXT PRIMARY KEY,
                place TEXT NOT NULL,
                result TEXT,
                pruned TEXT NOT NULL DEFAULT ''
             );
             CREATE TABLE IF NOT EXISTS files (
                place TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
                key TEXT NOT NULL,
                path TEXT NOT NULL,
                size INTEGER NOT NULL,
                modified INTEGER NOT NULL,
                sha TEXT NOT NULL,
                remote_path TEXT NOT NULL,
                remote_size INTEGER NOT NULL,
                token TEXT NOT NULL,
                media TEXT,
                PRIMARY KEY (place, key)
             ) WITHOUT ROWID;",
        )
        .map_err(failed)?;
        Ok(Self { db })
    }

    pub(crate) fn meta(&self, name: &str) -> Result<Option<String>> {
        self.db
            .query_row("SELECT value FROM meta WHERE name = ?1", [name], |row| {
                row.get(0)
            })
            .optional()
            .map_err(failed)
    }

    pub(crate) fn set_meta(&self, name: &str, value: &str) -> Result<()> {
        self.db
            .execute(
                "INSERT INTO meta (name, value) VALUES (?1, ?2)
                 ON CONFLICT(name) DO UPDATE SET value = ?2",
                [name, value],
            )
            .map(|_| ())
            .map_err(failed)
    }

    /// A random id of this installation, for the note left at a backup.
    pub(crate) fn device(&self) -> Result<String> {
        if let Some(id) = self.meta("device")? {
            return Ok(id);
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.set_meta("device", &id)?;
        Ok(id)
    }

    /// Every place with the result of its last run (JSON), oldest first.
    pub(crate) fn places(&self) -> Result<Vec<(Place, Option<String>)>> {
        let mut statement = self
            .db
            .prepare("SELECT place, result FROM places ORDER BY rowid")
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(failed)?;
        let mut places = Vec::new();
        for row in rows {
            let (place, result) = row.map_err(failed)?;
            // One written by a newer version may not be readable; keep the rest.
            if let Ok(place) = serde_json::from_str(&place) {
                places.push((place, result));
            }
        }
        Ok(places)
    }

    pub(crate) fn place(&self, id: &str) -> Result<Place> {
        self.places()?
            .into_iter()
            .map(|(place, _)| place)
            .find(|place| place.id == id)
            .ok_or_else(|| PlaceError::Invalid("This place was removed.".into()))
    }

    pub(crate) fn save_place(&self, place: &Place) -> Result<()> {
        let json = serde_json::to_string(place)
            .map_err(|_| PlaceError::Invalid("The place could not be saved.".into()))?;
        self.db
            .execute(
                "INSERT INTO places (id, place) VALUES (?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET place = ?2",
                [&place.id, &json],
            )
            .map(|_| ())
            .map_err(failed)
    }

    pub(crate) fn remove_place(&self, id: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM places WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(failed)
    }

    /// The folder on either side is another one now.
    pub(crate) fn forget_files(&self, place: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM files WHERE place = ?1", [place])
            .map(|_| ())
            .map_err(failed)
    }

    pub(crate) fn set_result(&self, place: &str, result: &str) -> Result<()> {
        self.db
            .execute(
                "UPDATE places SET result = ?2 WHERE id = ?1",
                [place, result],
            )
            .map(|_| ())
            .map_err(failed)
    }

    /// The day old copies were last cleared out.
    pub(crate) fn pruned(&self, place: &str) -> Result<String> {
        self.db
            .query_row("SELECT pruned FROM places WHERE id = ?1", [place], |row| {
                row.get(0)
            })
            .map_err(failed)
    }

    pub(crate) fn set_pruned(&self, place: &str, day: &str) -> Result<()> {
        self.db
            .execute("UPDATE places SET pruned = ?2 WHERE id = ?1", [place, day])
            .map(|_| ())
            .map_err(failed)
    }

    pub(crate) fn rows(&self, place: &str) -> Result<HashMap<String, Row>> {
        let mut statement = self
            .db
            .prepare_cached(
                "SELECT key, path, size, modified, sha, remote_path, remote_size, token
                 FROM files WHERE place = ?1",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([place], |row| {
                Ok((
                    row.get(0)?,
                    Row {
                        path: row.get(1)?,
                        size: from_db(row.get(2)?),
                        modified: row.get(3)?,
                        sha: row.get(4)?,
                        remote_path: row.get(5)?,
                        remote_size: from_db(row.get(6)?),
                        token: row.get(7)?,
                    },
                ))
            })
            .map_err(failed)?;
        rows.collect::<std::result::Result<_, _>>().map_err(failed)
    }

    pub(crate) fn record(&self, place: &str, key: &str, row: &Row) -> Result<()> {
        self.db
            .prepare_cached(
                "INSERT INTO files
                    (place, key, path, size, modified, sha, remote_path, remote_size, token)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(place, key) DO UPDATE SET
                    path = ?3, size = ?4, modified = ?5,
                    media = CASE WHEN sha = ?6 THEN media END, sha = ?6,
                    remote_path = ?7, remote_size = ?8, token = ?9",
            )
            .and_then(|mut statement| {
                statement.execute(params![
                    place,
                    key,
                    row.path,
                    as_db(row.size),
                    row.modified,
                    row.sha,
                    row.remote_path,
                    as_db(row.remote_size),
                    row.token
                ])
            })
            .map(|_| ())
            .map_err(failed)
    }

    pub(crate) fn forget(&self, place: &str, key: &str) -> Result<()> {
        self.db
            .prepare_cached("DELETE FROM files WHERE place = ?1 AND key = ?2")
            .and_then(|mut statement| statement.execute([place, key]))
            .map(|_| ())
            .map_err(failed)
    }

    /// The media keys each unchanged document was found to use.
    pub(crate) fn media(&self, place: &str) -> Result<HashMap<String, Vec<String>>> {
        let mut statement = self
            .db
            .prepare_cached("SELECT key, media FROM files WHERE place = ?1 AND media IS NOT NULL")
            .map_err(failed)?;
        let rows = statement
            .query_map([place], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        let mut media = HashMap::new();
        for row in rows {
            let (key, list) = row.map_err(failed)?;
            media.insert(
                key,
                list.split('\n')
                    .filter(|item| !item.is_empty())
                    .map(str::to_owned)
                    .collect(),
            );
        }
        Ok(media)
    }

    pub(crate) fn set_media(&self, place: &str, key: &str, media: &[String]) -> Result<()> {
        self.db
            .prepare_cached("UPDATE files SET media = ?3 WHERE place = ?1 AND key = ?2")
            .and_then(|mut statement| statement.execute([place, key, &media.join("\n")]))
            .map(|_| ())
            .map_err(failed)
    }
}
