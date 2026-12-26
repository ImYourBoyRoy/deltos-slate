//! Application settings and the recent-documents list, owned by Rust.
//!
//! The webview used to read and write `markdown-desktop-settings.json`
//! through the generic store plugin, which also let it write any JSON file
//! under the app-data directory (including recovery snapshots that
//! `restore_recovery` trusts). Settings now live behind typed commands with a
//! fixed key list, a per-key schema, and size caps.
//!
//! The recent-documents list is kept only in Rust. It is populated when a
//! document is opened natively; the webview can read it, reorder it, and
//! remove entries, but it can never add a path the user did not open, and a
//! recent grant is only issued for a path that is in the list.
//!
//! Two further lists follow the same rule. Pinned documents are kept
//! separately from the (bounded, recency-ordered) recent list so a pin
//! survives the cap; only a document that is already remembered, or one the
//! native workspace code resolves, can be pinned. The last workspace root is
//! remembered so the app can reopen it on launch; it is re-validated, and its
//! grant re-issued through the normal workspace open, every time.

use crate::store::{CommandError, run_blocking};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_log::log;

/// File written by this module (inside the app-data directory).
const SETTINGS_FILE: &str = "app-settings.json";
/// File the retired store plugin wrote; read once for migration, never written.
const LEGACY_STORE_FILE: &str = "markdown-desktop-settings.json";
const MAX_VALUE_BYTES: usize = 64 * 1024;
const MAX_FILE_BYTES: usize = 256 * 1024;
/// Recent documents kept natively (the UI shows the newest few and offers the rest).
pub(crate) const MAX_RECENT: usize = 30;
/// Pinned documents kept natively.
const MAX_PINNED: usize = 50;
const RECENT_KEY: &str = "recentDocuments";
const PINNED_KEY: &str = "pinnedDocuments";
const WORKSPACE_KEY: &str = "lastWorkspace";
const RESUME_KEY: &str = "resumeDocument";
/// Library display preferences (tree sort order); see `validate_library_prefs`.
const LIBRARY_SORTS: &[&str] = &["name", "modified"];
const LIBRARY_DIRECTIONS: &[&str] = &["asc", "desc"];

/// Theme ids the UI catalogue ships (src/lib/themes.ts, src/styles/themes.css).
/// `scripts/check-theme-parity.mjs` keeps this list in step with both.
const THEME_IDS: &[&str] = &[
    "system",
    "paper",
    "sepia",
    "mist",
    "ink",
    "slate",
    "black",
    "contrast-light",
    "contrast-dark",
];
/// Ids older versions wrote, mapped to the theme that replaced them.
const LEGACY_THEME_IDS: &[(&str, &str)] = &[("light", "paper"), ("dark", "ink")];

/// Reading-preference vocabularies (src/lib/reading-prefs.svelte.ts). Parity-checked.
const READING_FONTS: &[&str] = &["system", "literata", "serif", "atkinson"];
const READING_LEADINGS: &[&str] = &["tight", "standard", "relaxed"];
const READING_MEASURES: &[&str] = &["narrow", "comfortable", "wide", "full"];
const READING_SPACINGS: &[&str] = &["tight", "standard", "loose"];
/// Reading text size, percent of the base size.
const READING_SIZE_RANGE: std::ops::RangeInclusive<i64> = 70..=200;

#[derive(Default)]
struct Loaded {
    settings: Map<String, Value>,
    recent: Vec<PathBuf>,
    pinned: Vec<PathBuf>,
    workspace: Option<PathBuf>,
    /// The document the reader was in when the app last ran (phones reopen it
    /// after the process is killed). Always one of the recent or pinned files.
    resume: Option<PathBuf>,
}

/// Managed state: lazily loaded settings guarded by one lock.
#[derive(Default)]
pub struct SettingsStore {
    inner: Mutex<Option<Loaded>>,
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::Io(error.to_string()))?
        .join(SETTINGS_FILE))
}

fn legacy_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(LEGACY_STORE_FILE))
}

impl SettingsStore {
    fn with<T>(
        &self,
        app: &AppHandle,
        work: impl FnOnce(&mut Loaded) -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.is_none() {
            *guard = Some(load_settings(
                &settings_path(app)?,
                legacy_path(app).as_deref(),
            ));
        }
        work(guard.as_mut().expect("settings were just loaded"))
    }
}

