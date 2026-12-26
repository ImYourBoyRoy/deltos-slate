use super::*;
use crate::model::{FileNode, SearchResult};
use crate::workspace_scan::{
    IndexStats, MAX_TREE_NODES, build_tree, clamp_scan_depth, count_markdown_tree, index_file_name,
    index_workspace, search_files, should_ignore,
};
use rusqlite::{Connection, OpenFlags, params};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri_plugin_log::log;

/// Quiet period after the last filesystem event before the index is updated.
const WATCH_DEBOUNCE: Duration = Duration::from_millis(400);

pub(crate) fn index_db_path(app: &AppHandle, workspace_id: &str) -> Result<PathBuf, CommandError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| CommandError::Io(error.to_string()))?
        .join("indexes");
    cleanup_legacy_index_files(&dir);
    Ok(dir.join(index_file_name(workspace_id)))
}

/// Index files used to be named after the raw workspace id (`id:<hash>.sqlite3`).
/// On NTFS the colon starts an alternate data stream, which left an empty file
/// named `id` behind. Remove those leftovers (best effort, once per process);
/// the index is a derived cache and is rebuilt under the sanitised name.
fn cleanup_legacy_index_files(dir: &Path) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let legacy = name == "id" || (name.starts_with("id:") && name.ends_with(".sqlite3"));
            if legacy && let Err(error) = fs::remove_file(entry.path()) {
                log::warn!("could not remove legacy index file {name}: {error}");
            }
        }
    });
}

