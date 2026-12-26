use super::*;
use crate::asset_ops::{
    MAX_MEDIA_BYTES, asset_folder_paths, copy_image_source, image_target_byte_range,
    local_asset_candidate, normalize_image_extension, opened_document_record, read_bounded_image,
    rollback_created_assets, validated_dropped_image, write_asset_file, write_asset_file_with_path,
};
use crate::model::{AssetResult, ConsolidateAssetsResult, DroppedImageInfo, StagedAssetResult};
use crate::security;
use crate::workspace_scan::stable_id;
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_log::log;
use uuid::Uuid;

/// Local references that must never be resolved against the filesystem: empty,
/// fragment-only, and any URL scheme (remote, `file:`, inline, or script).
pub(crate) fn is_non_local_reference(target: &str) -> bool {
    let target = target.trim();
    let lower = target.to_ascii_lowercase();
    target.is_empty()
        || target.starts_with('#')
        || [
            "http://",
            "https://",
            "mailto:",
            "tel:",
            "file:",
            "data:",
            "javascript:",
            "vbscript:",
        ]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

fn clean_reference(target: &str) -> &str {
    target.split(['#', '?']).next().unwrap_or_default().trim()
}

fn workspace_root_for(state: &SharedState, record: &StoredDocument) -> PathBuf {
    record
        .workspace_id
        .as_ref()
        .and_then(|id| lock_state(state).workspaces.get(id).cloned())
        .map(|workspace| workspace.root)
        .unwrap_or_else(|| record.path.parent().unwrap_or(Path::new(".")).to_path_buf())
}

#[tauri::command]
pub async fn resolve_asset(
    app: AppHandle,
    document_id: String,
    target: String,
) -> Result<AssetResult, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        resolve_asset_inner(state.inner(), &document_id, &target)
    })
    .await
}

fn resolve_asset_inner(
    state: &SharedState,
    document_id: &str,
    target: &str,
) -> Result<AssetResult, CommandError> {
    let record = document_record(state, document_id)?;
    let root = workspace_root_for(state, &record);
    let base = record.path.parent().unwrap_or(Path::new("."));
    let canonical = crate::asset_ops::resolve_local_reference(
        base,
        record.workspace_id.as_ref().map(|_| root.as_path()),
        target,
    )?;
    let bytes = read_bounded_image(&canonical)?;
    let mime = mime_guess::from_path(&canonical)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    if !mime.starts_with("image/") {
        return Err(CommandError::Invalid(
            "only image assets can be rendered".into(),
        ));
    }
    Ok(AssetResult {
        asset_id: stable_id(&canonical.to_string_lossy()),
        data_uri: format!("data:{mime};base64,{}", BASE64.encode(bytes)),
        mime,
    })
}

#[tauri::command]
pub async fn resolve_media_asset(
    app: AppHandle,
    document_id: String,
    target: String,
) -> Result<AssetResult, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        resolve_media_asset_inner(state.inner(), &document_id, &target)
    })
    .await
}

fn resolve_media_asset_inner(
    state: &SharedState,
    document_id: &str,
    target: &str,
) -> Result<AssetResult, CommandError> {
    let record = opened_document_record(state, document_id)?;
    if is_non_local_reference(clean_reference(target)) {
        return Err(CommandError::Invalid(
            "only document-relative video assets can be resolved locally".into(),
        ));
    }
    let root = workspace_root_for(state, &record);
    let canonical = crate::asset_ops::resolve_local_reference(
        record.path.parent().unwrap_or(Path::new(".")),
        record.workspace_id.as_ref().map(|_| root.as_path()),
        target,
    )?;
    let mime = mime_guess::from_path(&canonical)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    if !mime.starts_with("video/") {
        return Err(CommandError::Invalid(
            "only video assets can be rendered".into(),
        ));
    }
    let stream_url = crate::media_stream::grant(state, document_id, &canonical, &root, &mime)?;
    Ok(AssetResult {
        asset_id: stable_id(&canonical.to_string_lossy()),
        data_uri: stream_url,
        mime,
    })
}

/// Reveal a local image asset in the user's file manager without exposing a
/// filesystem path to the webview. The target is re-resolved against the
/// currently-open document and workspace on every call so stale UI state
/// cannot widen the authorized path boundary.
#[tauri::command]
pub async fn reveal_asset(
    app: AppHandle,
    document_id: String,
    target: String,
) -> Result<(), CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        reveal_asset_inner(&app, state.inner(), &document_id, &target)
    })
    .await
}

