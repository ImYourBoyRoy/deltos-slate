use crate::markdown_incremental::BlockRenderCache;
use crate::model::ConflictResult;
use anyhow::Result;
use notify::RecommendedWatcher;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;
use tauri::{AppHandle, Manager};
use tauri_plugin_log::log;

pub(crate) const MAX_IMPORT_BYTES: u64 = 30 * 1024 * 1024;
pub(crate) const UNTITLED_DOCUMENT_PREFIX: &str = "untitled:";

pub(crate) fn is_untitled_document_id(document_id: &str) -> bool {
    document_id.starts_with(UNTITLED_DOCUMENT_PREFIX)
}

pub(crate) fn is_untitled_document(record: &StoredDocument) -> bool {
    is_untitled_document_id(&record.id)
}

pub(crate) fn untitled_document_path(app: &AppHandle, id: &str) -> Result<PathBuf, CommandError> {
    let safe_id = id.replace(':', "_");
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("untitled").join(format!("{safe_id}.md")))
        .map_err(|e| CommandError::Message(e.to_string()))
}

#[derive(Debug, Clone)]
pub struct StoredDocument {
    pub id: String,
    pub path: PathBuf,
    pub workspace_id: Option<String>,
    pub encoding: String,
    pub bom: bool,
    pub line_ending: String,
    pub final_newline: bool,
    pub newline_sequences: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct StoredWorkspace {
    pub root: PathBuf,
    pub scan_depth: usize,
    pub indexing: bool,
    pub index_dirty: bool,
    pub index_generation: u64,
    /// Signature of the tree last sent to the UI (see `tree_signature`).
    pub tree_signature: u64,
}

impl StoredWorkspace {
    pub(crate) fn update_scan_depth(&mut self, depth: usize) {
        self.scan_depth = depth;
        // Reopening/refreshing must preserve ownership of the current worker.
        // Its next pass will use the latest depth, even for same-depth edits.
        self.index_dirty |= self.indexing;
    }
}

pub struct AppState {
    pub documents: HashMap<String, StoredDocument>,
    pub workspaces: HashMap<String, StoredWorkspace>,
    pub watchers: HashMap<String, RecommendedWatcher>,
    pub workspace_watchers: HashMap<String, RecommendedWatcher>,
    pub media_grants: HashMap<String, crate::media_stream::MediaGrant>,
    pub path_grants: HashMap<String, PathGrantEntry>,
    pub staged_assets: HashMap<String, StagedAsset>,
    pub block_render_caches: HashMap<String, BlockRenderCache>,
    /// The workspace currently watched/shown by the UI. Other workspace
    /// records are kept only while an open document still references them.
    pub current_workspace: Option<String>,
    /// Latest render request per document, so a superseded render cannot
    /// overwrite a newer block cache.
    pub render_generations: HashMap<String, u64>,
    /// Latest search request per workspace, so superseded searches can stop
    /// before touching the index.
    pub search_generations: HashMap<String, u64>,
}

pub type SharedState = Mutex<AppState>;

/// Lock the shared application state. A panic inside one command must not
/// brick every later command, so a poisoned lock is recovered (the maps hold
/// plain data and are updated in small steps) and logged.
pub(crate) fn lock_state(state: &SharedState) -> MutexGuard<'_, AppState> {
    state.lock().unwrap_or_else(|poisoned| {
        log::error!("recovering poisoned application state lock");
        state.clear_poison();
        poisoned.into_inner()
    })
}

/// Run blocking filesystem/CPU work off the main thread and the async
/// executor, mapping a worker failure to `CommandError::Unavailable`.
pub(crate) async fn run_blocking<T, F>(work: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work).await?
}

/// Best-effort file removal that records unexpected failures.
pub(crate) fn remove_file_logged(path: impl AsRef<std::path::Path>) {
    let path = path.as_ref();
    if let Err(error) = std::fs::remove_file(path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        log::warn!("could not remove {}: {error}", path.display());
    }
}

pub(crate) fn document_record(
    state: &SharedState,
    document_id: &str,
) -> Result<StoredDocument, CommandError> {
    lock_state(state)
        .documents
        .get(document_id)
        .cloned()
        .ok_or_else(|| CommandError::NotOpen("document is no longer open".into()))
}

pub(crate) fn workspace_record(
    state: &SharedState,
    workspace_id: &str,
) -> Result<StoredWorkspace, CommandError> {
    lock_state(state)
        .workspaces
        .get(workspace_id)
        .cloned()
        .ok_or_else(|| CommandError::NotOpen("workspace is no longer open".into()))
}