/// Persist `loaded` atomically. Returns an error only for real I/O failures.
fn persist(path: &Path, loaded: &Loaded) -> Result<(), CommandError> {
    let document = json!({
        "version": 1,
        "settings": loaded.settings,
        RECENT_KEY: loaded
            .recent
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>(),
        PINNED_KEY: loaded
            .pinned
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>(),
        WORKSPACE_KEY: loaded
            .workspace
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
        RESUME_KEY: loaded
            .resume
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
    });
    let bytes = serde_json::to_vec_pretty(&document)
        .map_err(|error| CommandError::Message(error.to_string()))?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(CommandError::TooLarge(
            "settings exceed the size limit".into(),
        ));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    std::io::Write::write_all(&mut temp, &bytes)?;
    // Flush before the rename: a crash right after it must not leave an empty
    // settings file that the next launch reads as "first run" and resets.
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn load_settings(path: &Path, legacy: Option<&Path>) -> Loaded {
    if let Some(loaded) = read_current(path) {
        return loaded;
    }
    // First run after the store plugin was retired: carry over what validates.
    let mut loaded = Loaded::default();
    if let Some(legacy) = legacy
        && let Ok(bytes) = fs::read(legacy)
        && bytes.len() <= MAX_FILE_BYTES * 4
        && let Ok(Value::Object(object)) = serde_json::from_slice::<Value>(&bytes)
    {
        for (key, value) in object {
            if key == RECENT_KEY {
                if let Value::Array(items) = value {
                    for item in items.iter().take(MAX_RECENT * 2) {
                        if let Some(path) = item.as_str() {
                            push_recent(&mut loaded.recent, existing_markdown(path));
                        }
                    }
                }
            } else if let Ok(valid) = validate_setting(&key, &value) {
                loaded.settings.insert(key, valid);
            } else {
                log::debug!("dropped legacy setting {key}: failed validation");
            }
        }
        if let Err(error) = persist(path, &loaded) {
            log::warn!("could not persist migrated settings: {error}");
        }
    }
    loaded
}

fn read_current(path: &Path) -> Option<Loaded> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() > MAX_FILE_BYTES {
        return None;
    }
    let Value::Object(document) = serde_json::from_slice::<Value>(&bytes).ok()? else {
        return None;
    };
    let mut loaded = Loaded::default();
    if let Some(Value::Object(settings)) = document.get("settings") {
        for (key, value) in settings {
            if let Ok(valid) = validate_setting(key, value) {
                loaded.settings.insert(key.clone(), valid);
            }
        }
    }
    if let Some(Value::Array(items)) = document.get(RECENT_KEY) {
        for item in items {
            if let Some(path) = item.as_str() {
                push_recent(&mut loaded.recent, remembered_markdown(path));
            }
        }
    }
    if let Some(Value::Array(items)) = document.get(PINNED_KEY) {
        for item in items {
            if let Some(path) = item.as_str() {
                push_bounded(&mut loaded.pinned, remembered_markdown(path), MAX_PINNED);
            }
        }
    }
    loaded.workspace = document
        .get(WORKSPACE_KEY)
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    loaded.resume = document
        .get(RESUME_KEY)
        .and_then(Value::as_str)
        .and_then(remembered_markdown);
    prune_resume(&mut loaded);
    Some(loaded)
}

/// A recent entry this app recorded itself. A file that cannot be reached
/// right now (an unmounted drive, an offline share) stays remembered instead of
/// being dropped and then persisted away; it is hidden and refused a grant
/// until it exists again, because `validate_recent_document_paths` and
/// `issue_recent_document_grant` both re-check the file at use time.
fn remembered_markdown(raw: &str) -> Option<PathBuf> {
    if let Some(path) = existing_markdown(raw) {
        return Some(path);
    }
    let candidate = PathBuf::from(raw);
    (candidate.is_absolute() && crate::security::is_document(&candidate) && !candidate.exists())
        .then_some(candidate)
}

fn existing_markdown(raw: &str) -> Option<PathBuf> {
    let path = crate::security::canonical_existing(raw).ok()?;
    crate::security::is_document(&path).then_some(path)
}

fn same_file(left: &Path, right: &Path) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    } else {
        left == right
    }
}

/// Append to a bounded, de-duplicated list (keeps the first occurrence).
fn push_recent(list: &mut Vec<PathBuf>, path: Option<PathBuf>) {
    push_bounded(list, path, MAX_RECENT);
}

fn push_bounded(list: &mut Vec<PathBuf>, path: Option<PathBuf>, cap: usize) {
    if let Some(path) = path
        && list.len() < cap
        && !list.iter().any(|existing| same_file(existing, &path))
    {
        list.push(path);
    }
}

// ---- settings ----------------------------------------------------------

fn invalid(message: &str) -> CommandError {
    CommandError::Invalid(message.to_owned())
}

fn bounded_string(value: &Value, max: usize) -> Result<String, CommandError> {
    let text = value.as_str().ok_or_else(|| invalid("expected a string"))?;
    if text.len() > max || text.chars().any(char::is_control) {
        return Err(invalid("string is too long or contains control characters"));
    }
    Ok(text.to_owned())
}

/// Validate (and normalise) one setting. Only known keys are accepted.
pub(crate) fn validate_setting(key: &str, value: &Value) -> Result<Value, CommandError> {
    let serialized = serde_json::to_vec(value).map_err(|error| invalid(&error.to_string()))?;
    if serialized.len() > MAX_VALUE_BYTES {
        return Err(CommandError::TooLarge("setting value is too large".into()));
    }
    match key {
        "assetFolder" => {
            let folder = bounded_string(value, 256)?;
            crate::asset_ops::normalize_asset_folder(&folder)?;
            Ok(Value::String(folder.trim().to_owned()))
        }
        "compatibilityTarget" => match value.as_str() {
            Some(target @ ("none" | "githubReadme")) => Ok(Value::String(target.to_owned())),
            _ => Err(invalid("unknown compatibility target")),
        },
        "openIn" => match value.as_str() {
            Some(choice @ ("reading" | "editing")) => Ok(Value::String(choice.to_owned())),
            _ => Err(invalid("documents open in reading or editing view")),
        },
        "editingEnabled" => value
            .as_bool()
            .map(Value::Bool)
            .ok_or_else(|| invalid("expected a boolean")),
        "assistant" => validate_assistant(value),
        "theme" => validate_theme(value),
        "readingPrefs" => validate_reading_prefs(value),
        "libraryPrefs" => validate_library_prefs(value),
        "reopenWorkspace" | "splitLinkScroll" => value
            .as_bool()
            .map(Value::Bool)
            .ok_or_else(|| invalid("expected a boolean")),
        _ => Err(invalid("unknown setting")),
    }
}