fn reveal_asset_inner(
    app: &AppHandle,
    state: &SharedState,
    document_id: &str,
    target: &str,
) -> Result<(), CommandError> {
    let (document_dir, workspace_root) = lint_context(state, document_id)
        .ok_or_else(|| CommandError::NotOpen("document is no longer open".into()))?;
    let clean_target = clean_reference(target);
    if is_non_local_reference(clean_target) {
        return Err(CommandError::Invalid(
            "only local image assets can be revealed".into(),
        ));
    }
    let candidate = local_asset_candidate(&document_dir, workspace_root.as_deref(), clean_target)
        .ok_or_else(|| {
        CommandError::PathDenied("asset is outside the authorized document or workspace".into())
    })?;
    let canonical = security::canonical_existing(&candidate.to_string_lossy())
        .map_err(|error| CommandError::Io(format!("asset is unavailable: {error}")))?;
    let canonical_document_dir = fs::canonicalize(&document_dir)
        .map_err(|error| CommandError::Io(format!("document folder is unavailable: {error}")))?;
    let canonical_workspace_root = workspace_root
        .as_deref()
        .map(fs::canonicalize)
        .transpose()
        .map_err(|error| CommandError::Io(format!("workspace is unavailable: {error}")))?;
    let inside_document = canonical.starts_with(&canonical_document_dir);
    let inside_workspace = canonical_workspace_root
        .as_deref()
        .is_some_and(|root| canonical.starts_with(root));
    if !inside_document && !inside_workspace {
        return Err(CommandError::PathDenied(
            "asset escapes the authorized document or workspace".into(),
        ));
    }
    let mime = mime_guess::from_path(&canonical)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    if !mime.starts_with("image/") || mime == "image/svg+xml" {
        return Err(CommandError::Invalid(
            "only supported non-SVG image assets can be revealed".into(),
        ));
    }
    app.opener()
        .reveal_item_in_dir(crate::display_path::reveal_path(&canonical))
        .map_err(|error| CommandError::Io(format!("could not reveal asset: {error}")))
}

/// Limits and labels for one kind of remote media preview.
struct RemoteFetchSpec {
    accept: &'static str,
    mime_prefix: &'static str,
    max_bytes: u64,
    timeout: Duration,
    noun: &'static str,
    limit_message: &'static str,
}

const REMOTE_IMAGE: RemoteFetchSpec = RemoteFetchSpec {
    accept: "image/avif,image/webp,image/apng,image/*;q=0.9",
    mime_prefix: "image/",
    max_bytes: 8 * 1024 * 1024,
    timeout: Duration::from_secs(8),
    noun: "image",
    limit_message: "remote image exceeds the 8 MB safety limit",
};

const REMOTE_VIDEO: RemoteFetchSpec = RemoteFetchSpec {
    accept: "video/mp4,video/webm,video/ogg,video/*;q=0.9",
    mime_prefix: "video/",
    max_bytes: MAX_MEDIA_BYTES,
    timeout: Duration::from_secs(12),
    noun: "video",
    limit_message: "remote video exceeds the 32 MB preview safety limit",
};

#[tauri::command]
pub async fn fetch_remote_asset(url: String) -> Result<AssetResult, CommandError> {
    fetch_remote_data_uri(url, &REMOTE_IMAGE).await
}

#[tauri::command]
pub async fn fetch_remote_media(url: String) -> Result<AssetResult, CommandError> {
    fetch_remote_data_uri(url, &REMOTE_VIDEO).await
}

/// Download one image for an offline bundle: `(mime, bytes)`.
pub(crate) async fn fetch_remote_image(url: String) -> Result<(String, Vec<u8>), CommandError> {
    fetch_remote_bytes(url, &REMOTE_IMAGE).await
}

async fn fetch_remote_data_uri(
    url: String,
    spec: &RemoteFetchSpec,
) -> Result<AssetResult, CommandError> {
    let asset_id = stable_id(&url);
    let (mime, bytes) = fetch_remote_bytes(url, spec).await?;
    run_blocking(move || {
        Ok(AssetResult {
            asset_id,
            data_uri: format!("data:{mime};base64,{}", BASE64.encode(bytes)),
            mime,
        })
    })
    .await
}

