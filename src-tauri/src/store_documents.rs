use super::*;
use crate::markdown_incremental::BlockRenderCache;
use crate::model::{Issue, RenderedSource};
use tauri::Manager;

pub(crate) async fn open_path(
    app: AppHandle,
    state: State<'_, SharedState>,
    path: PathBuf,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<OpenedDocument, CommandError> {
    open_path_with_source(app, state, path, profile, compatibility_target, None).await
}

/// Source that replaces the on-disk text when a document is restored from a
/// recovery snapshot: it is rendered once, together with the disk metadata,
/// and carries the revision the edits were based on.
pub(crate) struct RecoveredSource {
    pub(crate) source: String,
    pub(crate) base_revision: String,
}

pub(crate) async fn open_path_with_source(
    app: AppHandle,
    state: State<'_, SharedState>,
    path: PathBuf,
    profile: Option<String>,
    compatibility_target: Option<String>,
    recovered: Option<RecoveredSource>,
) -> Result<OpenedDocument, CommandError> {
    let path = security::canonical_existing(&path.to_string_lossy())
        .map_err(|error| CommandError::PathDenied(error.to_string()))?;
    if !security::is_document(&path) {
        return Err(CommandError::Invalid(
            "Only Markdown documents can be opened here.".into(),
        ));
    }
    let loaded = load_document_path_on_worker(
        path,
        None,
        profile.unwrap_or_else(|| "github".to_owned()),
        compatibility_target,
        None,
        false,
        recovered,
    )
    .await?;
    let record = loaded.record;
    let opened = loaded.loaded.document;
    lock_state(&state)
        .documents
        .insert(record.id.clone(), record.clone());
    lock_state(&state)
        .block_render_caches
        .insert(record.id.clone(), loaded.loaded.block_cache);
    watch_document(&app, &state, &record);
    crate::settings::remember_recent(&app, &record.path).await;
    Ok(opened)
}

#[tauri::command]
pub async fn create_untitled_document(
    app: AppHandle,
    profile: Option<String>,
    compatibility_target: Option<String>,
    source: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    // A template: text the new document starts with. Nothing is on disk yet.
    let source = source.unwrap_or_default();
    if source.len() > 1024 * 1024 {
        return Err(CommandError::TooLarge("The template is too large.".into()));
    }
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let id = format!("{UNTITLED_DOCUMENT_PREFIX}{}", Uuid::new_v4());
        let path = untitled_document_path(&app, &id)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let record = StoredDocument {
            id: id.clone(),
            path,
            workspace_id: None,
            encoding: "UTF-8".to_owned(),
            bom: false,
            line_ending: "\n".to_owned(),
            final_newline: true,
            newline_sequences: vec!["\n".to_owned()],
        };
        let profile = profile.as_deref().unwrap_or("github");
        let mut opened = load_opened_document_from_source(
            &record,
            &source,
            profile,
            compatibility_target.as_deref(),
            None,
            &[],
            revision_for(&[]),
        )?;
        opened.title = "Untitled".to_owned();
        opened.meta.file_name = "Untitled.md".to_owned();
        lock_state(state.inner())
            .documents
            .insert(record.id.clone(), record);
        crate::render_frame::response_for_opened(&opened)
    })
    .await
}

#[tauri::command]
pub async fn open_workspace_document(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    relative_path: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let workspace = workspace_record(&state, &workspace_id)?;
    let path = security::safe_child(&workspace.root, &relative_path)?;
    if !security::is_document(&path) {
        return Err(CommandError::Message(
            "Only Markdown documents can be opened here.".into(),
        ));
    }
    let loaded = load_document_path_on_worker(
        path,
        Some(workspace_id.clone()),
        profile.unwrap_or_else(|| "github".to_owned()),
        compatibility_target,
        Some(workspace.root.clone()),
        false,
        None,
    )
    .await?;
    let record = loaded.record;
    let opened = loaded.loaded.document;
    lock_state(&state)
        .documents
        .insert(record.id.clone(), record.clone());
    lock_state(&state)
        .block_render_caches
        .insert(record.id.clone(), loaded.loaded.block_cache);
    watch_document(&app, &state, &record);
    crate::settings::remember_recent(&app, &record.path).await;
    crate::render_frame::response_for_opened(&opened)
}