/// A known theme id (legacy `light`/`dark` are migrated). Anything else is rejected,
/// so a stored unknown id (for example after a downgrade) is dropped and the UI
/// falls back to `system`.
fn validate_theme(value: &Value) -> Result<Value, CommandError> {
    let id = value
        .as_str()
        .ok_or_else(|| invalid("expected a theme id"))?;
    if THEME_IDS.contains(&id) {
        return Ok(Value::String(id.to_owned()));
    }
    LEGACY_THEME_IDS
        .iter()
        .find(|(legacy, _)| *legacy == id)
        .map(|(_, current)| Value::String((*current).to_owned()))
        .ok_or_else(|| invalid("unknown theme"))
}

/// Tree sort preferences, rebuilt from known fields only; a field with an unknown
/// value is omitted so the UI default applies instead of failing the write.
fn validate_library_prefs(value: &Value) -> Result<Value, CommandError> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("library preferences must be an object"))?;
    let mut clean = Map::new();
    for (key, allowed) in [("sort", LIBRARY_SORTS), ("direction", LIBRARY_DIRECTIONS)] {
        if let Some(text) = object
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| allowed.contains(text))
        {
            clean.insert(key.to_owned(), Value::String(text.to_owned()));
        }
    }
    if let Some(folders_first) = object.get("foldersFirst").and_then(Value::as_bool) {
        clean.insert("foldersFirst".into(), Value::Bool(folders_first));
    }
    clean.insert("schemaVersion".into(), json!(1));
    Ok(Value::Object(clean))
}

/// Rebuild reading preferences from known fields only. A field with an unknown or
/// out-of-range value is omitted (the UI default applies) instead of failing the write.
fn validate_reading_prefs(value: &Value) -> Result<Value, CommandError> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("reading preferences must be an object"))?;
    let choice = |key: &str, allowed: &[&str]| -> Option<Value> {
        let text = object.get(key)?.as_str()?;
        allowed
            .contains(&text)
            .then(|| Value::String(text.to_owned()))
    };
    let mut clean = Map::new();
    for (key, allowed) in [
        ("font", READING_FONTS),
        ("leading", READING_LEADINGS),
        ("measure", READING_MEASURES),
        ("spacing", READING_SPACINGS),
    ] {
        if let Some(valid) = choice(key, allowed) {
            clean.insert(key.to_owned(), valid);
        }
    }
    if let Some(size) = object
        .get("size")
        .and_then(Value::as_i64)
        .filter(|size| READING_SIZE_RANGE.contains(size))
    {
        clean.insert("size".into(), json!(size));
    }
    if let Some(justify) = object.get("justify").and_then(Value::as_bool) {
        clean.insert("justify".into(), Value::Bool(justify));
    }
    clean.insert("schemaVersion".into(), json!(1));
    Ok(Value::Object(clean))
}

fn validate_assistant(value: &Value) -> Result<Value, CommandError> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("assistant settings must be an object"))?;
    let profiles = object
        .get("ollamaProfiles")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("assistant settings need a profile list"))?;
    if profiles.len() > 32 {
        return Err(invalid("too many assistant profiles"));
    }
    let mut clean_profiles = Vec::with_capacity(profiles.len());
    for profile in profiles {
        let profile = profile
            .as_object()
            .ok_or_else(|| invalid("assistant profile must be an object"))?;
        let mut clean = Map::new();
        clean.insert(
            "id".into(),
            Value::String(bounded_string(field(profile, "id")?, 128)?),
        );
        clean.insert(
            "name".into(),
            Value::String(bounded_string(field(profile, "name")?, 256)?),
        );
        clean.insert(
            "endpoint".into(),
            Value::String(bounded_string(field(profile, "endpoint")?, 2048)?),
        );
        clean.insert(
            "allowPrivateNetwork".into(),
            Value::Bool(
                profile
                    .get("allowPrivateNetwork")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            ),
        );
        if let Some(model) = profile
            .get("selectedModel")
            .filter(|model| !model.is_null())
        {
            clean.insert(
                "selectedModel".into(),
                Value::String(bounded_string(model, 256)?),
            );
        }
        clean_profiles.push(Value::Object(clean));
    }
    let mut clean = Map::new();
    clean.insert("schemaVersion".into(), json!(1));
    if let Some(active) = object
        .get("activeOllamaProfileId")
        .filter(|active| !active.is_null())
    {
        clean.insert(
            "activeOllamaProfileId".into(),
            Value::String(bounded_string(active, 128)?),
        );
    }
    clean.insert("ollamaProfiles".into(), Value::Array(clean_profiles));
    Ok(Value::Object(clean))
}

fn field<'a>(object: &'a Map<String, Value>, name: &str) -> Result<&'a Value, CommandError> {
    object
        .get(name)
        .ok_or_else(|| invalid("assistant profile is missing a field"))
}