/// Fetch one remote resource without blocking the main thread. DNS is
/// resolved once (off the async executor) and the validated address is pinned
/// into the client; redirects are refused so the first validation holds.
async fn fetch_remote_bytes(
    url: String,
    spec: &RemoteFetchSpec,
) -> Result<(String, Vec<u8>), CommandError> {
    let target = {
        let url = url.clone();
        run_blocking(move || {
            security::resolve_remote_target(&url)
                .map_err(|error| CommandError::Network(error.to_string()))
        })
        .await?
    };
    let mut builder = crate::remote_tls::apply(reqwest::Client::builder())
        .timeout(spec.timeout)
        .redirect(reqwest::redirect::Policy::none());
    if let Some((domain, address)) = &target.pinned {
        builder = builder.resolve(domain, *address);
    }
    let client = builder
        .build()
        .map_err(|error| CommandError::Network(error.to_string()))?;
    let mut response = client
        .get(target.url)
        .header("accept", spec.accept)
        .send()
        .await
        .map_err(|error| {
            log::warn!("remote {} request failed: {error}", spec.noun);
            CommandError::Network(format!("remote {} failed: {error}", spec.noun))
        })?;
    if !response.status().is_success() {
        return Err(CommandError::Network(format!(
            "remote {} returned {}",
            spec.noun,
            response.status()
        )));
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if !mime.starts_with(spec.mime_prefix) {
        return Err(CommandError::Invalid(format!(
            "remote resource is not a supported {}",
            spec.noun
        )));
    }
    if response.content_length().unwrap_or(0) > spec.max_bytes {
        return Err(CommandError::TooLarge(spec.limit_message.into()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| CommandError::Network(error.to_string()))?
    {
        if bytes.len() as u64 + chunk.len() as u64 > spec.max_bytes {
            return Err(CommandError::TooLarge(spec.limit_message.into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((mime, bytes))
}

/// Decode a request header written by the frontend with `encodeURIComponent`.
pub(crate) fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let (Some(high), Some(low)) = (
                (bytes[index + 1] as char).to_digit(16),
                (bytes[index + 2] as char).to_digit(16),
            )
        {
            decoded.push((high * 16 + low) as u8);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn header_text(headers: &tauri::http::HeaderMap, name: &str) -> Result<String, CommandError> {
    let raw = headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| CommandError::Invalid(format!("missing request header {name}")))?;
    Ok(percent_decode(raw))
}

/// Clipboard image upload. The image bytes arrive as the raw IPC request body
/// (no JSON number array); `documentId`, `extension`, and `assetFolder` are
/// percent-encoded request headers.
#[tauri::command]
pub async fn save_clipboard_image(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<StagedAssetResult, CommandError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::Invalid(
            "clipboard image must be sent as a binary body".into(),
        ));
    };
    let bytes = bytes.clone();
    let document_id = header_text(request.headers(), "documentid")?;
    let extension = header_text(request.headers(), "extension")?;
    let asset_folder = header_text(request.headers(), "assetfolder")?;
    run_blocking(move || {
        let state = app.state::<SharedState>();
        save_clipboard_image_inner(
            state.inner(),
            &document_id,
            bytes,
            &extension,
            &asset_folder,
        )
    })
    .await
}

fn save_clipboard_image_inner(
    state: &SharedState,
    document_id: &str,
    bytes: Vec<u8>,
    extension: &str,
    asset_folder: &str,
) -> Result<StagedAssetResult, CommandError> {
    let record = opened_document_record(state, document_id)?;
    if bytes.len() > 20 * 1024 * 1024 {
        return Err(CommandError::TooLarge(
            "image exceeds the 20 MB safety limit".into(),
        ));
    }
    let extension = normalize_image_extension(extension, &bytes)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let (relative_path, path) = write_asset_file_with_path(
        &record,
        asset_folder,
        &format!("paste-{stamp}"),
        &extension,
        &bytes,
    )?;
    stage_asset_path(state, &record, relative_path, path)
}

#[tauri::command]
pub async fn copy_dropped_image(
    app: AppHandle,
    document_id: String,
    grant_token: String,
    asset_folder: String,
) -> Result<StagedAssetResult, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let record = opened_document_record(state.inner(), &document_id)?;
        let source = take_path_grant(state.inner(), grant_token, PathGrantKind::AssetDrop)?;
        stage_copied_image(state.inner(), &record, &document_id, &source, &asset_folder)
    })
    .await
}

#[tauri::command]
pub async fn copy_selected_image(
    app: AppHandle,
    document_id: String,
    grant_token: String,
    asset_folder: String,
) -> Result<StagedAssetResult, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let record = opened_document_record(state.inner(), &document_id)?;
        let source = take_path_grant(state.inner(), grant_token, PathGrantKind::AssetPick)?;
        stage_copied_image(state.inner(), &record, &document_id, &source, &asset_folder)
    })
    .await
}