#[tauri::command]
pub async fn open_document_link(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    target: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let record = document_record(&state, &document_id)?;
    let clean_target = target.split(['#', '?']).next().unwrap_or_default();
    if clean_target.is_empty() {
        return Err(CommandError::Message("document link has no target".into()));
    }
    let (root, workspace_id) = if let Some(workspace_id) = record.workspace_id.clone() {
        let workspace = workspace_record(&state, &workspace_id)?;
        (workspace.root, Some(workspace_id))
    } else {
        (
            record
                .path
                .parent()
                .ok_or_else(|| CommandError::Message("document has no parent folder".into()))?
                .to_path_buf(),
            None,
        )
    };
    let path = crate::asset_ops::resolve_local_reference(
        record.path.parent().unwrap_or(Path::new(".")),
        workspace_id.as_ref().map(|_| root.as_path()),
        &target,
    )?;
    if !security::is_document(&path) {
        return Err(CommandError::Message(
            "Only Markdown documents can be opened from a link.".into(),
        ));
    }
    let workspace_root = workspace_id.as_ref().map(|_| root.clone());
    let loaded = load_document_path_on_worker(
        path,
        workspace_id,
        profile.unwrap_or_else(|| "github".to_owned()),
        compatibility_target,
        workspace_root,
        false,
        None,
    )
    .await?;
    let next_record = loaded.record;
    let opened = loaded.loaded.document;
    lock_state(&state)
        .documents
        .insert(next_record.id.clone(), next_record.clone());
    lock_state(&state)
        .block_render_caches
        .insert(next_record.id.clone(), loaded.loaded.block_cache);
    watch_document(&app, &state, &next_record);
    crate::settings::remember_recent(&app, &next_record.path).await;
    crate::render_frame::response_for_opened(&opened)
}

#[tauri::command]
pub async fn read_document(
    state: State<'_, SharedState>,
    document_id: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    let record = document_record(&state, &document_id)?;
    let workspace_root = record.workspace_id.as_ref().and_then(|workspace_id| {
        state
            .lock()
            .ok()?
            .workspaces
            .get(workspace_id)
            .map(|workspace| workspace.root.clone())
    });
    let loaded = if is_untitled_document(&record) && !record.path.is_file() {
        LoadedDocumentPath {
            record: record.clone(),
            loaded: load_opened_document_on_worker(
                record,
                profile.unwrap_or_else(|| "github".to_owned()),
                compatibility_target,
                workspace_root,
                true,
            )
            .await?,
        }
    } else {
        load_document_path_on_worker(
            record.path.clone(),
            record.workspace_id.clone(),
            profile.unwrap_or_else(|| "github".to_owned()),
            compatibility_target,
            workspace_root,
            true,
            None,
        )
        .await?
    };
    let refreshed_record = loaded.record;
    let loaded_document = loaded.loaded;
    lock_state(&state)
        .block_render_caches
        .insert(document_id.clone(), loaded_document.block_cache);
    lock_state(&state)
        .documents
        .insert(document_id, refreshed_record);
    crate::render_frame::response_for_opened(&loaded_document.document)
}

