//! Per-document reading state, owned by Rust.
//!
//! The reader remembers where each document was left (an anchor to the nearest
//! heading plus a block offset, so it survives re-render, resize and rotation)
//! and which heading sections were folded in the rendered view. Folding is a
//! view preference: it never touches the Markdown source.
//!
//! The state lives in its own file inside the app-data directory as a bounded
//! most-recently-used list keyed by the document's normalised path. The
//! webview can read and replace one entry at a time; every value is
//! re-validated here (lengths, finite numbers, control characters), the list
//! is capped by entry count and serialised size, and a corrupt or oversized
//! file simply starts a fresh list instead of failing the app.

use crate::store::{CommandError, run_blocking};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const STATE_FILE: &str = "reading-state.json";
const SCHEMA_VERSION: u32 = 1;
const MAX_ENTRIES: usize = 200;
const MAX_FILE_BYTES: usize = 192 * 1024;
const MAX_KEY_BYTES: usize = 1024;
const MAX_ANCHOR_BYTES: usize = 200;
const MAX_FOLDED: usize = 64;
const MAX_BLOCK_INDEX: u32 = 1_000_000;

/// Where the reader was: the nearest heading at or above the viewport top,
/// how many top-level blocks past it, and how far into that block (0..=1).
/// `fraction` is the whole-document fallback when the heading no longer exists.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadingPosition {
    pub heading: Option<String>,
    pub block: u32,
    pub ratio: f64,
    pub fraction: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadingEntry {
    pub key: String,
    pub position: Option<ReadingPosition>,
    pub folded: Vec<String>,
    /// Unix seconds of the last time the document was opened (0 = never).
    pub opened: u64,
}

/// Managed state: the lazily loaded list behind one lock.
#[derive(Default)]
pub struct ReadingStateStore {
    inner: Mutex<Option<Vec<ReadingEntry>>>,
}

#[derive(Serialize, Deserialize)]
struct Persisted {
    version: u32,
    entries: Vec<ReadingEntry>,
}

fn invalid(message: &str) -> CommandError {
    CommandError::Invalid(message.to_owned())
}

fn state_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::Io(error.to_string()))?
        .join(STATE_FILE))
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// One stable key per file: forward slashes, and case-folded on the file
/// systems that ignore case, so `C:\Notes\A.md` and `c:/notes/a.md` match.
pub(crate) fn normalize_key(raw: &str) -> Result<String, CommandError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_KEY_BYTES || trimmed.chars().any(char::is_control)
    {
        return Err(invalid(
            "document key is empty, too long or has control characters",
        ));
    }
    let slashed = trimmed.replace('\\', "/");
    Ok(if cfg!(any(windows, target_os = "macos")) {
        slashed.to_lowercase()
    } else {
        slashed
    })
}

fn clean_anchor(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()
        && trimmed.len() <= MAX_ANCHOR_BYTES
        && !trimmed.chars().any(char::is_control))
    .then(|| trimmed.to_owned())
}

fn clean_unit(value: f64) -> f64 {
    if value.is_finite() {
        // Round to 4 places: plenty for a scroll position, small on disk.
        (value.clamp(0.0, 1.0) * 10_000.0).round() / 10_000.0
    } else {
        0.0
    }
}

/// Rebuild a position from validated parts only.
pub(crate) fn clean_position(position: &ReadingPosition) -> ReadingPosition {
    ReadingPosition {
        heading: position.heading.as_deref().and_then(clean_anchor),
        block: position.block.min(MAX_BLOCK_INDEX),
        ratio: clean_unit(position.ratio),
        fraction: clean_unit(position.fraction),
    }
}

/// Bounded, de-duplicated, order-preserving folded-heading list.
pub(crate) fn clean_folded(folded: &[String]) -> Vec<String> {
    let mut clean: Vec<String> = Vec::new();
    for anchor in folded.iter().filter_map(|value| clean_anchor(value)) {
        if clean.len() >= MAX_FOLDED {
            break;
        }
        if !clean.contains(&anchor) {
            clean.push(anchor);
        }
    }
    clean
}