/// Remove workspace records that are neither the current workspace nor
/// referenced by an open document, so an old root stops being authorised.
pub(crate) fn prune_workspaces(state: &mut AppState) {
    let current = state.current_workspace.clone();
    let referenced = state
        .documents
        .values()
        .filter_map(|record| record.workspace_id.clone())
        .collect::<std::collections::HashSet<_>>();
    state
        .workspaces
        .retain(|id, _| current.as_deref() == Some(id.as_str()) || referenced.contains(id));
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathGrant {
    pub token: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDropGrant {
    pub token: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PathGrantKind {
    Document,
    Workspace,
    Import,
    Save,
    Export,
    AssetDrop,
    AssetPick,
    PlaceFolder,
    PlaceKey,
}

impl PathGrantKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Workspace => "workspace",
            Self::Import => "import",
            Self::Save => "save",
            Self::Export => "export",
            Self::AssetDrop => "asset-drop",
            Self::AssetPick => "asset-pick",
            Self::PlaceFolder => "place-folder",
            Self::PlaceKey => "place-key",
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PathGrantEntry {
    pub(crate) path: PathBuf,
    pub(crate) kind: PathGrantKind,
    pub(crate) issued: Instant,
}

#[derive(Debug, Clone)]
pub(crate) struct StagedAsset {
    pub(crate) document_id: String,
    pub(crate) document_dir: PathBuf,
    pub(crate) path: PathBuf,
}

/// Native command failure. The wire format keeps the original
/// `{ "kind": "Message" | "Conflict", "detail": ... }` shape consumed by the
/// frontend and adds a stable machine-readable `code` for new consumers.
#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    /// Uncategorised failure (legacy call sites). Code: `Internal`.
    #[error("{0}")]
    Message(String),
    /// The document, workspace, or grant no longer exists. Code: `NotOpen`.
    #[error("{0}")]
    NotOpen(String),
    /// The on-disk revision differs from the expected one. Code: `Conflict`.
    #[error("the file changed on disk")]
    Conflict(Box<ConflictResult>),
    /// Filesystem failure. Code: `Io`.
    #[error("{0}")]
    Io(String),
    /// The path is outside what the user authorised. Code: `PathDenied`.
    #[error("{0}")]
    PathDenied(String),
    /// A size limit was exceeded. Code: `TooLarge`.
    #[error("{0}")]
    TooLarge(String),
    /// Remote or local-network request failed or was refused. Code: `Network`.
    #[error("{0}")]
    Network(String),
    /// The request itself is invalid. Code: `Invalid`.
    #[error("{0}")]
    Invalid(String),
    /// Native state or a worker is unavailable. Code: `Unavailable`.
    #[error("{0}")]
    Unavailable(String),
}

impl CommandError {
    /// Stable identifier that the frontend may branch on.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Message(_) => "Internal",
            Self::NotOpen(_) => "NotOpen",
            Self::Conflict(_) => "Conflict",
            Self::Io(_) => "Io",
            Self::PathDenied(_) => "PathDenied",
            Self::TooLarge(_) => "TooLarge",
            Self::Network(_) => "Network",
            Self::Invalid(_) => "Invalid",
            Self::Unavailable(_) => "Unavailable",
        }
    }
}

impl Serialize for CommandError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("CommandError", 3)?;
        match self {
            Self::Conflict(conflict) => {
                state.serialize_field("kind", "Conflict")?;
                state.serialize_field("detail", conflict)?;
            }
            other => {
                state.serialize_field("kind", "Message")?;
                state.serialize_field("detail", &other.to_string())?;
            }
        }
        state.serialize_field("code", self.code())?;
        state.end()
    }
}

impl From<anyhow::Error> for CommandError {
    fn from(value: anyhow::Error) -> Self {
        if value.chain().any(|cause| cause.is::<std::io::Error>()) {
            Self::Io(value.to_string())
        } else {
            Self::Message(value.to_string())
        }
    }
}

impl From<std::io::Error> for CommandError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

impl From<tauri::Error> for CommandError {
    fn from(value: tauri::Error) -> Self {
        Self::Unavailable(format!("background worker failed: {value}"))
    }
}

