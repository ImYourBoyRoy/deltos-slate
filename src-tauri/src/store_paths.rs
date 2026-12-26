use super::*;
use crate::asset_ops::validated_dropped_image;
use crate::model::WorkspaceInfo;
use crate::security;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

pub(crate) fn read_import_file(path: PathBuf) -> Result<Vec<u8>, CommandError> {
    let path = security::canonical_existing(&path.to_string_lossy())?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "html" | "htm" | "docx") {
        return Err(CommandError::Message(
            "Only HTML and DOCX imports are supported.".into(),
        ));
    }
    read_bounded_file(
        &path,
        MAX_IMPORT_BYTES,
        "Import exceeds the 30 MB safety limit.",
    )
}

pub(crate) fn read_bounded_file(
    path: &Path,
    max_bytes: u64,
    limit_message: &str,
) -> Result<Vec<u8>, CommandError> {
    let file = fs::File::open(path).map_err(|e| CommandError::Message(e.to_string()))?;
    let length = file
        .metadata()
        .map_err(|e| CommandError::Message(e.to_string()))?
        .len();
    if length > max_bytes {
        return Err(CommandError::Message(limit_message.into()));
    }
    let mut bytes = Vec::with_capacity(length.min(max_bytes) as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| CommandError::Message(e.to_string()))?;
    if bytes.len() as u64 > max_bytes {
        return Err(CommandError::Message(limit_message.into()));
    }
    Ok(bytes)
}

/// Grants are single-use capabilities. They expire after `PATH_GRANT_TTL`; if
/// the table is full the oldest grant is evicted instead of wiping every
/// pending one.
pub(crate) const PATH_GRANT_TTL: Duration = Duration::from_secs(30 * 60);
pub(crate) const MAX_PATH_GRANTS: usize = 256;

pub(crate) fn issue_path_grant(
    state: &SharedState,
    path: PathBuf,
    kind: PathGrantKind,
) -> Result<PathGrant, CommandError> {
    let token = Uuid::new_v4().to_string();
    let mut state = lock_state(state);
    insert_path_grant(
        &mut state.path_grants,
        token.clone(),
        path,
        kind,
        Instant::now(),
    );
    Ok(PathGrant {
        token,
        kind: kind.as_str().to_owned(),
    })
}

pub(crate) fn insert_path_grant(
    grants: &mut HashMap<String, PathGrantEntry>,
    token: String,
    path: PathBuf,
    kind: PathGrantKind,
    now: Instant,
) {
    grants.retain(|_, entry| now.saturating_duration_since(entry.issued) < PATH_GRANT_TTL);
    while grants.len() >= MAX_PATH_GRANTS {
        let Some(oldest) = grants
            .iter()
            .min_by_key(|(_, entry)| entry.issued)
            .map(|(token, _)| token.clone())
        else {
            break;
        };
        grants.remove(&oldest);
    }
    grants.insert(
        token,
        PathGrantEntry {
            path,
            kind,
            issued: now,
        },
    );
}

fn live_grant<'a>(
    grants: &'a HashMap<String, PathGrantEntry>,
    token: &str,
) -> Result<&'a PathGrantEntry, CommandError> {
    grants
        .get(token)
        .filter(|entry| entry.issued.elapsed() < PATH_GRANT_TTL)
        .ok_or_else(|| CommandError::NotOpen("file selection expired or was already used".into()))
}

pub(crate) fn take_path_grant(
    state: &SharedState,
    token: String,
    expected: PathGrantKind,
) -> Result<PathBuf, CommandError> {
    let mut state = lock_state(state);
    let entry = live_grant(&state.path_grants, &token)?.clone();
    if entry.kind != expected {
        return Err(CommandError::Invalid(
            "file selection type is not valid for this operation".into(),
        ));
    }
    state.path_grants.remove(&token);
    Ok(entry.path)
}

pub(crate) fn peek_path_grant(
    state: &SharedState,
    token: &str,
    expected: PathGrantKind,
) -> Result<PathBuf, CommandError> {
    let state = lock_state(state);
    let entry = live_grant(&state.path_grants, token)?;
    if entry.kind != expected {
        return Err(CommandError::Invalid(
            "file selection type is not valid for this operation".into(),
        ));
    }
    Ok(entry.path.clone())
}