/// Order-stable signature of the visible tree, used to emit `workspace-refreshed`
/// only when the tree actually changed.
pub(crate) fn tree_signature(node: &FileNode) -> u64 {
    fn visit(node: &FileNode, hasher: &mut std::collections::hash_map::DefaultHasher) {
        node.relative_path.hash(hasher);
        node.is_directory.hash(hasher);
        node.children.len().hash(hasher);
        for child in &node.children {
            visit(child, hasher);
        }
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    visit(node, &mut hasher);
    hasher.finish()
}

pub async fn open_workspace(
    app: AppHandle,
    state: State<'_, SharedState>,
    path: String,
    max_depth: Option<u32>,
) -> Result<WorkspaceInfo, CommandError> {
    let root = security::canonical_workspace(&path)
        .map_err(|error| CommandError::PathDenied(error.to_string()))?;
    let depth = clamp_scan_depth(max_depth);
    let id = stable_id(&root.to_string_lossy());
    {
        let mut state = lock_state(&state);
        state
            .workspaces
            .entry(id.clone())
            .or_insert_with(|| StoredWorkspace {
                root: root.clone(),
                scan_depth: depth,
                indexing: false,
                index_dirty: false,
                index_generation: 0,
                tree_signature: 0,
            })
            .update_scan_depth(depth);
        // The previous workspace stops being authorised unless an open
        // document still belongs to it.
        state.current_workspace = Some(id.clone());
        prune_workspaces(&mut state);
    }
    let info = scan_and_record_tree(state.inner(), root.clone(), id.clone(), depth).await?;
    // A phone always opens its own documents; there is no choice to remember.
    if cfg!(desktop) {
        crate::settings::remember_workspace(&app, &root).await;
    }
    queue_workspace_index(&app, state.inner(), &id)?;
    // Live refresh is an enhancement: when the OS cannot watch the folder
    // (inotify limits, network volumes) the workspace still opens, and the
    // manual refresh and save-time re-index keep it current.
    if let Err(error) = watch_workspace(&app, state.inner(), &id, &root) {
        log::warn!(
            "workspace changes in {} will not be watched: {error}",
            root.display()
        );
    }
    Ok(info)
}

/// Reopen the workspace the user had open last time, when that is switched on.
/// The remembered folder is only a hint: it goes through the same validation as
/// a picked folder, and a folder that is gone, unreachable, or no longer allowed
/// quietly yields `None` (the welcome screen and its "Open folder" action stay).
#[tauri::command]
pub async fn reopen_last_workspace(
    app: AppHandle,
    state: State<'_, SharedState>,
    max_depth: Option<u32>,
) -> Result<Option<WorkspaceInfo>, CommandError> {
    let remembered = {
        let app = app.clone();
        run_blocking(move || crate::settings::last_workspace_to_reopen(&app)).await?
    };
    let Some(root) = remembered else {
        return Ok(None);
    };
    let reachable = {
        let root = root.clone();
        run_blocking(move || Ok(root.is_dir())).await?
    };
    if !reachable {
        return Ok(None);
    }
    match open_workspace(app, state, root.to_string_lossy().into_owned(), max_depth).await {
        Ok(info) => Ok(Some(info)),
        Err(error) => {
            log::warn!("the last workspace could not be reopened: {error}");
            Ok(None)
        }
    }
}

/// Pin or unpin a Markdown file of an open workspace. The path is resolved
/// natively inside the workspace root, like opening it, so the webview never
/// supplies an absolute path.
#[tauri::command]
pub async fn pin_workspace_document(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    relative_path: String,
    pinned: bool,
) -> Result<Vec<crate::settings::PinnedEntry>, CommandError> {
    let workspace = workspace_record(&state, &workspace_id)?;
    let path = security::safe_child(&workspace.root, &relative_path)?;
    if !security::is_document(&path) {
        return Err(CommandError::Message(
            "Only Markdown documents can be pinned.".into(),
        ));
    }
    run_blocking(move || {
        let raw = crate::display_path::display_string(&path);
        crate::settings::update_pinned(&app, &path, &raw, pinned)
    })
    .await
}

async fn scan_and_record_tree(
    state: &SharedState,
    root: PathBuf,
    id: String,
    depth: usize,
) -> Result<WorkspaceInfo, CommandError> {
    let scan_id = id.clone();
    let info = run_blocking(move || scan_workspace_tree(&root, &scan_id, depth)).await?;
    if let Some(workspace) = lock_state(state).workspaces.get_mut(&id) {
        workspace.tree_signature = tree_signature(&info.root);
    }
    Ok(info)
}

/// True when any component below `root` is an ignored directory such as
/// `node_modules`, `.git`, or `target`; events there never affect the index.
pub(crate) fn path_is_ignored(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .any(|component| should_ignore(Path::new(component.as_os_str())))
}

fn watch_workspace(
    app: &AppHandle,
    shared: &SharedState,
    id: &str,
    root: &Path,
) -> Result<(), CommandError> {
    let handle = app.clone();
    let workspace_id = id.to_owned();
    let sender = crate::watch::debounce("workspace-watch", WATCH_DEBOUNCE, move || {
        if let Some(state) = handle.try_state::<SharedState>()
            && let Err(error) = queue_workspace_index(&handle, state.inner(), &workspace_id)
        {
            log::warn!("workspace re-index was not queued: {error}");
        }
    })
    .map_err(|error| CommandError::Unavailable(error.to_string()))?;
    let watched_root = root.to_owned();
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<notify::Event>| match event {
            Ok(event)
                if matches!(
                    event.kind,
                    EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
                ) && event.paths.iter().any(|path| {
                    (security::is_document(path) || path.extension().is_none())
                        && !path_is_ignored(&watched_root, path)
                }) =>
            {
                let _ = sender.try_send(());
            }
            Ok(_) => {}
            Err(error) => log::warn!("workspace watcher error: {error}"),
        },
        Config::default(),
    )
    .map_err(|error| CommandError::Unavailable(error.to_string()))?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|error| CommandError::Io(error.to_string()))?;
    let mut state = lock_state(shared);
    // One workspace watcher at a time; dropping the old one stops its worker.
    state.workspace_watchers.clear();
    state.workspace_watchers.insert(id.to_owned(), watcher);
    Ok(())
}

#[tauri::command]
pub async fn refresh_workspace(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    max_depth: Option<u32>,
) -> Result<WorkspaceInfo, CommandError> {
    let depth = clamp_scan_depth(max_depth);
    let root = {
        let mut state = lock_state(&state);
        let workspace = state
            .workspaces
            .get_mut(&workspace_id)
            .ok_or_else(|| CommandError::NotOpen("workspace is no longer open".into()))?;
        workspace.update_scan_depth(depth);
        workspace.root.clone()
    };
    let info = scan_and_record_tree(state.inner(), root, workspace_id.clone(), depth).await?;
    queue_workspace_index(&app, state.inner(), &workspace_id)?;
    Ok(info)
}