#[tauri::command]
pub async fn get_app_setting(app: AppHandle, key: String) -> Result<Option<Value>, CommandError> {
    run_blocking(move || {
        // Reject unknown keys on read as well, so the command is not a probe.
        if validate_setting_key(&key).is_err() {
            return Err(invalid("unknown setting"));
        }
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| Ok(loaded.settings.get(&key).cloned()))
    })
    .await
}

fn validate_setting_key(key: &str) -> Result<(), CommandError> {
    if matches!(
        key,
        "assetFolder"
            | "compatibilityTarget"
            | "editingEnabled"
            | "openIn"
            | "assistant"
            | "theme"
            | "readingPrefs"
            | "libraryPrefs"
            | "reopenWorkspace"
            | "splitLinkScroll"
    ) {
        Ok(())
    } else {
        Err(invalid("unknown setting"))
    }
}

#[tauri::command]
pub async fn set_app_setting(
    app: AppHandle,
    key: String,
    value: Value,
) -> Result<(), CommandError> {
    run_blocking(move || {
        let valid = validate_setting(&key, &value)?;
        let path = settings_path(&app)?;
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            let previous = loaded.settings.insert(key.clone(), valid);
            if let Err(error) = persist(&path, loaded) {
                // Keep memory and disk in step when the write fails.
                match previous {
                    Some(previous) => loaded.settings.insert(key, previous),
                    None => loaded.settings.remove(&key),
                };
                return Err(error);
            }
            Ok(())
        })
    })
    .await
}

// ---- recent documents --------------------------------------------------

fn display(path: &Path) -> String {
    crate::display_path::display_string(path)
}

#[tauri::command]
pub async fn get_recent_documents(app: AppHandle) -> Result<Vec<String>, CommandError> {
    run_blocking(move || {
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            Ok(loaded.recent.iter().map(|path| display(path)).collect())
        })
    })
    .await
}

/// The remembered documents, for native code that reads them.
pub(crate) fn recent_paths(app: &AppHandle) -> Result<Vec<PathBuf>, CommandError> {
    app.state::<SettingsStore>().with(app, |loaded| {
        Ok(loaded.recent.iter().map(PathBuf::from).collect())
    })
}

/// Reorder or remove recent entries. Paths that are not already in the
/// native list are ignored, so this cannot add a document.
#[tauri::command]
pub async fn set_recent_documents(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    run_blocking(move || {
        let path = settings_path(&app)?;
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            let next = reorder_recent(&loaded.recent, &paths);
            let previous = std::mem::replace(&mut loaded.recent, next);
            let previous_resume = loaded.resume.clone();
            // Removing or clearing recents also forgets "where I was".
            prune_resume(loaded);
            if let Err(error) = persist(&path, loaded) {
                loaded.recent = previous;
                loaded.resume = previous_resume;
                return Err(error);
            }
            Ok(loaded.recent.iter().map(|path| display(path)).collect())
        })
    })
    .await
}

pub(crate) fn reorder_recent(current: &[PathBuf], requested: &[String]) -> Vec<PathBuf> {
    let mut next = Vec::new();
    for raw in requested.iter().take(MAX_RECENT * 2) {
        let Ok(canonical) = fs::canonicalize(raw) else {
            // A missing file cannot be canonicalised; match the stored entry
            // by its display text so the user can still remove it.
            if let Some(known) = current.iter().find(|known| same_text(&display(known), raw)) {
                push_recent(&mut next, Some(known.clone()));
            }
            continue;
        };
        if let Some(known) = current.iter().find(|known| same_file(known, &canonical)) {
            push_recent(&mut next, Some(known.clone()));
        }
    }
    next
}

fn same_text(left: &str, right: &str) -> bool {
    left.replace('\\', "/").to_lowercase() == right.replace('\\', "/").to_lowercase()
}

/// True when `path` (canonical or display form) is a remembered recent or
/// pinned file. Pinned files keep their grant after they age out of Recent.
pub(crate) fn is_recent(app: &AppHandle, raw: &str) -> Result<Option<PathBuf>, CommandError> {
    let canonical = fs::canonicalize(raw).ok();
    let store = app.state::<SettingsStore>();
    store.with(app, |loaded| {
        Ok(find_known(&loaded.recent, canonical.as_deref(), raw)
            .or_else(|| find_known(&loaded.pinned, canonical.as_deref(), raw))
            .cloned())
    })
}

fn find_known<'a>(list: &'a [PathBuf], canonical: Option<&Path>, raw: &str) -> Option<&'a PathBuf> {
    list.iter().find(|known| match canonical {
        Some(canonical) => same_file(known, canonical),
        None => same_text(&display(known), raw),
    })
}

// ---- pinned documents -------------------------------------------------

/// One pinned document as the library shows it. `exists` is false for a pin
/// whose file is gone or unreachable right now; the pin is kept (dimmed, with
/// a remove action) because an unplugged drive should not erase it.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinnedEntry {
    pub path: String,
    pub exists: bool,
}

fn pinned_entries(pinned: &[PathBuf]) -> Vec<PinnedEntry> {
    pinned
        .iter()
        .map(|path| PinnedEntry {
            path: display(path),
            exists: path.is_file(),
        })
        .collect()
}