#[tauri::command]
pub async fn render_source(
    state: State<'_, SharedState>,
    source: String,
    profile: Option<String>,
    document_id: Option<String>,
    compatibility_target: Option<String>,
    skip_filesystem_lint: Option<bool>,
) -> Result<tauri::ipc::Response, CommandError> {
    let source_bytes = source.len();
    let started = Instant::now();
    let profile = profile.unwrap_or_else(|| "github".to_owned());
    let compatibility_target =
        markdown::normalize_compatibility_target(compatibility_target.as_deref()).to_owned();
    let file_name = document_id
        .as_deref()
        .and_then(|id| document_file_name(state.inner(), id));
    let lint_context = document_id
        .as_deref()
        .and_then(|id| lint_context(state.inner(), id));
    let skip_filesystem_lint = skip_filesystem_lint.unwrap_or(false);
    // Each request takes a generation number; only the latest request for a
    // document may store its block cache, so a slow superseded render cannot
    // overwrite the cache a newer render just produced.
    let (block_cache, generation) = {
        let mut guard = lock_state(state.inner());
        let generation = document_id.as_ref().map(|id| {
            let counter = guard.render_generations.entry(id.clone()).or_insert(0);
            *counter = counter.wrapping_add(1);
            *counter
        });
        let cache = document_id
            .as_ref()
            .and_then(|id| guard.block_render_caches.get(id).cloned());
        (cache, generation)
    };
    let document_id_for_cache = document_id.clone();
    let rendered = tauri::async_runtime::spawn_blocking(move || {
        render_source_inner(
            source,
            profile,
            file_name,
            compatibility_target,
            lint_context,
            skip_filesystem_lint,
            block_cache,
        )
    })
    .await
    .map_err(|_| CommandError::Message("Markdown rendering worker stopped unexpectedly".into()))?;
    if let Some(id) = document_id_for_cache {
        let mut guard = lock_state(state.inner());
        let is_latest = guard.render_generations.get(&id).copied() == generation;
        // Skip documents closed while the render was in flight.
        if is_latest && guard.documents.contains_key(&id) {
            guard
                .block_render_caches
                .insert(id, rendered.block_cache.clone());
        }
    }
    performance::record(
        "render_source.total",
        started.elapsed(),
        source_bytes,
        Some(rendered.html.len()),
        Some(rendered.source_map.spans.len()),
    );
    let rendered = RenderedSource {
        html: rendered.html,
        headings: rendered.headings,
        links: rendered.links,
        issues: rendered.issues,
        source_map: rendered.source_map,
        render_strategy: rendered.render_strategy,
        blocks: rendered.blocks,
    };
    crate::render_frame::response_for_rendered(&rendered)
}

struct RenderSourceWorkerResult {
    html: String,
    headings: Vec<crate::model::Heading>,
    links: Vec<crate::model::LinkInfo>,
    issues: Vec<Issue>,
    source_map: crate::model::SourceMap,
    render_strategy: String,
    blocks: Vec<crate::model::RenderedBlock>,
    block_cache: BlockRenderCache,
}

fn render_source_inner(
    source: String,
    profile: String,
    file_name: Option<String>,
    compatibility_target: String,
    lint_context: Option<(PathBuf, Option<PathBuf>)>,
    skip_filesystem_lint: bool,
    block_cache: Option<BlockRenderCache>,
) -> RenderSourceWorkerResult {
    let started = Instant::now();
    let mut rendered = markdown::render_for_file_with_target_cached(
        &source,
        &profile,
        file_name.as_deref(),
        &compatibility_target,
        block_cache.as_ref(),
    );
    if !skip_filesystem_lint && let Some((document_dir, workspace_root)) = lint_context {
        remove_generic_local_path_warnings(&mut rendered.issues);
        rendered.issues.extend(markdown::lint_local_references(
            &document_dir,
            &rendered.source_map,
            &profile,
            &compatibility_target,
            workspace_root.as_deref(),
        ));
    }
    performance::record(
        "render_source.worker",
        started.elapsed(),
        source.len(),
        Some(rendered.html.len()),
        Some(rendered.source_map.spans.len()),
    );
    RenderSourceWorkerResult {
        html: rendered.html,
        headings: rendered.headings,
        links: rendered.links,
        issues: rendered.issues,
        source_map: rendered.source_map,
        render_strategy: rendered.render_strategy.as_str().to_owned(),
        blocks: rendered.blocks,
        block_cache: rendered.block_cache,
    }
}

#[cfg(test)]
pub(crate) fn build_document_record(
    path: &Path,
    workspace_id: Option<String>,
) -> Result<StoredDocument> {
    let bytes = fs::read(path)?;
    Ok(build_document_record_from_bytes(path, workspace_id, &bytes)?.0)
}

pub(crate) fn build_document_record_from_bytes(
    path: &Path,
    workspace_id: Option<String>,
    bytes: &[u8],
) -> Result<(StoredDocument, String)> {
    let (source, encoding, bom, line_ending, final_newline, newline_sequences) =
        decode_bytes(bytes, path)?;
    Ok((
        StoredDocument {
            id: stable_id(&path.to_string_lossy()),
            path: path.to_path_buf(),
            workspace_id,
            encoding,
            bom,
            line_ending,
            final_newline,
            newline_sequences,
        },
        source,
    ))
}