/// GTK and some portals return exactly what was typed, so "notes" would be
/// rejected as a non-Markdown path. A name without any extension gets `.md`;
/// a name the user gave an extension is left alone and validated as before.
pub(crate) fn with_default_markdown_extension(mut path: PathBuf) -> PathBuf {
    if path.extension().is_none() && path.file_name().is_some() {
        path.set_extension("md");
    }
    path
}

/// Launch arguments from a *second* instance are relative to that process's
/// working directory, not this one's. Anchor relative paths to `cwd` before
/// they are canonicalised; options (`-x`) and absolute paths pass through.
#[cfg(desktop)]
pub fn resolve_launch_args(cwd: &Path, args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .map(|arg| {
            let path = Path::new(&arg);
            if arg.starts_with('-') || arg.is_empty() || !path.is_relative() {
                arg
            } else {
                cwd.join(path).to_string_lossy().into_owned()
            }
        })
        .collect()
}

pub fn startup_path_grants(
    state: &SharedState,
    args: impl IntoIterator<Item = String>,
) -> Vec<PathGrant> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .filter_map(|arg| {
            let path = PathBuf::from(&arg);
            if let Some(kind) = crate::convert_commands::grant_kind(&path)
                && !path.is_dir()
            {
                security::canonical_existing(&arg)
                    .ok()
                    .and_then(|path| issue_path_grant(state, path, kind).ok())
            } else {
                security::canonical_workspace(&arg)
                    .ok()
                    .and_then(|path| issue_path_grant(state, path, PathGrantKind::Workspace).ok())
            }
        })
        .collect()
}

/// Filter a recent-documents list down to entries that are in the native
/// recent list and still exist as Markdown files. A path the user never
/// opened is reported as absent, so this cannot be used to probe the
/// filesystem.
#[tauri::command]
pub async fn validate_recent_document_paths(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    run_blocking(move || {
        let mut valid = Vec::new();
        for raw in paths.into_iter().take(crate::settings::MAX_RECENT * 2) {
            let Some(known) = crate::settings::is_recent(&app, &raw)? else {
                continue;
            };
            if !known.is_file() || !security::is_document(&known) {
                continue;
            }
            let text = crate::display_path::display_string(&known);
            if !valid.contains(&text) {
                valid.push(text);
            }
        }
        Ok(valid)
    })
    .await
}

/// Re-check a remembered recent path at click time and issue the same
/// one-use grant as the native picker. Only paths the app itself recorded
/// when the user opened them can receive a grant; anything else, and files
/// that disappeared, quietly yield no grant.
#[tauri::command]
pub async fn issue_recent_document_grant(
    app: AppHandle,
    state: State<'_, SharedState>,
    path: String,
) -> Result<Option<PathGrant>, CommandError> {
    let known = {
        let app = app.clone();
        run_blocking(move || crate::settings::is_recent(&app, &path)).await?
    };
    let Some(known) = known else {
        return Ok(None);
    };
    let Ok(path) = security::canonical_existing(&known.to_string_lossy()) else {
        return Ok(None);
    };
    if !security::is_document(&path) {
        return Err(CommandError::Invalid(
            "Only Markdown documents can be opened from Recent.".into(),
        ));
    }
    issue_path_grant(state.inner(), path, PathGrantKind::Document).map(Some)
}

/// Whether the document a phone reader was in should come back on launch: only
/// on phones, never when the launch itself carried documents ("Open with" /
/// "Share to" wins), and never for a file that is gone (it is not recreated,
/// listed or probed).
fn resume_target(
    phone: bool,
    launched_with_items: bool,
    remembered: Option<PathBuf>,
) -> Option<PathBuf> {
    if !phone || launched_with_items {
        return None;
    }
    remembered.filter(|path| path.is_file() && security::is_document(path))
}

/// Launch with nothing to open (phones): the document the reader was in, as the
/// same one-use grant Recent hands out. The remembered path is only a hint; it
/// is re-checked here (still a remembered recent or pinned file, still present,
/// still Markdown) exactly like a click on a recent entry.
#[tauri::command]
pub async fn resume_last_document(
    app: AppHandle,
    state: State<'_, SharedState>,
) -> Result<Option<PathGrant>, CommandError> {
    let launched_with_items = app
        .try_state::<crate::mobile_intents::IncomingDocuments>()
        .is_some_and(|incoming| incoming.launched_with_items());
    let target = {
        let app = app.clone();
        run_blocking(move || {
            let remembered = crate::settings::resume_document(&app)?;
            Ok(resume_target(cfg!(mobile), launched_with_items, remembered))
        })
        .await?
    };
    let Some(path) = target else {
        return Ok(None);
    };
    issue_recent_document_grant(app, state, crate::display_path::display_string(&path)).await
}