fn is_empty(entry: &ReadingEntry) -> bool {
    entry.position.is_none() && entry.folded.is_empty() && entry.opened == 0
}

/// Most recent first; replacing a key moves it to the front.
pub(crate) fn upsert(list: &mut Vec<ReadingEntry>, entry: ReadingEntry) {
    list.retain(|existing| existing.key != entry.key);
    if !is_empty(&entry) {
        list.insert(0, entry);
    }
    list.truncate(MAX_ENTRIES);
}

fn serialized(list: &[ReadingEntry]) -> Result<Vec<u8>, CommandError> {
    serde_json::to_vec(&Persisted {
        version: SCHEMA_VERSION,
        entries: list.to_vec(),
    })
    .map_err(|error| CommandError::Message(error.to_string()))
}

/// Drop the oldest entries until the file fits its budget.
pub(crate) fn fit_budget(list: &mut Vec<ReadingEntry>) -> Result<Vec<u8>, CommandError> {
    loop {
        let bytes = serialized(list)?;
        if bytes.len() <= MAX_FILE_BYTES || list.is_empty() {
            return Ok(bytes);
        }
        list.pop();
    }
}

/// Parse and re-validate a stored file. Anything malformed yields an empty
/// list, and each entry is rebuilt through the same cleaners as live writes.
pub(crate) fn parse_state(bytes: &[u8]) -> Vec<ReadingEntry> {
    if bytes.len() > MAX_FILE_BYTES * 2 {
        return Vec::new();
    }
    let Ok(persisted) = serde_json::from_slice::<Persisted>(bytes) else {
        return Vec::new();
    };
    // Unknown (newer) versions are ignored rather than half-understood.
    if persisted.version != SCHEMA_VERSION {
        return Vec::new();
    }
    let mut list: Vec<ReadingEntry> = Vec::new();
    for raw in persisted.entries {
        let Ok(key) = normalize_key(&raw.key) else {
            continue;
        };
        if list.iter().any(|existing| existing.key == key) {
            continue;
        }
        let entry = ReadingEntry {
            key,
            position: raw.position.as_ref().map(clean_position),
            folded: clean_folded(&raw.folded),
            opened: raw.opened,
        };
        if !is_empty(&entry) && list.len() < MAX_ENTRIES {
            list.push(entry);
        }
    }
    list
}

fn load(path: &Path) -> Vec<ReadingEntry> {
    fs::read(path)
        .map(|bytes| parse_state(&bytes))
        .unwrap_or_default()
}