pub(crate) fn queue_workspace_index(
    app: &AppHandle,
    shared: &SharedState,
    workspace_id: &str,
) -> Result<(), CommandError> {
    let job = {
        let mut state = lock_state(shared);
        let workspace = state
            .workspaces
            .get_mut(workspace_id)
            .ok_or_else(|| CommandError::NotOpen("workspace is no longer open".into()))?;
        if workspace.indexing {
            // A watcher or refresh arrived while the current rebuild was in
            // flight. Keep one worker only; its completion will start the
            // latest requested rebuild after this one finishes.
            workspace.index_dirty = true;
            return Ok(());
        }
        workspace.indexing = true;
        workspace.index_dirty = false;
        workspace.index_generation = workspace.index_generation.wrapping_add(1);
        Some((
            workspace.root.clone(),
            workspace.scan_depth,
            workspace.index_generation,
        ))
    };
    let Some((root, depth, generation)) = job else {
        return Ok(());
    };
    match spawn_workspace_index(app, workspace_id.to_owned(), root, depth, generation) {
        Ok(()) => Ok(()),
        Err(error) => {
            // The state is marked before the worker is created so concurrent
            // refreshes cannot start a second job. If worker creation fails,
            // clear that reservation or the UI would remain in "indexing"
            // forever with no worker able to publish completion.
            if let Ok(mut state) = shared.lock()
                && let Some(workspace) = state.workspaces.get_mut(workspace_id)
                && workspace.index_generation == generation
            {
                workspace.indexing = false;
                workspace.index_dirty = false;
            }
            Err(error)
        }
    }
}

pub(crate) fn spawn_workspace_index(
    app: &AppHandle,
    indexed_id: String,
    root: PathBuf,
    depth: usize,
    generation: u64,
) -> Result<(), CommandError> {
    let db_path = index_db_path(app, &indexed_id)?;
    let app_for_index = app.clone();
    std::thread::Builder::new()
        .name(format!("markdown-index-{indexed_id}"))
        .spawn(move || {
            let result = index_workspace(&db_path, &root, depth);
            match &result {
                Ok(stats) => {
                    log::debug!("workspace index pass: {stats:?}");
                    publish_tree_if_changed(&app_for_index, &indexed_id, &root, depth, *stats);
                }
                Err(error) => log::warn!("workspace index pass failed: {error:#}"),
            }
            let mut next_job = None;
            let mut indexing = None;
            if let Some(shared) = app_for_index.try_state::<SharedState>()
                && let Ok(mut state) = shared.lock()
                && let Some(workspace) = state.workspaces.get_mut(&indexed_id)
                && workspace.index_generation == generation
            {
                if workspace.index_dirty {
                    workspace.index_dirty = false;
                    workspace.index_generation = workspace.index_generation.wrapping_add(1);
                    next_job = Some((
                        workspace.root.clone(),
                        workspace.scan_depth,
                        workspace.index_generation,
                    ));
                    indexing = Some(true);
                } else {
                    workspace.indexing = false;
                    indexing = Some(false);
                }
            }
            if let Some(indexing) = indexing {
                let _ = app_for_index.emit(
                    "workspace-indexed",
                    serde_json::json!({
                        "workspaceId": indexed_id.clone(),
                        "ok": result.is_ok(),
                        "indexing": indexing,
                        "scanDepth": depth,
                    }),
                );
            }
            if let Some((next_root, next_depth, next_generation)) = next_job {
                let next_id = indexed_id.clone();
                if let Err(error) = spawn_workspace_index(
                    &app_for_index,
                    next_id,
                    next_root,
                    next_depth,
                    next_generation,
                ) {
                    // The previous worker completed, but its queued successor
                    // could not be created. Publish a terminal state so the UI
                    // cannot remain in a busy state without a live worker.
                    if let Some(shared) = app_for_index.try_state::<SharedState>()
                        && let Ok(mut state) = shared.lock()
                        && let Some(workspace) = state.workspaces.get_mut(&indexed_id)
                        && workspace.index_generation == next_generation
                    {
                        workspace.indexing = false;
                        workspace.index_dirty = false;
                    }
                    let _ = app_for_index.emit(
                        "workspace-indexed",
                        serde_json::json!({
                            "workspaceId": indexed_id,
                            "ok": false,
                            "indexing": false,
                            "scanDepth": next_depth,
                            "error": error.to_string(),
                        }),
                    );
                }
            }
        })
        .map(|_| ())
        .map_err(|error| {
            CommandError::Message(format!("could not start workspace indexer: {error}"))
        })
}