pub fn issue_asset_drop_grants(state: &SharedState, paths: Vec<PathBuf>) -> Vec<AssetDropGrant> {
    paths
        .into_iter()
        .filter(|path| path.is_file())
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?.to_owned();
            let grant = issue_path_grant(state, path, PathGrantKind::AssetDrop).ok()?;
            Some(AssetDropGrant {
                token: grant.token,
                name,
            })
        })
        .collect()
}

/// Show the native picker. On desktop the selection is a filesystem path. On
/// mobile it is a content URI / security-scoped URL, which is copied into
/// private app storage (open) or staged as a private Save As target (save);
/// the returned path is then fed through the normal grant flow. A selection
/// that cannot be used is an error, never a silent "cancelled".
///
/// `location` is an id from `list_storage_locations`; the dialog then starts in
/// that folder. It is only a starting point, the user still chooses.
pub(crate) async fn choose_file(
    app: AppHandle,
    location: Option<String>,
    title: &'static str,
    filter: Option<(&'static str, &'static [&'static str])>,
    file_name: Option<String>,
    save: bool,
    kind: crate::mobile_files::ImportKind,
) -> Result<Option<PathBuf>, CommandError> {
    #[cfg(desktop)]
    let _ = kind;
    #[cfg(mobile)]
    let _ = &location;
    // Android: the dialog plugin maps filter extensions to MIME types, drops the
    // ones the device does not know and then offers `*/*` (every file). Open
    // Markdown therefore uses the app's own picker, which sends an explicit MIME
    // list and checks the chosen display name in Rust. Save As, other imports
    // and iOS keep the dialog plugin.
    #[cfg(target_os = "android")]
    if !save && kind == crate::mobile_files::ImportKind::Markdown {
        return tauri::async_runtime::spawn_blocking(move || {
            crate::mobile_intents::pick_markdown_document(&app)
        })
        .await
        .map_err(|error| CommandError::Message(format!("file dialog failed: {error}")))?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(mobile)]
        let suggested_name = file_name.clone();
        let mut dialog = app.dialog().file().set_title(title);
        #[cfg(desktop)]
        if let Some(folder) = location.as_deref().and_then(crate::cloud_folders::resolve) {
            dialog = dialog.set_directory(folder);
        }
        if let Some((name, extensions)) = filter {
            dialog = dialog.add_filter(name, extensions);
        }
        if let Some(file_name) = file_name {
            dialog = dialog.set_file_name(file_name);
        }
        let selected = if save {
            dialog.blocking_save_file()
        } else {
            dialog.blocking_pick_file()
        };
        #[cfg(desktop)]
        {
            Ok(selected.and_then(|path| path.into_path().ok()))
        }
        #[cfg(mobile)]
        {
            let Some(selected) = selected else {
                return Ok(None); // the user cancelled
            };
            if save {
                crate::mobile_files::begin_export(&app, selected, suggested_name.as_deref())
            } else {
                crate::mobile_files::import_selection(&app, selected, kind)
            }
            .map(Some)
        }
    })
    .await
    .map_err(|error| CommandError::Message(format!("file dialog failed: {error}")))?
}

#[tauri::command]
pub async fn pick_markdown_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    location: Option<String>,
) -> Result<Option<PathGrant>, CommandError> {
    let Some(path) = choose_file(
        app,
        location,
        "Open a document",
        Some(("Documents", crate::convert_commands::PICKER_EXTENSIONS)),
        None,
        false,
        crate::mobile_files::ImportKind::Markdown,
    )
    .await?
    else {
        return Ok(None);
    };
    let path = security::canonical_existing(&path.to_string_lossy())?;
    let Some(kind) = crate::convert_commands::grant_kind(&path) else {
        return Err(CommandError::Message(
            "This kind of file cannot be opened here.".into(),
        ));
    };
    issue_path_grant(state.inner(), path, kind).map(Some)
}