fn stage_copied_image(
    state: &SharedState,
    record: &StoredDocument,
    document_id: &str,
    source: &Path,
    asset_folder: &str,
) -> Result<StagedAssetResult, CommandError> {
    let (relative_path, path) = copy_image_source(record, source, asset_folder)?;
    debug_assert_eq!(record.id, document_id);
    stage_asset_path(state, record, relative_path, path)
}

fn stage_asset_path(
    state: &SharedState,
    record: &StoredDocument,
    relative_path: String,
    path: PathBuf,
) -> Result<StagedAssetResult, CommandError> {
    let document_dir = match record.path.parent() {
        Some(parent) => match fs::canonicalize(parent) {
            Ok(path) => path,
            Err(error) => {
                remove_file_logged(&path);
                return Err(CommandError::Message(format!(
                    "cannot resolve document folder: {error}"
                )));
            }
        },
        None => {
            remove_file_logged(&path);
            return Err(CommandError::Message(
                "document folder is unavailable".into(),
            ));
        }
    };
    let cleanup_token = Uuid::new_v4().to_string();
    let registered = {
        let mut state = lock_state(state);
        if state.staged_assets.len() >= 256 {
            Err(CommandError::Unavailable(
                "too many pending asset operations; finish or cancel an existing image operation"
                    .into(),
            ))
        } else {
            state.staged_assets.insert(
                cleanup_token.clone(),
                StagedAsset {
                    document_id: record.id.clone(),
                    document_dir,
                    path: path.clone(),
                },
            );
            Ok(())
        }
    };
    if let Err(error) = registered {
        remove_file_logged(path);
        return Err(error);
    }
    Ok(StagedAssetResult {
        relative_path,
        cleanup_token,
    })
}

fn take_staged_asset(
    state: &SharedState,
    document_id: &str,
    cleanup_token: &str,
) -> Result<StagedAsset, CommandError> {
    let mut state = lock_state(state);
    let staged = state
        .staged_assets
        .get(cleanup_token)
        .cloned()
        .ok_or_else(|| {
            CommandError::Message("asset operation expired or was already completed".into())
        })?;
    if staged.document_id != document_id {
        return Err(CommandError::Message(
            "asset operation does not belong to this document".into(),
        ));
    }
    state.staged_assets.remove(cleanup_token);
    Ok(staged)
}

#[tauri::command]
pub fn commit_staged_asset(
    state: State<'_, SharedState>,
    document_id: String,
    cleanup_token: String,
) -> Result<(), CommandError> {
    let _ = take_staged_asset(state.inner(), &document_id, &cleanup_token)?;
    Ok(())
}

#[tauri::command]
pub fn discard_staged_asset(
    state: State<'_, SharedState>,
    document_id: String,
    cleanup_token: String,
) -> Result<(), CommandError> {
    let staged = take_staged_asset(state.inner(), &document_id, &cleanup_token)?;
    remove_staged_asset_file(&staged)
}

pub(crate) fn remove_staged_asset_file(staged: &StagedAsset) -> Result<(), CommandError> {
    if !staged.path.exists() {
        return Ok(());
    }
    let canonical = staged
        .path
        .canonicalize()
        .map_err(|error| CommandError::Message(format!("cannot resolve staged asset: {error}")))?;
    if !canonical.starts_with(&staged.document_dir) {
        return Err(CommandError::Message(
            "staged asset is outside the document folder".into(),
        ));
    }
    fs::remove_file(canonical).map_err(|error| CommandError::Message(error.to_string()))?;
    Ok(())
}

#[tauri::command]
pub async fn inspect_dropped_image(
    app: AppHandle,
    document_id: String,
    grant_token: String,
    asset_folder: String,
) -> Result<DroppedImageInfo, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        inspect_dropped_image_inner(state.inner(), &document_id, &grant_token, &asset_folder)
    })
    .await
}