pub(crate) fn recovery_record(snapshot: &RecoverySnapshot) -> StoredDocument {
    let (inferred_line_ending, inferred_final_newline, inferred_sequences) =
        infer_text_format(&snapshot.source);
    StoredDocument {
        id: snapshot.document_id.clone(),
        path: PathBuf::from(&snapshot.original_path),
        workspace_id: None,
        encoding: snapshot
            .encoding
            .clone()
            .unwrap_or_else(|| "UTF-8".to_owned()),
        bom: snapshot.bom.unwrap_or(false),
        line_ending: snapshot.line_ending.clone().unwrap_or(inferred_line_ending),
        final_newline: snapshot.final_newline.unwrap_or(inferred_final_newline),
        newline_sequences: snapshot
            .newline_sequences
            .clone()
            .unwrap_or(inferred_sequences),
    }
}

pub(crate) fn refresh_record_format(record: &mut StoredDocument) -> Result<()> {
    if is_untitled_document(record) && !record.path.is_file() {
        return Ok(());
    }
    let bytes =
        fs::read(&record.path).with_context(|| format!("cannot read {}", record.path.display()))?;
    let (_, encoding, bom, line_ending, final_newline, newline_sequences) =
        decode_bytes(&bytes, &record.path)?;
    record.encoding = encoding;
    record.bom = bom;
    record.line_ending = line_ending;
    record.final_newline = final_newline;
    record.newline_sequences = newline_sequences;
    Ok(())
}

pub(crate) fn document_file_name(state: &SharedState, document_id: &str) -> Option<String> {
    let state = state.lock().ok()?;
    state
        .documents
        .get(document_id)?
        .path
        .file_name()
        .and_then(|value| value.to_str())
        .map(ToOwned::to_owned)
}

pub(crate) struct LoadedOpenedDocument {
    pub(crate) document: OpenedDocument,
    pub(crate) block_cache: BlockRenderCache,
}

pub(crate) struct LoadedDocumentPath {
    pub(crate) record: StoredDocument,
    pub(crate) loaded: LoadedOpenedDocument,
}

/// Read, decode, render, and build the document's source-map cache on one
/// blocking worker. Keeping the file read inside this boundary avoids both
/// blocking the async command runtime and reading large Markdown files twice
/// during an open.
pub(crate) async fn load_document_path_on_worker(
    path: PathBuf,
    workspace_id: Option<String>,
    profile: String,
    compatibility_target: Option<String>,
    workspace_root: Option<PathBuf>,
    include_filesystem_lint: bool,
    recovered: Option<RecoveredSource>,
) -> Result<LoadedDocumentPath, CommandError> {
    let loaded = tauri::async_runtime::spawn_blocking(move || {
        let (path, workspace_id, workspace_root) = if crate::textpack::is_pack(&path) {
            // The working copy lives outside the workspace and carries its own
            // images, so it is authorized by its own folder only.
            (crate::textpack::open(&path)?, None, None)
        } else {
            if crate::textpack::user_path(&path).is_file() {
                crate::textpack::sync(&path)?;
            }
            (path, workspace_id, workspace_root)
        };
        let bytes = fs::read(&path).with_context(|| format!("cannot read {}", path.display()))?;
        let (record, disk_source) = build_document_record_from_bytes(&path, workspace_id, &bytes)?;
        let (source, revision) = match recovered {
            Some(recovered) => (recovered.source, recovered.base_revision),
            None => (disk_source, revision_for(&bytes)),
        };
        let options = OpenedDocumentLoadOptions {
            profile: &profile,
            compatibility_target: compatibility_target.as_deref(),
            workspace_root: workspace_root.as_deref(),
            include_filesystem_lint,
        };
        let loaded = load_opened_document_from_source_with_options(
            &record, &source, options, &bytes, revision,
        )?;
        Ok::<_, anyhow::Error>(LoadedDocumentPath { record, loaded })
    })
    .await
    .map_err(|error| {
        CommandError::Message(format!(
            "Markdown opening worker stopped unexpectedly: {error}"
        ))
    })?;
    loaded.map_err(CommandError::from)
}