/// Android and iOS return content URIs or security-scoped bookmarks, not
/// filesystem paths, and the dialog plugin has no folder picker there. A
/// workspace needs a storage adapter first (see mobile_todo.md, P2).
#[cfg(mobile)]
#[tauri::command]
pub async fn pick_workspace_path(
    _app: AppHandle,
    _state: State<'_, SharedState>,
    _location: Option<String>,
) -> Result<Option<PathGrant>, CommandError> {
    Err(CommandError::Message(
        "Opening a workspace folder is not available on mobile yet.".into(),
    ))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn pick_workspace_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    location: Option<String>,
) -> Result<Option<PathGrant>, CommandError> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_title("Open Workspace");
        if let Some(folder) = location.as_deref().and_then(crate::cloud_folders::resolve) {
            dialog = dialog.set_directory(folder);
        }
        dialog
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
    })
    .await
    .map_err(|error| CommandError::Message(format!("folder dialog failed: {error}")))?;
    let Some(path) = selected else {
        return Ok(None);
    };
    let path = security::canonical_workspace(&path.to_string_lossy())?;
    issue_path_grant(state.inner(), path, PathGrantKind::Workspace).map(Some)
}

#[tauri::command]
pub async fn pick_import_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    kind: String,
) -> Result<Option<PathGrant>, CommandError> {
    let (name, extensions, import_kind) = match kind.as_str() {
        "html" => (
            "HTML",
            &["html", "htm"][..],
            crate::mobile_files::ImportKind::Html,
        ),
        "docx" => (
            "Word document",
            &["docx"][..],
            crate::mobile_files::ImportKind::Docx,
        ),
        _ => return Err(CommandError::Message("unsupported import type".into())),
    };
    let Some(path) = choose_file(
        app,
        None,
        "Import document",
        Some((name, extensions)),
        None,
        false,
        import_kind,
    )
    .await?
    else {
        return Ok(None);
    };
    let path = security::canonical_existing(&path.to_string_lossy())?;
    issue_path_grant(state.inner(), path, PathGrantKind::Import).map(Some)
}

#[tauri::command]
pub async fn pick_image_path(
    app: AppHandle,
    state: State<'_, SharedState>,
) -> Result<Option<PathGrant>, CommandError> {
    let Some(path) = choose_file(
        app,
        None,
        "Choose a picture",
        Some((
            "Images",
            &["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"],
        )),
        None,
        false,
        crate::mobile_files::ImportKind::Image,
    )
    .await?
    else {
        return Ok(None);
    };
    let path = security::canonical_existing(&path.to_string_lossy())?;
    validated_dropped_image(&path)?;
    issue_path_grant(state.inner(), path, PathGrantKind::AssetPick).map(Some)
}

#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    file_name: String,
    location: Option<String>,
) -> Result<Option<PathGrant>, CommandError> {
    // Dialogs save under the first filter's extension, so the suggested type
    // goes first and the others stay available.
    let suggested = Path::new(&file_name);
    let filter: (&'static str, &'static [&'static str]) = if crate::textpack::is_slate(suggested) {
        (
            "Slate or Markdown",
            &["slate", "md", "markdown", "mdown", "mkdown", "textpack"],
        )
    } else if crate::textpack::is_pack(suggested) {
        (
            "TextPack, Slate or Markdown",
            &["textpack", "slate", "md", "markdown", "mdown", "mkdown"],
        )
    } else {
        (
            "Markdown or Slate",
            &["md", "markdown", "mdown", "mkdown", "slate", "textpack"],
        )
    };
    let Some(path) = choose_file(
        app,
        location,
        "Save As",
        Some(filter),
        Some(file_name),
        true,
        crate::mobile_files::ImportKind::Markdown,
    )
    .await?
    else {
        return Ok(None);
    };
    let target = resolve_save_target(&with_default_markdown_extension(path))?;
    if !security::is_document(&target) {
        return Err(CommandError::Message(
            "Save As requires a Markdown or Slate file name.".into(),
        ));
    }
    issue_path_grant(state.inner(), target, PathGrantKind::Save).map(Some)
}

/// A file name (existing or not) in an existing, canonical folder.
pub(crate) fn resolve_save_target(path: &Path) -> Result<PathBuf, CommandError> {
    let file_name = path
        .file_name()
        .ok_or_else(|| CommandError::Message("Save As requires a file name.".into()))?;
    let parent = path
        .parent()
        .ok_or_else(|| CommandError::Message("Save As requires a destination folder.".into()))?
        .canonicalize()
        .map_err(|error| {
            CommandError::Message(format!("cannot resolve destination folder: {error}"))
        })?;
    Ok(parent.join(file_name))
}

/// Choose where an exported copy goes. The grant only allows writing that one
/// file, and only with the extension of the chosen format.
#[tauri::command]
pub async fn pick_export_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    file_name: String,
    format: String,
) -> Result<Option<PathGrant>, CommandError> {
    let (title, label, extensions): (&'static str, &'static str, &'static [&'static str]) =
        match format.as_str() {
            "slate" => ("Export Slate document", "Slate document", &["slate"]),
            "textpack" => ("Export TextPack", "TextPack bundle", &["textpack"]),
            "html" => ("Export HTML", "Web page", &["html", "htm"]),
            _ => return Err(CommandError::Invalid("unsupported export format".into())),
        };
    let Some(mut path) = choose_file(
        app,
        None,
        title,
        Some((label, extensions)),
        Some(file_name),
        true,
        crate::mobile_files::ImportKind::Markdown,
    )
    .await?
    else {
        return Ok(None);
    };
    // Mobile targets are private staging paths; the provider owns the name.
    if cfg!(desktop) {
        let has_extension = path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| extensions.contains(&value.to_ascii_lowercase().as_str()));
        if !has_extension {
            let mut name = path.file_name().unwrap_or_default().to_os_string();
            name.push(format!(".{}", extensions[0]));
            path.set_file_name(name);
        }
    }
    let target = resolve_save_target(&path)?;
    issue_path_grant(state.inner(), target, PathGrantKind::Export).map(Some)
}