#[tauri::command]
pub async fn get_pinned_documents(app: AppHandle) -> Result<Vec<PinnedEntry>, CommandError> {
    run_blocking(move || {
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| Ok(pinned_entries(&loaded.pinned)))
    })
    .await
}

/// Pin or unpin a remembered document. A path the app never opened cannot be
/// pinned from the webview; unpinning works on any pinned entry.
#[tauri::command]
pub async fn set_document_pinned(
    app: AppHandle,
    path: String,
    pinned: bool,
) -> Result<Vec<PinnedEntry>, CommandError> {
    run_blocking(move || {
        let known = if pinned {
            let Some(known) = is_recent(&app, &path)? else {
                return Err(invalid("only a document you have opened can be pinned"));
            };
            known
        } else {
            PathBuf::from(&path)
        };
        update_pinned(&app, &known, &path, pinned)
    })
    .await
}

/// Pin or unpin an already-resolved native path (a workspace file the native
/// code authorised). `raw` is the text the caller used, for unpin matching.
pub(crate) fn update_pinned(
    app: &AppHandle,
    path: &Path,
    raw: &str,
    pinned: bool,
) -> Result<Vec<PinnedEntry>, CommandError> {
    let settings = settings_path(app)?;
    let store = app.state::<SettingsStore>();
    store.with(app, |loaded| {
        let previous = loaded.pinned.clone();
        apply_pin(&mut loaded.pinned, path, raw, pinned)?;
        if let Err(error) = persist(&settings, loaded) {
            loaded.pinned = previous;
            return Err(error);
        }
        Ok(pinned_entries(&loaded.pinned))
    })
}

fn apply_pin(
    list: &mut Vec<PathBuf>,
    path: &Path,
    raw: &str,
    pinned: bool,
) -> Result<(), CommandError> {
    let canonical = fs::canonicalize(path).ok();
    let matches = |known: &PathBuf| match &canonical {
        Some(canonical) => same_file(known, canonical),
        None => same_file(known, path) || same_text(&display(known), raw),
    };
    list.retain(|known| !matches(known));
    if pinned {
        if list.len() >= MAX_PINNED {
            return Err(invalid("too many pinned documents; unpin one first"));
        }
        // Newest pin first, stored as the canonical path like a recent entry.
        list.insert(0, canonical.unwrap_or_else(|| path.to_path_buf()));
    }
    Ok(())
}

// ---- last workspace ---------------------------------------------------

/// Remember the folder the user just opened as a workspace.
pub(crate) async fn remember_workspace(app: &AppHandle, root: &Path) {
    let app = app.clone();
    let root = root.to_path_buf();
    let result = run_blocking(move || {
        let settings = settings_path(&app)?;
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            if loaded
                .workspace
                .as_deref()
                .is_some_and(|known| same_file(known, &root))
            {
                return Ok(());
            }
            let previous = loaded.workspace.replace(root.clone());
            if let Err(error) = persist(&settings, loaded) {
                loaded.workspace = previous;
                return Err(error);
            }
            Ok(())
        })
    })
    .await;
    if let Err(error) = result {
        log::warn!("could not remember the workspace: {error}");
    }
}

/// The remembered workspace root, when reopening on launch is switched on.
/// Callers must still validate it (it is a hint, not an authorisation).
pub(crate) fn last_workspace_to_reopen(app: &AppHandle) -> Result<Option<PathBuf>, CommandError> {
    let store = app.state::<SettingsStore>();
    store.with(app, |loaded| {
        let enabled = loaded
            .settings
            .get("reopenWorkspace")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        Ok(enabled.then(|| loaded.workspace.clone()).flatten())
    })
}

// ---- resume ("where I was") -------------------------------------------

/// The resume document must stay one of the remembered recent or pinned files:
/// removing it from both (or clearing recents) forgets it.
fn prune_resume(loaded: &mut Loaded) {
    let keep = loaded.resume.as_ref().is_some_and(|resume| {
        loaded.recent.iter().any(|known| same_file(known, resume))
            || loaded.pinned.iter().any(|known| same_file(known, resume))
    });
    if !keep {
        loaded.resume = None;
    }
}

/// Point "resume" at a document the app already knows (a recent or pinned file),
/// or clear it with `None`. The webview calls this when the reader switches to a
/// document and when they deliberately close the last one.
#[tauri::command]
pub async fn set_resume_document(app: AppHandle, path: Option<String>) -> Result<(), CommandError> {
    run_blocking(move || {
        let settings = settings_path(&app)?;
        let known = match path.as_deref() {
            Some(raw) => match is_recent(&app, raw)? {
                Some(known) => Some(known),
                None => return Ok(()), // never adopt a path the app did not record itself
            },
            None => None,
        };
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            if loaded.resume == known {
                return Ok(());
            }
            let previous = std::mem::replace(&mut loaded.resume, known);
            if let Err(error) = persist(&settings, loaded) {
                loaded.resume = previous;
                return Err(error);
            }
            Ok(())
        })
    })
    .await
}

/// The remembered resume document (a hint: callers re-validate before opening).
pub(crate) fn resume_document(app: &AppHandle) -> Result<Option<PathBuf>, CommandError> {
    let store = app.state::<SettingsStore>();
    store.with(app, |loaded| Ok(loaded.resume.clone()))
}