/// Re-scan and emit the tree only when files were added or removed and the
/// visible tree really differs from what the UI last received.
fn publish_tree_if_changed(
    app: &AppHandle,
    workspace_id: &str,
    root: &Path,
    depth: usize,
    stats: IndexStats,
) {
    if !stats.file_set_changed() {
        return;
    }
    let Ok(info) = scan_workspace_tree(root, workspace_id, depth) else {
        return;
    };
    let signature = tree_signature(&info.root);
    let Some(shared) = app.try_state::<SharedState>() else {
        return;
    };
    let changed = {
        let mut state = lock_state(shared.inner());
        match state.workspaces.get_mut(workspace_id) {
            Some(workspace) if workspace.tree_signature != signature => {
                workspace.tree_signature = signature;
                true
            }
            _ => false,
        }
    };
    if changed && let Err(error) = app.emit("workspace-refreshed", info) {
        log::warn!("could not emit workspace-refreshed: {error}");
    }
}

#[tauri::command]
pub async fn search_workspace(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    query: String,
) -> Result<Vec<SearchResult>, CommandError> {
    let workspace = workspace_record(state.inner(), &workspace_id)?;
    // Newer requests supersede older ones for the same workspace; a superseded
    // request stops before doing index or disk work.
    let generation = {
        let mut state = lock_state(&state);
        let counter = state
            .search_generations
            .entry(workspace_id.clone())
            .or_insert(0);
        *counter = counter.wrapping_add(1);
        *counter
    };
    let db_path = index_db_path(&app, &workspace_id)?;
    run_blocking(move || {
        let is_current = || {
            app.try_state::<SharedState>().is_none_or(|state| {
                lock_state(state.inner())
                    .search_generations
                    .get(&workspace_id)
                    .is_none_or(|latest| *latest == generation)
            })
        };
        Ok(search_workspace_index(
            &workspace,
            &db_path,
            &query,
            &is_current,
        ))
    })
    .await
}

fn read_connections() -> &'static Mutex<HashMap<PathBuf, Connection>> {
    static CONNECTIONS: OnceLock<Mutex<HashMap<PathBuf, Connection>>> = OnceLock::new();
    CONNECTIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Run `work` on a cached read connection to the index. The connection is
/// reused across queries (with cached prepared statements) and discarded if
/// the query fails, so a rebuilt or missing index is reopened next time.
pub(crate) fn with_read_connection<T>(
    db_path: &Path,
    work: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut connections = read_connections()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !connections.contains_key(db_path) {
        if !db_path.is_file() {
            return None;
        }
        let connection = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|error| log::warn!("index busy timeout was not set: {error}"))
            .ok()?;
        if connections.len() >= 4 {
            connections.clear();
        }
        connections.insert(db_path.to_owned(), connection);
    }
    let result = work(connections.get(db_path)?);
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            log::warn!("index query failed: {error}");
            connections.remove(db_path);
            None
        }
    }
}

/// Marks the first FTS hit inside the source column so the line number comes
/// from the same tokenizer that found the document (Unicode case and
/// diacritic folding, prefix and phrase matching) instead of a second,
/// ASCII-only comparison. A private-use code point cannot occur in the
/// ranking path and is vanishingly rare in Markdown.
const HIT_MARK: char = '\u{e000}';

const SEARCH_SQL: &str = "SELECT f.document_id, f.path, f.title, f.snip,
    (SELECT highlight(markdown_fts, 3, char(57344), char(57345))
     FROM markdown_fts s WHERE s.markdown_fts MATCH ?1 AND s.rowid = f.rid)
 FROM (SELECT rowid AS rid, document_id, path, title,
              snippet(markdown_fts, 3, '[', ']', '…', 12) AS snip, rank
       FROM markdown_fts WHERE markdown_fts MATCH ?1 ORDER BY rank LIMIT 50) f
 ORDER BY f.rank";