pub(crate) async fn load_opened_document_on_worker(
    record: StoredDocument,
    profile: String,
    compatibility_target: Option<String>,
    workspace_root: Option<PathBuf>,
    include_filesystem_lint: bool,
) -> Result<LoadedOpenedDocument, CommandError> {
    let opened = tauri::async_runtime::spawn_blocking(move || {
        let options = OpenedDocumentLoadOptions {
            profile: &profile,
            compatibility_target: compatibility_target.as_deref(),
            workspace_root: workspace_root.as_deref(),
            include_filesystem_lint,
        };
        load_opened_document_with_options(&record, options)
    })
    .await
    .map_err(|error| {
        CommandError::Message(format!(
            "Markdown opening worker stopped unexpectedly: {error}"
        ))
    })?;
    opened.map_err(CommandError::from)
}

#[derive(Clone, Copy)]
pub(crate) struct OpenedDocumentLoadOptions<'a> {
    pub(crate) profile: &'a str,
    pub(crate) compatibility_target: Option<&'a str>,
    pub(crate) workspace_root: Option<&'a Path>,
    pub(crate) include_filesystem_lint: bool,
}

pub(crate) fn load_opened_document_with_options(
    record: &StoredDocument,
    options: OpenedDocumentLoadOptions<'_>,
) -> Result<LoadedOpenedDocument> {
    if is_untitled_document(record) && !record.path.is_file() {
        return load_opened_document_from_source_with_options(
            record,
            "",
            options,
            &[],
            revision_for(&[]),
        );
    }
    let bytes =
        fs::read(&record.path).with_context(|| format!("cannot read {}", record.path.display()))?;
    let (source, _, _, _, _, _) = decode_bytes(&bytes, &record.path)?;
    load_opened_document_from_source_with_options(
        record,
        &source,
        options,
        &bytes,
        revision_for(&bytes),
    )
}

pub(crate) fn load_opened_document_from_source(
    record: &StoredDocument,
    source: &str,
    profile: &str,
    compatibility_target: Option<&str>,
    workspace_root: Option<&Path>,
    bytes: &[u8],
    revision: String,
) -> Result<OpenedDocument> {
    let options = OpenedDocumentLoadOptions {
        profile,
        compatibility_target,
        workspace_root,
        include_filesystem_lint: true,
    };
    Ok(
        load_opened_document_from_source_with_options(record, source, options, bytes, revision)?
            .document,
    )
}

pub(crate) fn load_opened_document_from_source_with_options(
    record: &StoredDocument,
    source: &str,
    options: OpenedDocumentLoadOptions<'_>,
    bytes: &[u8],
    revision: String,
) -> Result<LoadedOpenedDocument> {
    let file_name = record.path.file_name().and_then(|value| value.to_str());
    let compatibility_target =
        markdown::normalize_compatibility_target(options.compatibility_target);
    let rendered = markdown::render_for_file_with_target(
        source,
        options.profile,
        file_name,
        compatibility_target,
    );
    let mut issues = rendered.issues;
    remove_generic_local_path_warnings(&mut issues);
    if options.include_filesystem_lint
        && let Some(document_dir) = record.path.parent()
    {
        issues.extend(markdown::lint_local_references(
            document_dir,
            &rendered.source_map,
            options.profile,
            compatibility_target,
            options.workspace_root,
        ));
    }
    let mut meta = document_meta(&record.path, bytes, record, options.profile)?;
    let title = if is_untitled_document(record) {
        "Untitled".to_owned()
    } else {
        record
            .path
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("Untitled")
            .to_owned()
    };
    if is_untitled_document(record) {
        meta.file_name = "Untitled.md".to_owned();
    }
    Ok(LoadedOpenedDocument {
        document: OpenedDocument {
            id: record.id.clone(),
            workspace_id: record.workspace_id.clone(),
            title,
            source: source.to_owned(),
            html: rendered.html,
            revision,
            meta,
            headings: rendered.headings,
            links: rendered.links,
            issues,
            source_map: rendered.source_map,
            blocks: rendered.blocks,
        },
        block_cache: rendered.block_cache,
    })
}