fn inspect_dropped_image_inner(
    state: &SharedState,
    document_id: &str,
    grant_token: &str,
    asset_folder: &str,
) -> Result<DroppedImageInfo, CommandError> {
    let record = opened_document_record(state, document_id)?;
    let source = peek_path_grant(state, grant_token, PathGrantKind::AssetDrop)?;
    let source = security::canonical_existing(&source.to_string_lossy())
        .map_err(|error| CommandError::Message(error.to_string()))?;
    let (_, bytes) = validated_dropped_image(&source)?;
    let (_, asset_dir, _) = asset_folder_paths(&record, asset_folder)?;
    let name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("image")
        .to_owned();
    Ok(DroppedImageInfo {
        name,
        bytes: bytes.len() as u64,
        already_in_asset_folder: source.starts_with(asset_dir),
    })
}

#[tauri::command]
pub async fn link_dropped_image(
    app: AppHandle,
    document_id: String,
    grant_token: String,
    asset_folder: String,
) -> Result<String, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        link_dropped_image_inner(state.inner(), &document_id, grant_token, &asset_folder)
    })
    .await
}

fn link_dropped_image_inner(
    state: &SharedState,
    document_id: &str,
    grant_token: String,
    asset_folder: &str,
) -> Result<String, CommandError> {
    let record = opened_document_record(state, document_id)?;
    let source = take_path_grant(state, grant_token, PathGrantKind::AssetDrop)?;
    let source = security::canonical_existing(&source.to_string_lossy())
        .map_err(|error| CommandError::Message(error.to_string()))?;
    let (_, bytes) = validated_dropped_image(&source)?;
    let (document_dir, asset_dir, _) = asset_folder_paths(&record, asset_folder)?;
    if !source.starts_with(&asset_dir) {
        return Err(CommandError::Message(
            "link-in-place is available only for files already inside the asset folder".into(),
        ));
    }
    if bytes.is_empty() {
        return Err(CommandError::Message("dropped image is empty".into()));
    }
    let relative = source
        .strip_prefix(document_dir)
        .map_err(|_| CommandError::Message("asset path is not document-relative".into()))?;
    Ok(relative.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
pub fn discard_dropped_image(
    state: State<'_, SharedState>,
    grant_token: String,
) -> Result<(), CommandError> {
    let _ = take_path_grant(state.inner(), grant_token, PathGrantKind::AssetDrop)?;
    Ok(())
}

pub(crate) fn consolidate_source_image_references(
    record: &StoredDocument,
    source: &str,
    profile: &str,
    asset_folder: &str,
    workspace_root: Option<&Path>,
) -> Result<ConsolidateAssetsResult, CommandError> {
    let rendered = markdown::render(source, profile);
    let (document_dir, asset_dir, _) = asset_folder_paths(record, asset_folder)?;
    let workspace_root =
        workspace_root.map(|root| fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    let mut result = ConsolidateAssetsResult {
        source: source.to_owned(),
        copied: Vec::new(),
        missing: Vec::new(),
        skipped: Vec::new(),
    };
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    let mut known_assets: HashMap<PathBuf, String> = HashMap::new();
    let mut created_files: Vec<PathBuf> = Vec::new();

    for span in rendered
        .source_map
        .spans
        .iter()
        .filter(|span| span.kind == "image")
    {
        let Some(raw_target) = span.attrs.get("src").and_then(|value| value.as_str()) else {
            continue;
        };
        let target = clean_reference(raw_target);
        if is_non_local_reference(target) {
            continue;
        }
        let Some(candidate) =
            local_asset_candidate(&document_dir, workspace_root.as_deref(), target)
        else {
            result
                .skipped
                .push(format!("{target} (not a safe local path)"));
            continue;
        };
        let canonical = match fs::canonicalize(&candidate) {
            Ok(path) => path,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                result.missing.push(target.to_owned());
                continue;
            }
            Err(error) => {
                result.skipped.push(format!("{target} ({error})"));
                continue;
            }
        };
        if !canonical.starts_with(&document_dir)
            && !workspace_root
                .as_deref()
                .is_some_and(|root| canonical.starts_with(root))
        {
            result
                .skipped
                .push(format!("{target} (resolves outside the workspace)"));
            continue;
        }
        let metadata = fs::metadata(&canonical).map_err(|error| {
            CommandError::Message(format!(
                "cannot inspect referenced image {target:?}: {error}"
            ))
        })?;
        if metadata.len() > 20 * 1024 * 1024 {
            result
                .skipped
                .push(format!("{target} (exceeds the 20 MB app limit)"));
            continue;
        }
        let Some((from, to)) = image_target_byte_range(source, span, target) else {
            result.skipped.push(format!(
                "{target} (image syntax could not be patched safely)"
            ));
            continue;
        };

        let relative_path = if let Some(relative) = known_assets.get(&canonical) {
            relative.clone()
        } else if canonical.starts_with(&asset_dir) {
            let relative = canonical
                .strip_prefix(&document_dir)
                .ok()
                .map(|path| path.to_string_lossy().replace('\\', "/"));
            let Some(relative) = relative else {
                result
                    .skipped
                    .push(format!("{target} (cannot form a document-relative path)"));
                continue;
            };
            known_assets.insert(canonical.clone(), relative.clone());
            relative
        } else {
            let bytes = read_bounded_image(&canonical).map_err(|error| {
                CommandError::Message(format!("cannot read referenced image {target:?}: {error}"))
            })?;
            let extension = canonical
                .extension()
                .and_then(|value| value.to_str())
                .ok_or_else(|| {
                    CommandError::Message(format!("referenced image {target:?} has no extension"))
                })?;
            let extension = match normalize_image_extension(extension, &bytes) {
                Ok(extension) => extension,
                Err(error) => {
                    result.skipped.push(format!("{target} ({error})"));
                    continue;
                }
            };
            let stem = canonical
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("image");
            let relative = match write_asset_file(record, asset_folder, stem, &extension, &bytes) {
                Ok(relative) => relative,
                Err(error) => {
                    rollback_created_assets(&created_files);
                    return Err(error);
                }
            };
            created_files
                .push(document_dir.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR)));
            result.copied.push(relative.clone());
            known_assets.insert(canonical.clone(), relative.clone());
            relative
        };

        replacements.push((from, to, markdown_destination_path(&relative_path)));
    }

    replacements.sort_by_key(|replacement| std::cmp::Reverse(replacement.0));
    for (from, to, replacement) in replacements {
        if from > to || to > result.source.len() {
            rollback_created_assets(&created_files);
            return Err(CommandError::Message(
                "could not form a safe image-reference patch".into(),
            ));
        }
        result.source.replace_range(from..to, &replacement);
    }
    Ok(result)
}