fn persist(path: &Path, list: &mut Vec<ReadingEntry>) -> Result<(), CommandError> {
    let bytes = fit_budget(list)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    std::io::Write::write_all(&mut temp, &bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

impl ReadingStateStore {
    fn with<T>(
        &self,
        app: &AppHandle,
        work: impl FnOnce(&mut Vec<ReadingEntry>) -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.is_none() {
            *guard = Some(load(&state_path(app)?));
        }
        work(guard.as_mut().expect("reading state was just loaded"))
    }

    fn write(
        &self,
        app: &AppHandle,
        change: impl FnOnce(&mut Vec<ReadingEntry>),
    ) -> Result<(), CommandError> {
        let path = state_path(app)?;
        self.with(app, |list| {
            let previous = list.clone();
            change(list);
            if let Err(error) = persist(&path, list) {
                // Keep memory and disk in step when the write fails.
                *list = previous;
                return Err(error);
            }
            Ok(())
        })
    }
}

/// The saved state for one document, or `None` when nothing is remembered.
#[tauri::command]
pub async fn get_reading_state(
    app: AppHandle,
    key: String,
) -> Result<Option<ReadingEntry>, CommandError> {
    run_blocking(move || {
        let key = normalize_key(&key)?;
        let store = app.state::<ReadingStateStore>();
        store.with(&app, |list| {
            Ok(list.iter().find(|entry| entry.key == key).cloned())
        })
    })
    .await
}

/// Replace one document's position and folded sections. The opened time is
/// kept; a state with nothing to remember removes the entry.
#[tauri::command]
pub async fn set_reading_state(
    app: AppHandle,
    key: String,
    position: Option<ReadingPosition>,
    folded: Vec<String>,
) -> Result<(), CommandError> {
    run_blocking(move || {
        let key = normalize_key(&key)?;
        let position = position.as_ref().map(clean_position);
        let folded = clean_folded(&folded);
        let store = app.state::<ReadingStateStore>();
        store.write(&app, |list| {
            let opened = list
                .iter()
                .find(|entry| entry.key == key)
                .map_or(0, |entry| entry.opened);
            upsert(
                list,
                ReadingEntry {
                    key,
                    position,
                    folded,
                    opened,
                },
            );
        })
    })
    .await
}

/// Record that a document was just opened (for "last opened" in the library).
#[tauri::command]
pub async fn touch_reading_state(app: AppHandle, key: String) -> Result<(), CommandError> {
    run_blocking(move || {
        let key = normalize_key(&key)?;
        let store = app.state::<ReadingStateStore>();
        store.write(&app, |list| {
            let mut entry = list
                .iter()
                .find(|entry| entry.key == key)
                .cloned()
                .unwrap_or_else(|| ReadingEntry {
                    key,
                    ..ReadingEntry::default()
                });
            entry.opened = now_seconds();
            upsert(list, entry);
        })
    })
    .await
}

/// Last-opened seconds for several documents at once (0 = unknown).
#[tauri::command]
pub async fn get_opened_times(app: AppHandle, keys: Vec<String>) -> Result<Vec<u64>, CommandError> {
    run_blocking(move || {
        let store = app.state::<ReadingStateStore>();
        store.with(&app, |list| {
            Ok(keys
                .iter()
                .take(MAX_ENTRIES)
                .map(|raw| {
                    normalize_key(raw).ok().map_or(0, |key| {
                        list.iter()
                            .find(|entry| entry.key == key)
                            .map_or(0, |entry| entry.opened)
                    })
                })
                .collect())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(key: &str, heading: &str) -> ReadingEntry {
        ReadingEntry {
            key: key.to_owned(),
            position: Some(ReadingPosition {
                heading: Some(heading.to_owned()),
                block: 2,
                ratio: 0.5,
                fraction: 0.25,
            }),
            folded: Vec::new(),
            opened: 0,
        }
    }

    #[test]
    fn keys_are_normalised_and_bounded() {
        let a = normalize_key("C:\\Notes\\Read Me.md").unwrap();
        let b = normalize_key("  C:/Notes/Read Me.md ").unwrap();
        assert_eq!(a, b);
        assert!(!a.contains('\\'));
        assert!(normalize_key("").is_err());
        assert!(normalize_key("   ").is_err());
        assert!(normalize_key("a\nb").is_err());
        assert!(normalize_key(&"x".repeat(MAX_KEY_BYTES + 1)).is_err());
        if cfg!(any(windows, target_os = "macos")) {
            assert_eq!(normalize_key("D:/A.MD").unwrap(), "d:/a.md");
        }
    }

    #[test]
    fn positions_are_clamped_and_non_finite_values_are_zeroed() {
        let clean = clean_position(&ReadingPosition {
            heading: Some("  intro  ".into()),
            block: u32::MAX,
            ratio: 9.0,
            fraction: f64::NAN,
        });
        assert_eq!(clean.heading.as_deref(), Some("intro"));
        assert_eq!(clean.block, MAX_BLOCK_INDEX);
        assert!((clean.ratio - 1.0).abs() < f64::EPSILON);
        assert!(clean.fraction.abs() < f64::EPSILON);
        let junk = clean_position(&ReadingPosition {
            heading: Some("bad\u{0}anchor".into()),
            ..ReadingPosition::default()
        });
        assert!(junk.heading.is_none());
        let long = clean_position(&ReadingPosition {
            heading: Some("h".repeat(MAX_ANCHOR_BYTES + 1)),
            ..ReadingPosition::default()
        });
        assert!(long.heading.is_none());
    }

    #[test]
    fn folded_sections_are_deduplicated_and_capped() {
        let many: Vec<String> = (0..MAX_FOLDED + 20).map(|i| format!("h-{i}")).collect();
        assert_eq!(clean_folded(&many).len(), MAX_FOLDED);
        let dupes = vec![
            "a".to_owned(),
            "b".to_owned(),
            "a".to_owned(),
            "  ".to_owned(),
        ];
        assert_eq!(clean_folded(&dupes), vec!["a".to_owned(), "b".to_owned()]);
    }

    #[test]
    fn upsert_is_a_bounded_lru_and_empty_entries_vanish() {
        let mut list = Vec::new();
        for index in 0..(MAX_ENTRIES + 5) {
            upsert(&mut list, entry(&format!("/d/{index}.md"), "intro"));
        }
        assert_eq!(list.len(), MAX_ENTRIES);
        assert_eq!(list[0].key, format!("/d/{}.md", MAX_ENTRIES + 4));
        // Re-saving an old key moves it to the front without duplicating it.
        let oldest = list.last().unwrap().key.clone();
        upsert(&mut list, entry(&oldest, "later"));
        assert_eq!(list[0].key, oldest);
        assert_eq!(list.iter().filter(|e| e.key == oldest).count(), 1);
        // A state with nothing to remember removes the entry.
        upsert(
            &mut list,
            ReadingEntry {
                key: oldest.clone(),
                ..ReadingEntry::default()
            },
        );
        assert!(list.iter().all(|e| e.key != oldest));
    }

    #[test]
    fn the_file_budget_evicts_oldest_entries_first() {
        let mut list: Vec<ReadingEntry> = (0..MAX_ENTRIES)
            .map(|index| ReadingEntry {
                key: format!("/d/{index:04}.md"),
                position: Some(ReadingPosition::default()),
                folded: (0..MAX_FOLDED)
                    .map(|n| format!("{}-{n}", "s".repeat(60)))
                    .collect(),
                opened: 1,
            })
            .collect();
        let bytes = fit_budget(&mut list).unwrap();
        assert!(bytes.len() <= MAX_FILE_BYTES);
        assert!(list.len() < MAX_ENTRIES);
        assert_eq!(list[0].key, "/d/0000.md");
    }

    #[test]
    fn stored_state_round_trips_and_is_revalidated_on_load() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE);
        let mut list = Vec::new();
        upsert(&mut list, entry("/d/a.md", "intro"));
        persist(&path, &mut list).unwrap();
        assert_eq!(load(&path), list);

        // Tampered values are cleaned, duplicate and bad keys dropped.
        let tampered = serde_json::json!({
            "version": SCHEMA_VERSION,
            "entries": [
                { "key": "/d/a.md", "position": { "heading": "x", "block": 4294967295u32, "ratio": 7.0, "fraction": -3.0 }, "folded": ["a", "a"], "opened": 5 },
                { "key": "/d/a.md", "folded": ["dupe-key"] },
                { "key": "bad\u{1}key", "folded": ["x"] },
                { "key": "/d/empty.md" }
            ]
        });
        fs::write(&path, tampered.to_string()).unwrap();
        let loaded = load(&path);
        assert_eq!(loaded.len(), 1);
        let position = loaded[0].position.as_ref().unwrap();
        assert_eq!(position.block, MAX_BLOCK_INDEX);
        assert!((position.ratio - 1.0).abs() < f64::EPSILON);
        assert!(position.fraction.abs() < f64::EPSILON);
        assert_eq!(loaded[0].folded, vec!["a".to_owned()]);
    }

    #[test]
    fn corrupt_missing_or_future_files_start_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE);
        assert!(load(&path).is_empty());
        fs::write(&path, b"{ not json").unwrap();
        assert!(load(&path).is_empty());
        fs::write(
            &path,
            br#"{"version":99,"entries":[{"key":"/a.md","folded":["x"]}]}"#,
        )
        .unwrap();
        assert!(load(&path).is_empty());
        fs::write(&path, vec![b'x'; MAX_FILE_BYTES * 2 + 1]).unwrap();
        assert!(load(&path).is_empty());
    }
}