/// Rendering has no filesystem context, so it emits a generic absolute-path
/// advisory. Once a document context is available, the local-reference pass
/// replaces that advisory with one precise path classification and avoids
/// duplicate Issues entries for drive/UNC paths.
pub(crate) fn remove_generic_local_path_warnings(issues: &mut Vec<Issue>) {
    issues.retain(|issue| issue.code != "path.absolute-local");
}

pub(crate) fn document_meta(
    path: &Path,
    bytes: &[u8],
    record: &StoredDocument,
    profile: &str,
) -> Result<DocumentMeta> {
    let shown = crate::textpack::user_path(path);
    let modified_at = fs::metadata(&shown)
        .ok()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_secs().to_string());
    Ok(DocumentMeta {
        path: crate::display_path::display_string(&shown),
        file_name: shown
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or_default()
            .to_owned(),
        bytes: bytes.len() as u64,
        encoding: record.encoding.clone(),
        line_ending: record.line_ending.clone(),
        final_newline: record.final_newline,
        modified_at,
        profile: profile.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn refresh_record_format_adopts_external_encoding_and_line_endings() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("format.md");
        fs::write(&path, b"old\n").unwrap();
        let mut record = build_document_record(&path, None).unwrap();
        let mut external_bytes = vec![0xFF, 0xFE];
        for unit in "# title\r\n".encode_utf16() {
            external_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&path, external_bytes).unwrap();

        refresh_record_format(&mut record).unwrap();

        assert_eq!(record.encoding, "UTF-16 LE");
        assert!(record.bom);
        assert_eq!(record.line_ending, "CRLF");
        assert!(record.final_newline);
    }

    #[test]
    fn decode_records_cr_only_line_endings_without_rewriting_source() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("classic.md");
        let bytes = b"# title\rbody";
        let (source, encoding, bom, line_ending, final_newline, sequences) =
            decode_bytes(bytes, &path).unwrap();

        assert_eq!(source, "# title\rbody");
        assert_eq!(encoding, "UTF-8");
        assert!(!bom);
        assert_eq!(line_ending, "CR");
        assert!(!final_newline);
        assert_eq!(
            encode_source(
                &source,
                &encoding,
                bom,
                &line_ending,
                final_newline,
                &sequences,
            )
            .unwrap(),
            bytes
        );
    }

    #[test]
    fn untitled_document_loads_empty_source_without_disk_file() {
        let record = StoredDocument {
            id: "untitled:test".into(),
            path: PathBuf::from("C:/AppData/untitled/untitled_test.md"),
            workspace_id: None,
            encoding: "UTF-8".into(),
            bom: false,
            line_ending: "\n".into(),
            final_newline: true,
            newline_sequences: vec!["\n".into()],
        };
        let loaded = load_opened_document_with_options(
            &record,
            OpenedDocumentLoadOptions {
                profile: "github",
                compatibility_target: None,
                workspace_root: None,
                include_filesystem_lint: true,
            },
        )
        .unwrap();
        let opened = loaded.document;
        assert_eq!(opened.source, "");
        assert_eq!(opened.title, "Untitled");
        assert_eq!(opened.meta.file_name, "Untitled.md");
    }

    #[test]
    fn generic_local_path_warnings_are_replaced_by_contextual_lint() {
        let rendered = markdown::render(
            "![Root](/assets/a.png)\n\n![Drive](C:/assets/b.png)",
            "github",
        );
        let mut issues = rendered.issues;

        remove_generic_local_path_warnings(&mut issues);

        let absolute_targets: Vec<_> = issues
            .iter()
            .filter(|issue| issue.code == "path.absolute-local")
            .filter_map(|issue| issue.map_id.as_deref())
            .filter_map(|map_id| {
                rendered
                    .source_map
                    .spans
                    .iter()
                    .find(|span| span.map_id == map_id)
            })
            .filter_map(|span| span.attrs.get("src").or_else(|| span.attrs.get("target")))
            .filter_map(serde_json::Value::as_str)
            .collect();

        assert!(absolute_targets.is_empty());
    }
}
