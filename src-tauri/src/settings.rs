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
const MAX_RECENT: usize = 5;
const RECENT_KEY: &str = "recentDocuments";

#[derive(Default)]
struct Loaded {
    settings: Map<String, Value>,
    recent: Vec<PathBuf>,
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
    (candidate.is_absolute() && crate::security::is_markdown(&candidate) && !candidate.exists())
        .then_some(candidate)
}

fn existing_markdown(raw: &str) -> Option<PathBuf> {
    let path = crate::security::canonical_existing(raw).ok()?;
    crate::security::is_markdown(&path).then_some(path)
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
    if let Some(path) = path
        && list.len() < MAX_RECENT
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
        "editingEnabled" => value
            .as_bool()
            .map(Value::Bool)
            .ok_or_else(|| invalid("expected a boolean")),
        "assistant" => validate_assistant(value),
        _ => Err(invalid("unknown setting")),
    }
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
        "assetFolder" | "compatibilityTarget" | "editingEnabled" | "assistant"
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
            if let Err(error) = persist(&path, loaded) {
                loaded.recent = previous;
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

/// True when `path` (canonical or display form) is a remembered recent file.
pub(crate) fn is_recent(app: &AppHandle, raw: &str) -> Result<Option<PathBuf>, CommandError> {
    let canonical = fs::canonicalize(raw).ok();
    let store = app.state::<SettingsStore>();
    store.with(app, |loaded| {
        Ok(loaded
            .recent
            .iter()
            .find(|known| match &canonical {
                Some(canonical) => same_file(known, canonical),
                None => same_text(&display(known), raw),
            })
            .cloned())
    })
}

/// Record an opened document as most recent. Awaited by the open commands, so
/// the entry exists before the webview asks to persist its own ordering.
pub(crate) async fn remember_recent(app: &AppHandle, path: &Path) {
    let app = app.clone();
    let path = path.to_path_buf();
    let result = run_blocking(move || {
        let settings = settings_path(&app)?;
        let store = app.state::<SettingsStore>();
        store.with(&app, |loaded| {
            loaded.recent.retain(|existing| !same_file(existing, &path));
            loaded.recent.insert(0, path.clone());
            loaded.recent.truncate(MAX_RECENT);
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
        assert!(validate_setting("recovery/anything", &json!(1)).is_err());
        assert!(validate_setting("recentDocuments", &json!(["C:/x.md"])).is_err());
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
        for index in 0..8 {
            let path = dir.path().join(format!("{index}.md"));
            fs::write(&path, "x").unwrap();
            push_recent(&mut list, Some(path.clone()));
            push_recent(&mut list, Some(path));
        }
        assert_eq!(list.len(), MAX_RECENT);
    }
}