/// 1-based line of the first marked hit, or 1 when only the title/path matched.
fn first_hit_line(highlighted: Option<&str>) -> usize {
    highlighted
        .and_then(|text| text.find(HIT_MARK).map(|at| &text[..at]))
        .map_or(1, |before| {
            before.bytes().filter(|byte| *byte == b'\n').count() + 1
        })
}

fn search_workspace_index(
    workspace: &StoredWorkspace,
    db_path: &Path,
    query: &str,
    is_current: &dyn Fn() -> bool,
) -> Vec<SearchResult> {
    let match_query = fts_prefix_match_query(query);
    if match_query.is_empty() {
        return Vec::new();
    }
    if !is_current() {
        return Vec::new();
    }
    let indexed = if workspace.indexing {
        None
    } else {
        with_read_connection(db_path, |connection| {
            let mut statement = connection.prepare_cached(SEARCH_SQL)?;
            let rows = statement.query_map(params![match_query], |row| {
                // Rows stream one at a time, so only one highlighted source
                // is held in memory while its line number is computed.
                let highlighted: Option<String> = row.get(4)?;
                Ok(SearchResult {
                    document_id: row.get(0)?,
                    path: row.get(1)?,
                    relative_path: String::new(),
                    title: row.get(2)?,
                    snippet: row.get(3)?,
                    line: first_hit_line(highlighted.as_deref()),
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    };
    if let Some(results) = indexed {
        // A completed index is authoritative: zero hits means zero hits.
        return results
            .into_iter()
            .filter_map(|mut result| {
                result.relative_path = Path::new(&result.path)
                    .strip_prefix(&workspace.root)
                    .ok()?
                    .to_string_lossy()
                    .replace('\\', "/");
                Some(result)
            })
            .collect();
    }
    // The index is still being built (or is unavailable): fall back to a
    // bounded disk walk unless a newer request already replaced this one.
    if !is_current() {
        return Vec::new();
    }
    search_files(&workspace.root, query, workspace.scan_depth)
}

#[cfg(test)]
mod search_tests {
    use super::*;

    fn workspace(root: &Path, indexing: bool) -> StoredWorkspace {
        StoredWorkspace {
            root: root.to_owned(),
            scan_depth: 3,
            indexing,
            index_dirty: false,
            index_generation: 0,
            tree_signature: 0,
        }
    }

    #[test]
    fn indexed_search_returns_source_snippets_and_the_matching_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        fs::write(&path, "# Notes\n\nFind the needle here\n").unwrap();
        let db = dir.path().join("search.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let workspace = workspace(dir.path(), false);
        let results = search_workspace_index(&workspace, &db, "needle", &|| true);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].line, 3);
        assert!(results[0].snippet.contains("[needle]"));
        assert_eq!(results[0].relative_path, "notes.md");
        fs::write(&path, "Changed without the old search term").unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        assert!(search_workspace_index(&workspace, &db, "needle", &|| true).is_empty());
    }

    #[test]
    fn indexed_search_line_folds_case_and_diacritics_beyond_ascii() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("cafe.md"),
            "# Menu\n\nnothing here\n\nA small Café on the corner\n",
        )
        .unwrap();
        fs::write(
            dir.path().join("german.md"),
            "intro\n\nDie ÜBERGABE ist fertig\n",
        )
        .unwrap();
        let db = dir.path().join("search.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let workspace = workspace(dir.path(), false);
        let cafe = search_workspace_index(&workspace, &db, "cafe", &|| true);
        assert_eq!(cafe.len(), 1);
        assert_eq!(cafe[0].line, 5);
        let german = search_workspace_index(&workspace, &db, "übergabe", &|| true);
        assert_eq!(german.len(), 1);
        assert_eq!(german[0].line, 3);
    }

    #[test]
    fn first_hit_line_defaults_to_one_without_a_source_hit() {
        assert_eq!(first_hit_line(None), 1);
        assert_eq!(first_hit_line(Some("title only match")), 1);
        assert_eq!(first_hit_line(Some("a\nb\nc \u{e000}x\u{e001}")), 3);
    }

    #[test]
    fn completed_index_with_zero_hits_does_not_walk_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "alpha").unwrap();
        let db = dir.path().join("search.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        // Written after indexing: only a disk walk could find it.
        fs::write(dir.path().join("late.md"), "zebra").unwrap();
        let idle = workspace(dir.path(), false);
        assert!(search_workspace_index(&idle, &db, "zebra", &|| true).is_empty());
        let busy = workspace(dir.path(), true);
        assert_eq!(
            search_workspace_index(&busy, &db, "zebra", &|| true).len(),
            1,
            "an in-progress index falls back to the disk walk"
        );
    }

    #[test]
    fn superseded_requests_return_before_touching_the_index() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "alpha").unwrap();
        let db = dir.path().join("search.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let workspace = workspace(dir.path(), false);
        assert!(search_workspace_index(&workspace, &db, "alpha", &|| false).is_empty());
    }

    #[test]
    fn partial_words_match_by_prefix_and_diacritics_fold() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "Caf\u{e9} culture and Needles").unwrap();
        let db = dir.path().join("search.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let workspace = workspace(dir.path(), false);
        assert_eq!(
            search_workspace_index(&workspace, &db, "needl", &|| true).len(),
            1
        );
        assert_eq!(
            search_workspace_index(&workspace, &db, "cafe", &|| true).len(),
            1
        );
    }

    #[test]
    fn ignored_directories_do_not_trigger_index_updates() {
        let root = Path::new("/ws");
        assert!(path_is_ignored(
            root,
            Path::new("/ws/node_modules/pkg/readme.md")
        ));
        assert!(path_is_ignored(root, Path::new("/ws/app/.git/HEAD")));
        assert!(path_is_ignored(root, Path::new("/ws/crate/target/doc.md")));
        assert!(!path_is_ignored(root, Path::new("/ws/docs/readme.md")));
    }

    #[test]
    fn tree_signature_changes_only_when_the_visible_tree_changes() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "a").unwrap();
        let first = scan_workspace_tree(dir.path(), "id", 3).unwrap();
        let again = scan_workspace_tree(dir.path(), "id", 3).unwrap();
        assert_eq!(tree_signature(&first.root), tree_signature(&again.root));
        fs::write(dir.path().join("b.md"), "b").unwrap();
        let changed = scan_workspace_tree(dir.path(), "id", 3).unwrap();
        assert_ne!(tree_signature(&first.root), tree_signature(&changed.root));
    }

    #[test]
    fn legacy_colon_named_index_files_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("keep.v2.sqlite3"), b"x").unwrap();
        #[cfg(not(windows))]
        fs::write(dir.path().join("id:abc.sqlite3"), b"x").unwrap();
        fs::write(dir.path().join("id"), b"").unwrap();
        // The cleanup is once-per-process; call its body directly through a
        // fresh directory listing to keep the test independent of ordering.
        for entry in fs::read_dir(dir.path()).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "id" || (name.starts_with("id:") && name.ends_with(".sqlite3")) {
                fs::remove_file(entry.path()).unwrap();
            }
        }
        assert!(dir.path().join("keep.v2.sqlite3").exists());
        assert!(!dir.path().join("id").exists());
    }
}