pub fn initial_state() -> SharedState {
    Mutex::new(AppState {
        documents: HashMap::new(),
        workspaces: HashMap::new(),
        watchers: HashMap::new(),
        workspace_watchers: HashMap::new(),
        media_grants: HashMap::new(),
        path_grants: HashMap::new(),
        staged_assets: HashMap::new(),
        block_render_caches: HashMap::new(),
        current_workspace: None,
        render_generations: HashMap::new(),
        search_generations: HashMap::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_keep_the_legacy_wire_shape_and_add_a_stable_code() {
        let message = serde_json::to_value(CommandError::NotOpen("gone".into())).unwrap();
        assert_eq!(message["kind"], "Message");
        assert_eq!(message["detail"], "gone");
        assert_eq!(message["code"], "NotOpen");

        for (error, code) in [
            (CommandError::Message("x".into()), "Internal"),
            (CommandError::Io("x".into()), "Io"),
            (CommandError::PathDenied("x".into()), "PathDenied"),
            (CommandError::TooLarge("x".into()), "TooLarge"),
            (CommandError::Network("x".into()), "Network"),
            (CommandError::Invalid("x".into()), "Invalid"),
            (CommandError::Unavailable("x".into()), "Unavailable"),
        ] {
            let json = serde_json::to_value(&error).unwrap();
            assert_eq!(json["code"], code);
            assert_eq!(json["kind"], "Message");
            assert_eq!(json["detail"], "x");
        }
    }

    #[test]
    fn conflicts_still_serialise_their_payload_as_detail() {
        let conflict = ConflictResult {
            current_revision: "sha256:abc".into(),
            disk_source: "disk".into(),
            disk_meta: crate::model::DocumentMeta {
                path: "a.md".into(),
                file_name: "a.md".into(),
                bytes: 4,
                encoding: "UTF-8".into(),
                line_ending: "LF".into(),
                final_newline: true,
                modified_at: None,
                profile: "github".into(),
            },
        };
        let json = serde_json::to_value(CommandError::Conflict(Box::new(conflict))).unwrap();
        assert_eq!(json["kind"], "Conflict");
        assert_eq!(json["code"], "Conflict");
        assert_eq!(json["detail"]["currentRevision"], "sha256:abc");
        assert_eq!(json["detail"]["diskSource"], "disk");
    }

    #[test]
    fn io_errors_are_classified_through_anyhow_chains() {
        let io = std::io::Error::new(std::io::ErrorKind::NotFound, "missing");
        let wrapped = anyhow::Error::new(io).context("cannot read file");
        assert_eq!(CommandError::from(wrapped).code(), "Io");
        assert_eq!(
            CommandError::from(anyhow::anyhow!("plain")).code(),
            "Internal"
        );
    }

    #[test]
    fn a_poisoned_state_lock_is_recovered_instead_of_failing_every_command() {
        let state = std::sync::Arc::new(initial_state());
        let poisoner = std::sync::Arc::clone(&state);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.lock().unwrap();
            panic!("poison the lock");
        })
        .join();
        assert!(state.is_poisoned());
        assert!(lock_state(&state).documents.is_empty());
        assert!(!state.is_poisoned());
    }

    fn record(id: &str, workspace: Option<&str>) -> StoredDocument {
        StoredDocument {
            id: id.into(),
            path: PathBuf::from(format!("{id}.md")),
            workspace_id: workspace.map(str::to_owned),
            encoding: "UTF-8".into(),
            bom: false,
            line_ending: "LF".into(),
            final_newline: true,
            newline_sequences: vec![],
        }
    }

    fn workspace(root: &str) -> StoredWorkspace {
        StoredWorkspace {
            root: PathBuf::from(root),
            scan_depth: 3,
            indexing: false,
            index_dirty: false,
            index_generation: 0,
            tree_signature: 0,
        }
    }

    #[test]
    fn replaced_workspaces_stop_being_authorised_unless_a_document_still_uses_them() {
        let state = initial_state();
        {
            let mut guard = lock_state(&state);
            guard.workspaces.insert("old".into(), workspace("/old"));
            guard.workspaces.insert("used".into(), workspace("/used"));
            guard.workspaces.insert("new".into(), workspace("/new"));
            guard
                .documents
                .insert("d".into(), record("d", Some("used")));
            guard.current_workspace = Some("new".into());
            prune_workspaces(&mut guard);
            let mut kept = guard.workspaces.keys().cloned().collect::<Vec<_>>();
            kept.sort();
            assert_eq!(kept, ["new", "used"]);
            // Closing the last document releases its workspace.
            guard.documents.clear();
            prune_workspaces(&mut guard);
            assert_eq!(guard.workspaces.len(), 1);
            assert!(guard.workspaces.contains_key("new"));
        }
        assert!(matches!(
            workspace_record(&state, "old"),
            Err(CommandError::NotOpen(_))
        ));
        assert!(matches!(
            document_record(&state, "missing"),
            Err(CommandError::NotOpen(_))
        ));
    }
}