#[tauri::command]
pub async fn open_document_grant(
    app: AppHandle,
    state: State<'_, SharedState>,
    token: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let path = take_path_grant(state.inner(), token, PathGrantKind::Document)?;
    #[cfg(mobile)]
    let (refresh_app, copy) = (app.clone(), path.clone());
    let opened = open_path(app, state, path, profile, compatibility_target).await?;
    // The document shows at once; a newer original replaces it when it arrives.
    #[cfg(mobile)]
    crate::mobile_files::spawn_refresh(refresh_app, opened.id.clone(), copy);
    crate::render_frame::response_for_opened(&opened)
}

#[tauri::command]
pub async fn open_workspace_grant(
    app: AppHandle,
    state: State<'_, SharedState>,
    token: String,
    max_depth: Option<u32>,
) -> Result<WorkspaceInfo, CommandError> {
    let path = take_path_grant(state.inner(), token, PathGrantKind::Workspace)?;
    open_workspace(app, state, path.to_string_lossy().into_owned(), max_depth).await
}

/// Read an imported file as raw bytes. The response is sent as a binary IPC
/// payload instead of a JSON number array (up to 30 MB).
#[tauri::command]
pub async fn read_import_grant(
    app: AppHandle,
    token: String,
) -> Result<tauri::ipc::Response, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let path = take_path_grant(state.inner(), token, PathGrantKind::Import)?;
        read_import_file(path).map(tauri::ipc::Response::new)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn save_as_names_without_an_extension_become_markdown() {
        let md = |name: &str| with_default_markdown_extension(PathBuf::from(name));
        assert_eq!(md("dir/notes"), PathBuf::from("dir/notes.md"));
        assert_eq!(md("dir/notes.md"), PathBuf::from("dir/notes.md"));
        assert_eq!(
            md("dir/notes.markdown"),
            PathBuf::from("dir/notes.markdown")
        );
        // An extension the user chose is respected (and later rejected by is_markdown).
        assert_eq!(md("dir/report.txt"), PathBuf::from("dir/report.txt"));
        assert_eq!(md("dir/v1.2 notes"), PathBuf::from("dir/v1.2 notes"));
        assert!(security::is_markdown(&md("dir/notes")));
    }

    #[test]
    fn resume_only_returns_an_existing_markdown_file_on_a_phone_without_a_launch_intent() {
        let dir = tempdir().unwrap();
        let note = dir.path().join("note.md");
        std::fs::write(&note, "x").unwrap();
        let text = dir.path().join("note.txt");
        std::fs::write(&text, "x").unwrap();
        assert_eq!(
            resume_target(true, false, Some(note.clone())),
            Some(note.clone())
        );
        assert_eq!(resume_target(true, false, None), None);
        // Desktop keeps its own launch behaviour.
        assert_eq!(resume_target(false, false, Some(note.clone())), None);
        // An Open-with / Share launch wins.
        assert_eq!(resume_target(true, true, Some(note.clone())), None);
        // Gone or not Markdown: nothing is restored.
        std::fs::remove_file(&note).unwrap();
        assert_eq!(resume_target(true, false, Some(note)), None);
        assert_eq!(resume_target(true, false, Some(text)), None);
    }

    #[cfg(desktop)]
    #[test]
    fn second_instance_arguments_resolve_against_the_callers_directory() {
        let cwd = Path::new("/elsewhere");
        let args = resolve_launch_args(
            cwd,
            ["notes.md", "--flag", "/abs/doc.md", "sub/doc.md", ""].map(str::to_owned),
        );
        assert_eq!(
            args[0],
            Path::new("/elsewhere").join("notes.md").to_string_lossy()
        );
        assert_eq!(args[1], "--flag");
        assert_eq!(args[2], "/abs/doc.md");
        assert_eq!(
            args[3],
            Path::new("/elsewhere").join("sub/doc.md").to_string_lossy()
        );
        assert_eq!(args[4], "");
        // End to end: a relative document name is found in the caller's folder.
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("here.md"), "# here").unwrap();
        let state = initial_state();
        let grants = startup_path_grants(
            &state,
            resolve_launch_args(dir.path(), ["here.md".to_owned()]),
        );
        assert_eq!(grants.len(), 1);
        assert_eq!(grants[0].kind, "document");
    }

    #[test]
    fn path_grants_are_single_use_and_type_bound() {
        let state = initial_state();
        let grant = issue_path_grant(
            &state,
            PathBuf::from("C:/notes/example.md"),
            PathGrantKind::Document,
        )
        .unwrap();
        assert!(take_path_grant(&state, grant.token.clone(), PathGrantKind::Save).is_err());
        assert!(take_path_grant(&state, grant.token.clone(), PathGrantKind::Document).is_ok());
        assert!(take_path_grant(&state, grant.token, PathGrantKind::Document).is_err());
    }

    #[test]
    fn import_reader_rejects_oversized_files_before_loading_them() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("large.html");
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_IMPORT_BYTES + 1).unwrap();

        let error = read_import_file(path).unwrap_err();
        assert!(error.to_string().contains("30 MB safety limit"));
    }

    #[test]
    fn a_full_grant_table_evicts_only_the_oldest_grant() {
        let mut grants = HashMap::new();
        let start = Instant::now();
        for index in 0..MAX_PATH_GRANTS {
            insert_path_grant(
                &mut grants,
                format!("t{index}"),
                PathBuf::from(format!("{index}.md")),
                PathGrantKind::Document,
                start + Duration::from_millis(index as u64),
            );
        }
        assert_eq!(grants.len(), MAX_PATH_GRANTS);
        insert_path_grant(
            &mut grants,
            "fresh".into(),
            PathBuf::from("fresh.md"),
            PathGrantKind::Document,
            start + Duration::from_millis(1000),
        );
        assert_eq!(grants.len(), MAX_PATH_GRANTS);
        assert!(!grants.contains_key("t0"), "the oldest grant is evicted");
        assert!(grants.contains_key("t1"), "pending grants are not wiped");
        assert!(grants.contains_key("fresh"));
    }

    #[test]
    fn expired_grants_are_dropped_on_issue_and_rejected_on_use() {
        let mut grants = HashMap::new();
        let start = Instant::now();
        insert_path_grant(
            &mut grants,
            "old".into(),
            PathBuf::from("old.md"),
            PathGrantKind::Document,
            start,
        );
        insert_path_grant(
            &mut grants,
            "new".into(),
            PathBuf::from("new.md"),
            PathGrantKind::Document,
            start + PATH_GRANT_TTL + Duration::from_secs(1),
        );
        assert!(!grants.contains_key("old"));
        assert!(grants.contains_key("new"));

        let state = initial_state();
        lock_state(&state).path_grants.insert(
            "stale".into(),
            PathGrantEntry {
                path: PathBuf::from("stale.md"),
                kind: PathGrantKind::Document,
                issued: Instant::now() - PATH_GRANT_TTL - Duration::from_secs(1),
            },
        );
        assert!(matches!(
            take_path_grant(&state, "stale".into(), PathGrantKind::Document),
            Err(CommandError::NotOpen(_))
        ));
    }

    #[test]
    fn a_grant_of_the_wrong_kind_is_not_consumed() {
        let state = initial_state();
        let grant =
            issue_path_grant(&state, PathBuf::from("a.md"), PathGrantKind::Document).unwrap();
        assert!(take_path_grant(&state, grant.token.clone(), PathGrantKind::Workspace).is_err());
        assert!(take_path_grant(&state, grant.token, PathGrantKind::Document).is_ok());
    }
}