/// Percent-encode the characters of a document-relative path that would end a
/// bare Markdown link destination early or change its meaning (spaces,
/// parentheses, angle brackets, quotes, `%`, `#`, `?`, backslashes, brackets,
/// and control characters). Everything else, including non-ASCII letters,
/// stays readable; local-reference resolution percent-decodes it again.
pub(crate) fn markdown_destination_path(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len());
    for character in path.chars() {
        if character.is_control()
            || matches!(
                character,
                ' ' | '%' | '(' | ')' | '<' | '>' | '"' | '#' | '?' | '\\' | '[' | ']'
            )
        {
            let mut buffer = [0u8; 4];
            for byte in character.encode_utf8(&mut buffer).bytes() {
                encoded.push_str(&format!("%{byte:02X}"));
            }
        } else {
            encoded.push(character);
        }
    }
    encoded
}

#[tauri::command]
pub async fn consolidate_referenced_images(
    app: AppHandle,
    document_id: String,
    source: String,
    profile: Option<String>,
    asset_folder: String,
) -> Result<ConsolidateAssetsResult, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let record = opened_document_record(state.inner(), &document_id)?;
        let (_, workspace_root) = lint_context(state.inner(), &document_id)
            .ok_or_else(|| CommandError::NotOpen("document is no longer open".into()))?;
        consolidate_source_image_references(
            &record,
            &source,
            profile.as_deref().unwrap_or("github"),
            &asset_folder,
            workspace_root.as_deref(),
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asset_ops::{
        copy_image_source, create_asset_file_exclusive, normalize_asset_folder,
    };
    use crate::model::MappedSpan;
    use tempfile::tempdir;

    #[test]
    fn asset_folder_and_image_validation_are_conservative() {
        assert_eq!(
            normalize_asset_folder("docs/media").unwrap(),
            PathBuf::from("docs/media")
        );
        assert!(normalize_asset_folder("../outside").is_err());
        assert!(normalize_asset_folder("C:/outside").is_err());
        assert!(normalize_asset_folder("docs\\media").is_err());

        let png = b"\x89PNG\r\n\x1a\nvalid";
        assert_eq!(normalize_image_extension(".PNG", png).unwrap(), "png");
        assert!(normalize_image_extension("svg", b"<svg></svg>").is_err());
        assert!(normalize_image_extension("png", b"not png").is_err());
    }

    #[test]
    fn dropped_asset_writes_relative_paths_and_avoids_collisions() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("README.md");
        fs::write(&path, b"# README").unwrap();
        let record = build_document_record(&path, None).unwrap();
        let png = b"\x89PNG\r\n\x1a\nvalid";

        let first = write_asset_file(&record, "docs/media", "screen shot", "png", png).unwrap();
        let second = write_asset_file(&record, "docs/media", "screen shot", "png", png).unwrap();

        assert_eq!(first, "docs/media/screen shot.png");
        assert_eq!(second, "docs/media/screen shot-1.png");
        assert_eq!(fs::read(dir.path().join(&first)).unwrap(), png);
        assert_eq!(fs::read(dir.path().join(&second)).unwrap(), png);
    }

    #[test]
    fn exclusive_asset_creation_never_replaces_an_existing_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("image.png");
        fs::write(&path, b"original").unwrap();

        let error = create_asset_file_exclusive(&path, b"replacement").unwrap_err();

        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }

    #[test]
    fn staged_asset_cleanup_does_not_require_an_open_document_record() {
        let dir = tempdir().unwrap();
        let document_dir = dir.path().join("docs");
        let asset_dir = document_dir.join("assets");
        fs::create_dir_all(&asset_dir).unwrap();
        let path = asset_dir.join("pending.png");
        fs::write(&path, b"staged").unwrap();
        let staged = StagedAsset {
            document_id: "closed-document".into(),
            document_dir: fs::canonicalize(&document_dir).unwrap(),
            path: path.clone(),
        };

        remove_staged_asset_file(&staged).unwrap();

        assert!(!path.exists());
    }

    #[test]
    fn staged_asset_cleanup_refuses_a_path_outside_the_document_directory() {
        let dir = tempdir().unwrap();
        let document_dir = dir.path().join("docs");
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&document_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        let path = outside_dir.join("pending.png");
        fs::write(&path, b"protected").unwrap();
        let staged = StagedAsset {
            document_id: "document".into(),
            document_dir: fs::canonicalize(&document_dir).unwrap(),
            path: path.clone(),
        };

        assert!(remove_staged_asset_file(&staged).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"protected");
    }

    #[test]
    fn selected_asset_copy_uses_the_same_validated_pipeline_as_drop_copy() {
        let dir = tempdir().unwrap();
        let document = dir.path().join("README.md");
        let source = dir.path().join("replacement.png");
        let png = b"\x89PNG\r\n\x1a\nvalid";
        fs::write(&document, b"# README").unwrap();
        fs::write(&source, png).unwrap();
        let record = build_document_record(&document, None).unwrap();

        let (copied, copied_path) = copy_image_source(&record, &source, "assets").unwrap();

        assert_eq!(copied, "assets/replacement.png");
        assert_eq!(fs::read(copied_path).unwrap(), png);
    }

    #[test]
    fn image_target_range_patches_only_the_destination_and_preserves_title() {
        let source = "![A](C:/tmp/a.png \"title\")";
        let span = MappedSpan {
            map_id: "image-1".into(),
            kind: "image".into(),
            source_byte_start: 0,
            source_byte_end: source.len(),
            attrs: Default::default(),
        };
        let range = image_target_byte_range(source, &span, "C:/tmp/a.png").unwrap();
        let patched = format!(
            "{}{}{}",
            &source[..range.0],
            "assets/a.png",
            &source[range.1..]
        );
        assert_eq!(patched, "![A](assets/a.png \"title\")");
    }

    #[test]
    fn local_asset_candidate_allows_parent_links_inside_workspace() {
        let dir = tempdir().unwrap();
        let workspace = dir.path().join("workspace");
        let document_dir = workspace.join("docs");
        fs::create_dir_all(&document_dir).unwrap();
        let candidate = local_asset_candidate(&document_dir, Some(&workspace), "../assets/a.png");
        assert_eq!(candidate, Some(workspace.join("assets/a.png")));
        assert!(local_asset_candidate(&document_dir, Some(&workspace), "../../a.png").is_none());
    }

    #[test]
    fn consolidation_copies_images_and_patches_only_targets() {
        let dir = tempdir().unwrap();
        let workspace = dir.path().join("workspace");
        let document_dir = workspace.join("docs");
        fs::create_dir_all(workspace.join("assets")).unwrap();
        fs::create_dir_all(&document_dir).unwrap();
        let path = document_dir.join("README.md");
        fs::write(&path, b"placeholder").unwrap();
        let record = build_document_record(&path, None).unwrap();
        let png = b"\x89PNG\r\n\x1a\nvalid";
        fs::write(workspace.join("assets/source.png"), png).unwrap();
        let source = "before\n![Shot](../assets/source.png \"keep this title\")\nafter";

        let result = consolidate_source_image_references(
            &record,
            source,
            "github",
            "assets",
            Some(&workspace),
        )
        .unwrap();

        assert_eq!(
            result.source,
            "before\n![Shot](assets/source.png \"keep this title\")\nafter"
        );
        assert_eq!(result.copied, vec!["assets/source.png"]);
        assert!(result.missing.is_empty());
        assert!(result.skipped.is_empty());
        assert_eq!(
            fs::read(document_dir.join("assets/source.png")).unwrap(),
            png
        );
    }

    #[test]
    fn consolidation_percent_encodes_destinations_so_the_link_stays_valid() {
        let dir = tempdir().unwrap();
        let workspace = dir.path().join("workspace");
        let document_dir = workspace.join("docs");
        fs::create_dir_all(workspace.join("assets")).unwrap();
        fs::create_dir_all(&document_dir).unwrap();
        let path = document_dir.join("README.md");
        fs::write(&path, b"placeholder").unwrap();
        let record = build_document_record(&path, None).unwrap();
        let png = b"\x89PNG\r\n\x1a\nvalid";
        fs::write(workspace.join("assets/my shot.png"), png).unwrap();
        let source = "![Shot](../assets/my%20shot.png)\n";

        let result = consolidate_source_image_references(
            &record,
            source,
            "github",
            "assets",
            Some(&workspace),
        )
        .unwrap();

        assert_eq!(result.copied, vec!["assets/my shot.png"]);
        assert_eq!(
            result.source, "![Shot](assets/my%20shot.png)\n",
            "a bare destination may not contain spaces"
        );
        // The patched source must still render as an image and resolve back.
        let rendered = markdown::render(&result.source, "github");
        assert!(rendered.html.contains("<img"), "{}", rendered.html);
        let resolved = crate::asset_ops::resolve_local_reference(
            &document_dir.canonicalize().unwrap(),
            None,
            "assets/my%20shot.png",
        )
        .unwrap();
        assert!(resolved.ends_with("my shot.png"));
        assert_eq!(
            markdown_destination_path("a b/c(d)#e?%f<g>\"h\\i[j].png"),
            "a%20b/c%28d%29%23e%3F%25f%3Cg%3E%22h%5Ci%5Bj%5D.png"
        );
    }

    #[test]
    fn non_local_references_cover_every_scheme_case_insensitively() {
        for target in [
            "",
            "  ",
            "#anchor",
            "HTTP://x",
            "https://x",
            "MailTo:a@b",
            "tel:1",
            "File:///c",
            "DATA:image/png;base64,AA",
            "JavaScript:alert(1)",
            "vbscript:x",
        ] {
            assert!(is_non_local_reference(target), "{target:?}");
        }
        for target in [
            "a.png",
            "./a.png",
            "../a.png",
            "dir/with space.png",
            "C:/x.png",
        ] {
            assert!(!is_non_local_reference(target), "{target:?}");
        }
    }

    #[test]
    fn clipboard_headers_decode_percent_encoding_like_encode_uri_component() {
        assert_eq!(percent_decode("id%3Aabc"), "id:abc");
        assert_eq!(percent_decode("my%20docs%2F%C3%BCn%C3%AF"), "my docs/ünï");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz"), "%zz");
    }

    #[test]
    fn remote_fetches_refuse_local_and_private_targets_before_any_request() {
        for url in [
            "http://127.0.0.1:9/a.png",
            "http://[::1]:9/a.png",
            "http://localhost:9/a.png",
            "http://192.168.1.10/a.png",
            "http://198.18.0.1/a.png",
            "ftp://example.com/a.png",
            "javascript:alert(1)",
        ] {
            let image = tauri::async_runtime::block_on(fetch_remote_asset(url.into()));
            let media = tauri::async_runtime::block_on(fetch_remote_media(url.into()));
            assert!(matches!(image, Err(CommandError::Network(_))), "{url}");
            assert!(matches!(media, Err(CommandError::Network(_))), "{url}");
        }
    }
}