/// Record an opened document as most recent. Awaited by the open commands, so
/// the entry exists before the webview asks to persist its own ordering.
pub(crate) async fn remember_recent(app: &AppHandle, path: &Path) {
    let app = app.clone();
    let path = crate::textpack::user_path(path);
    let result = run_blocking(move || {
        let settings = settings_path(&app)?;
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            loaded.recent.retain(|existing| !same_file(existing, &path));
            loaded.recent.insert(0, path.clone());
            loaded.recent.truncate(MAX_RECENT);
            loaded.resume = Some(path.clone());
            persist(&settings, loaded)
        })
    })
    .await;
    if let Err(error) = result {
        log::warn!("could not record recent document: {error}");
    }
}

/// Test helper: parse a legacy/current file without an AppHandle.
#[cfg(test)]
fn load_for_test(path: &Path, legacy: Option<&Path>) -> Loaded {
    load_settings(path, legacy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_keys_with_valid_values_are_accepted() {
        assert!(validate_setting("assetFolder", &json!("docs/media")).is_ok());
        assert!(validate_setting("assetFolder", &json!("../outside")).is_err());
        assert!(validate_setting("assetFolder", &json!("C:\\x")).is_err());
        assert!(validate_setting("compatibilityTarget", &json!("none")).is_ok());
        assert!(validate_setting("compatibilityTarget", &json!("weird")).is_err());
        assert!(validate_setting("editingEnabled", &json!(true)).is_ok());
        assert!(validate_setting("editingEnabled", &json!("yes")).is_err());
        assert!(validate_setting("openIn", &json!("reading")).is_ok());
        assert!(validate_setting("openIn", &json!("editing")).is_ok());
        assert!(validate_setting("openIn", &json!("split")).is_err());
        assert!(validate_setting("recovery/anything", &json!(1)).is_err());
        assert!(validate_setting("recentDocuments", &json!(["C:/x.md"])).is_err());
    }

    #[test]
    fn themes_accept_known_and_legacy_ids_and_reject_unknown_ones() {
        for id in THEME_IDS {
            assert_eq!(validate_setting("theme", &json!(id)).unwrap(), json!(id));
        }
        assert_eq!(
            validate_setting("theme", &json!("light")).unwrap(),
            json!("paper")
        );
        assert_eq!(
            validate_setting("theme", &json!("dark")).unwrap(),
            json!("ink")
        );
        assert!(validate_setting("theme", &json!("neon")).is_err());
        assert!(validate_setting("theme", &json!("")).is_err());
        assert!(validate_setting("theme", &json!(3)).is_err());
        assert!(validate_setting_key("theme").is_ok());
    }

    #[test]
    fn reading_prefs_keep_valid_fields_and_drop_the_rest() {
        let clean = validate_setting(
            "readingPrefs",
            &json!({
                "font": "literata", "size": 115, "leading": "relaxed", "measure": "wide",
                "spacing": "loose", "justify": true, "extra": "dropped"
            }),
        )
        .unwrap();
        assert_eq!(clean["font"], "literata");
        assert_eq!(clean["size"], 115);
        assert_eq!(clean["leading"], "relaxed");
        assert_eq!(clean["measure"], "wide");
        assert_eq!(clean["spacing"], "loose");
        assert_eq!(clean["justify"], true);
        assert!(clean.get("extra").is_none());

        let partial = validate_setting(
            "readingPrefs",
            &json!({ "font": "comic", "size": 9999, "leading": 3, "justify": "yes", "measure": "full" }),
        )
        .unwrap();
        assert!(partial.get("font").is_none());
        assert!(partial.get("size").is_none());
        assert!(partial.get("leading").is_none());
        assert!(partial.get("justify").is_none());
        assert_eq!(partial["measure"], "full");
        assert!(validate_setting("readingPrefs", &json!("literata")).is_err());
        assert!(validate_setting_key("readingPrefs").is_ok());
    }

    #[test]
    fn values_over_the_size_cap_are_rejected() {
        let huge = "a".repeat(MAX_VALUE_BYTES + 1);
        assert!(matches!(
            validate_setting("assetFolder", &json!(huge)),
            Err(CommandError::TooLarge(_))
        ));
    }

    #[test]
    fn assistant_settings_are_rebuilt_from_known_fields_only() {
        let value = json!({
            "schemaVersion": 7,
            "extra": "dropped",
            "activeOllamaProfileId": "p1",
            "ollamaProfiles": [{
                "id": "p1", "name": "Local", "endpoint": "http://127.0.0.1:11434",
                "allowPrivateNetwork": false, "selectedModel": "m:latest", "junk": 1
            }]
        });
        let clean = validate_setting("assistant", &value).unwrap();
        assert_eq!(clean["schemaVersion"], 1);
        assert!(clean.get("extra").is_none());
        assert!(clean["ollamaProfiles"][0].get("junk").is_none());
        assert_eq!(clean["ollamaProfiles"][0]["selectedModel"], "m:latest");
        let too_many =
            json!({ "ollamaProfiles": vec![json!({"id":"a","name":"n","endpoint":"e"}); 33] });
        assert!(validate_setting("assistant", &too_many).is_err());
        assert!(validate_setting("assistant", &json!({ "ollamaProfiles": [{"id": 1}] })).is_err());
    }

    #[test]
    fn legacy_store_contents_are_migrated_validated_and_recents_filtered() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        fs::write(&real, "# hi").unwrap();
        let not_markdown = dir.path().join("secret.txt");
        fs::write(&not_markdown, "x").unwrap();
        let legacy = dir.path().join("legacy.json");
        fs::write(
            &legacy,
            json!({
                "assetFolder": "images",
                "compatibilityTarget": "none",
                "editingEnabled": "not-a-bool",
                "unknownKey": 1,
                "recentDocuments": [
                    real.to_string_lossy(),
                    not_markdown.to_string_lossy(),
                    dir.path().join("missing.md").to_string_lossy(),
                    real.to_string_lossy()
                ]
            })
            .to_string(),
        )
        .unwrap();
        let current = dir.path().join("app-settings.json");
        let loaded = load_for_test(&current, Some(&legacy));
        assert_eq!(loaded.settings["assetFolder"], "images");
        assert_eq!(loaded.settings["compatibilityTarget"], "none");
        assert!(loaded.settings.get("editingEnabled").is_none());
        assert!(loaded.settings.get("unknownKey").is_none());
        assert_eq!(loaded.recent, vec![real.canonicalize().unwrap()]);
        // The migrated state is persisted and the new file wins afterwards.
        let reloaded = load_for_test(&current, None);
        assert_eq!(reloaded.settings["assetFolder"], "images");
        assert_eq!(reloaded.recent.len(), 1);
    }

    #[test]
    fn unreachable_recents_survive_a_reload_but_junk_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let present = dir.path().join("present.md");
        fs::write(&present, "x").unwrap();
        let offline = dir.path().join("offline-share").join("notes.md");
        let current = dir.path().join("app-settings.json");
        fs::write(
            &current,
            json!({
                "settings": {},
                "recentDocuments": [
                    present.to_string_lossy(),
                    offline.to_string_lossy(),
                    "relative/path.md",
                    dir.path().join("missing.txt").to_string_lossy()
                ]
            })
            .to_string(),
        )
        .unwrap();
        let loaded = load_for_test(&current, None);
        assert_eq!(
            loaded.recent,
            vec![present.canonicalize().unwrap(), offline]
        );
    }

    #[test]
    fn webview_reordering_can_remove_but_never_add_recent_documents() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("a.md");
        let second = dir.path().join("b.md");
        let outsider = dir.path().join("c.md");
        for path in [&first, &second, &outsider] {
            fs::write(path, "x").unwrap();
        }
        let current = vec![
            first.canonicalize().unwrap(),
            second.canonicalize().unwrap(),
        ];
        let requested = vec![
            second.to_string_lossy().into_owned(),
            outsider.to_string_lossy().into_owned(),
            first.to_string_lossy().into_owned(),
            second.to_string_lossy().into_owned(),
        ];
        let next = reorder_recent(&current, &requested);
        assert_eq!(
            next,
            vec![
                second.canonicalize().unwrap(),
                first.canonicalize().unwrap()
            ]
        );
        assert!(reorder_recent(&current, &[outsider.to_string_lossy().into_owned()]).is_empty());
    }

    #[test]
    fn recent_list_is_bounded_and_deduplicated() {
        let dir = tempfile::tempdir().unwrap();
        let mut list = Vec::new();
        for index in 0..(MAX_RECENT + 3) {
            let path = dir.path().join(format!("{index}.md"));
            fs::write(&path, "x").unwrap();
            push_recent(&mut list, Some(path.clone()));
            push_recent(&mut list, Some(path));
        }
        assert_eq!(list.len(), MAX_RECENT);
    }

    #[test]
    fn library_preferences_keep_known_values_and_drop_the_rest() {
        let clean = validate_setting(
            "libraryPrefs",
            &json!({ "sort": "modified", "direction": "desc", "foldersFirst": false, "x": 1 }),
        )
        .unwrap();
        assert_eq!(clean["sort"], "modified");
        assert_eq!(clean["direction"], "desc");
        assert_eq!(clean["foldersFirst"], false);
        assert!(clean.get("x").is_none());
        let partial = validate_setting(
            "libraryPrefs",
            &json!({ "sort": "size", "direction": 3, "foldersFirst": "yes" }),
        )
        .unwrap();
        assert!(partial.get("sort").is_none());
        assert!(partial.get("direction").is_none());
        assert!(partial.get("foldersFirst").is_none());
        assert!(validate_setting("libraryPrefs", &json!("name")).is_err());
        assert!(validate_setting("reopenWorkspace", &json!(false)).is_ok());
        assert!(validate_setting("reopenWorkspace", &json!("no")).is_err());
        assert!(validate_setting_key("libraryPrefs").is_ok());
        assert!(validate_setting_key("reopenWorkspace").is_ok());
    }

    /// Split view's "Link scrolling" preference is a plain boolean; nothing else is stored under it.
    #[test]
    fn split_link_scroll_accepts_only_a_boolean() {
        assert_eq!(
            validate_setting("splitLinkScroll", &json!(false)).unwrap(),
            json!(false)
        );
        assert_eq!(
            validate_setting("splitLinkScroll", &json!(true)).unwrap(),
            json!(true)
        );
        for bad in [json!("on"), json!(1), json!(null), json!({ "on": true })] {
            assert!(validate_setting("splitLinkScroll", &bad).is_err());
        }
        assert!(validate_setting_key("splitLinkScroll").is_ok());
    }

    #[test]
    fn pins_are_deduplicated_bounded_newest_first_and_removable() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("a.md");
        let second = dir.path().join("b.md");
        fs::write(&first, "x").unwrap();
        fs::write(&second, "x").unwrap();
        let mut list = Vec::new();
        apply_pin(&mut list, &first, "a", true).unwrap();
        apply_pin(&mut list, &second, "b", true).unwrap();
        apply_pin(&mut list, &first, "a", true).unwrap();
        assert_eq!(
            list,
            vec![
                first.canonicalize().unwrap(),
                second.canonicalize().unwrap()
            ]
        );
        apply_pin(&mut list, &first, "a", false).unwrap();
        assert_eq!(list, vec![second.canonicalize().unwrap()]);
        // Unpinning something that is not pinned is a quiet no-op.
        apply_pin(&mut list, &first, "a", false).unwrap();
        assert_eq!(list.len(), 1);

        let mut full: Vec<PathBuf> = (0..MAX_PINNED)
            .map(|index| dir.path().join(format!("p{index}.md")))
            .collect();
        assert!(apply_pin(&mut full, &first, "a", true).is_err());
        assert_eq!(full.len(), MAX_PINNED);
    }

    #[test]
    fn a_missing_pin_can_still_be_removed_by_its_displayed_text() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone.md");
        let mut list = vec![gone.clone()];
        apply_pin(&mut list, &gone, &display(&gone), false).unwrap();
        assert!(list.is_empty());
    }

    #[test]
    fn the_resume_document_survives_a_reload_and_only_while_it_is_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("note.md");
        fs::write(&note, "x").unwrap();
        let other = dir.path().join("other.md");
        fs::write(&other, "y").unwrap();
        let current = dir.path().join("app-settings.json");
        let write = |resume: &Path, recent: &[&Path]| {
            fs::write(
                &current,
                json!({
                    "version": 1,
                    "settings": {},
                    "recentDocuments": recent.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>(),
                    "resumeDocument": resume.to_string_lossy(),
                })
                .to_string(),
            )
            .unwrap();
        };
        write(&note, &[&note, &other]);
        let loaded = load_for_test(&current, None);
        assert_eq!(loaded.resume, Some(note.canonicalize().unwrap()));
        persist(&current, &loaded).unwrap();
        assert_eq!(load_for_test(&current, None).resume, loaded.resume);
        // Not among the remembered files (cleared recents): forgotten.
        write(&note, &[&other]);
        assert!(load_for_test(&current, None).resume.is_none());
        write(&note, &[]);
        assert!(load_for_test(&current, None).resume.is_none());
        // A missing file stays out of "resume" because it is no longer remembered either.
        fs::remove_file(&note).unwrap();
        write(&note, &[&other]);
        assert!(load_for_test(&current, None).resume.is_none());
    }

    #[test]
    fn clearing_recents_drops_the_resume_document() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("note.md");
        fs::write(&note, "x").unwrap();
        let canonical = note.canonicalize().unwrap();
        let mut loaded = Loaded {
            recent: vec![canonical.clone()],
            resume: Some(canonical.clone()),
            ..Loaded::default()
        };
        prune_resume(&mut loaded);
        assert_eq!(loaded.resume.as_ref(), Some(&canonical));
        loaded.recent.clear();
        prune_resume(&mut loaded);
        assert!(loaded.resume.is_none());
        // A pinned file keeps "resume" alive even after it ages out of Recent.
        loaded.pinned.push(canonical.clone());
        loaded.resume = Some(canonical.clone());
        prune_resume(&mut loaded);
        assert_eq!(loaded.resume, Some(canonical));
    }

    #[test]
    fn pinned_documents_and_the_last_workspace_survive_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let pinned = dir.path().join("pinned.md");
        fs::write(&pinned, "x").unwrap();
        let offline = dir.path().join("offline").join("keep.md");
        let current = dir.path().join("app-settings.json");
        fs::write(
            &current,
            json!({
                "version": 1,
                "settings": {},
                "pinnedDocuments": [
                    pinned.to_string_lossy(),
                    offline.to_string_lossy(),
                    "relative/path.md",
                    dir.path().join("note.txt").to_string_lossy(),
                    42
                ],
                "lastWorkspace": dir.path().to_string_lossy(),
            })
            .to_string(),
        )
        .unwrap();
        let loaded = load_for_test(&current, None);
        assert_eq!(loaded.pinned.len(), 2);
        assert_eq!(loaded.pinned[0], pinned.canonicalize().unwrap());
        assert_eq!(loaded.pinned[1], offline);
        assert_eq!(loaded.workspace.as_deref(), Some(dir.path()));
        let entries = pinned_entries(&loaded.pinned);
        assert!(entries[0].exists);
        assert!(!entries[1].exists);
        persist(&current, &loaded).unwrap();
        let again = load_for_test(&current, None);
        assert_eq!(again.pinned, loaded.pinned);
        assert_eq!(again.workspace, loaded.workspace);
        // A relative remembered workspace is not trusted.
        fs::write(&current, json!({ "lastWorkspace": "relative" }).to_string()).unwrap();
        assert!(load_for_test(&current, None).workspace.is_none());
    }
}