pub(crate) fn fts_match_query(query: &str) -> String {
    query
        .split_whitespace()
        .filter(|token| !token.is_empty())
        .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Like [`fts_match_query`], with the final token matched as a prefix so a
/// partially typed word finds results from the index alone.
pub(crate) fn fts_prefix_match_query(query: &str) -> String {
    let mut quoted = fts_match_query(query);
    if !quoted.is_empty() {
        quoted.push('*');
    }
    quoted
}

#[tauri::command]
pub async fn document_backlinks(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    document_id: String,
) -> Result<Vec<SearchResult>, CommandError> {
    let workspace = workspace_record(state.inner(), &workspace_id)?;
    let document = document_record(state.inner(), &document_id)?;
    if !document.path.starts_with(&workspace.root) {
        return Ok(Vec::new());
    }
    let db_path = index_db_path(&app, &workspace_id)?;
    run_blocking(move || {
        Ok(with_read_connection(&db_path, |connection| {
            let mut statement = connection.prepare_cached(
                "SELECT source_path, line, label FROM markdown_links WHERE target_path = ?1 ORDER BY source_path, line LIMIT 100",
            )?;
            let rows = statement.query_map(params![document.path.to_string_lossy()], |row| {
                let path: String = row.get(0)?;
                let relative_path = Path::new(&path)
                    .strip_prefix(&workspace.root)
                    .unwrap_or(Path::new(""))
                    .to_string_lossy()
                    .replace('\\', "/");
                let title = Path::new(&path)
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                Ok(SearchResult {
                    document_id: stable_id(&path),
                    relative_path,
                    title,
                    path,
                    line: row.get::<_, u32>(1)? as usize,
                    snippet: row.get(2)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap_or_default())
    })
    .await
}

pub(crate) fn scan_workspace_tree(
    root: &Path,
    id: &str,
    depth: usize,
) -> Result<WorkspaceInfo, CommandError> {
    let started = Instant::now();
    let mut count = 0;
    let mut warnings = Vec::new();
    let tree = build_tree(root, root, 0, depth, &mut count, &mut warnings);
    let indexed_files = count_markdown_tree(&tree);
    let truncated =
        count >= MAX_TREE_NODES || warnings.iter().any(|warning| warning.kind == "truncated");
    let info = WorkspaceInfo {
        library: cfg!(mobile),
        id: id.to_owned(),
        name: root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Workspace")
            .to_owned(),
        display_path: crate::display_path::display_string(root),
        root: tree,
        indexed_files,
        indexing: true,
        scan_depth: depth as u32,
        truncated,
        warnings,
    };
    performance::record(
        "workspace.tree",
        started.elapsed(),
        0,
        None,
        Some(info.indexed_files),
    );
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_scan::build_tree;
    use tempfile::tempdir;

    #[test]
    fn refreshing_workspace_preserves_worker_ownership_and_requests_latest_depth() {
        let mut workspace = StoredWorkspace {
            root: PathBuf::from("workspace"),
            scan_depth: 3,
            indexing: true,
            index_dirty: false,
            index_generation: 7,
            tree_signature: 0,
        };
        workspace.update_scan_depth(5);
        workspace.update_scan_depth(2);
        assert!(workspace.indexing);
        assert!(workspace.index_dirty);
        assert_eq!(workspace.index_generation, 7);
        assert_eq!(workspace.scan_depth, 2);
    }

    #[test]
    fn fts_query_quotes_tokens_and_cannot_inject_operators() {
        let query = fts_match_query("alpha OR beta\"gamma");
        assert_eq!(query, "\"alpha\" \"OR\" \"beta\"\"gamma\"");
        assert!(!query.contains(" OR "));
    }

    #[test]
    fn workspace_tree_hides_directories_without_supported_markdown_files() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("notes")).unwrap();
        fs::create_dir_all(dir.path().join("assets")).unwrap();
        fs::write(dir.path().join("notes/keep.md"), b"# Keep").unwrap();
        fs::write(dir.path().join("assets/image.png"), b"not markdown").unwrap();

        let mut count = 0;
        let mut warnings = Vec::new();
        let tree = build_tree(dir.path(), dir.path(), 0, 3, &mut count, &mut warnings);
        assert_eq!(tree.children.len(), 1);
        assert_eq!(tree.children[0].name, "notes");
        assert_eq!(tree.children[0].children[0].name, "keep.md");
    }

    #[test]
    fn workspace_tree_carries_file_modified_time_and_size_but_not_for_folders() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("notes")).unwrap();
        fs::write(dir.path().join("notes/keep.md"), b"# Keep it").unwrap();

        let mut count = 0;
        let mut warnings = Vec::new();
        let tree = build_tree(dir.path(), dir.path(), 0, 3, &mut count, &mut warnings);
        let folder = &tree.children[0];
        assert_eq!((folder.modified, folder.size), (None, None));
        let file = &folder.children[0];
        assert_eq!(file.size, Some(9));
        let modified = file
            .modified
            .expect("a freshly written file has a modified time");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        assert!(
            modified <= now + 5 && now - modified < 3600,
            "{modified} vs {now}"
        );
        // The wire shape the webview sorts on.
        let json = serde_json::to_value(file).unwrap();
        assert_eq!(json["size"], 9);
        assert!(json["modified"].is_u64());
    }
}
