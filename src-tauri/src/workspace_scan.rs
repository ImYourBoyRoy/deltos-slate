//! ./src-tauri/src/workspace_scan.rs
//! Bounded Markdown workspace walks. Skips ignored directories, permission
//! errors, and unsupported-only folders. Depth is caller-controlled.

use crate::model::{FileNode, SearchResult, WorkspaceWarning};
use crate::performance;
use crate::security;
use crate::source_format::decode_bytes;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

pub const DEFAULT_SCAN_DEPTH: usize = 3;
pub const MAX_SCAN_DEPTH: usize = 12;
pub const MAX_TREE_NODES: usize = 20_000;
/// Documents the index, search and the library screen cover.
pub const MAX_DOCUMENTS: usize = 50_000;
/// Keep background indexing/search from reading arbitrarily large files into
/// memory. Opening a document uses the same application import ceiling.
pub const MAX_INDEX_FILE_BYTES: u64 = 30 * 1024 * 1024;

pub fn clamp_scan_depth(value: Option<u32>) -> usize {
    value
        .map(|depth| (depth as usize).clamp(1, MAX_SCAN_DEPTH))
        .unwrap_or(DEFAULT_SCAN_DEPTH)
}

pub fn should_ignore(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|name| {
            matches!(
                name,
                ".git"
                    | "node_modules"
                    | "target"
                    | "dist"
                    | "build"
                    | ".cache"
                    | ".svn"
                    | ".hg"
                    | "__pycache__"
                    | "Windows"
                    | "$Recycle.Bin"
                    | "System Volume Information"
                    | "Recovery"
            )
        })
}

pub fn stable_id(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    format!("id:{}", URL_SAFE_NO_PAD.encode(hasher.finalize()))
}

pub fn build_tree(
    root: &Path,
    current: &Path,
    depth: usize,
    max_depth: usize,
    count: &mut usize,
    warnings: &mut Vec<WorkspaceWarning>,
) -> FileNode {
    let relative_path = current
        .strip_prefix(root)
        .unwrap_or(current)
        .to_string_lossy()
        .replace('\\', "/");
    let name = if current == root {
        root.file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Workspace")
            .to_owned()
    } else {
        current
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_owned()
    };
    let mut children = Vec::new();
    // One metadata call serves the type check and the file's modified time and size.
    let current_metadata = fs::symlink_metadata(current).ok();
    let current_type = current_metadata
        .as_ref()
        .map(|metadata| metadata.file_type());
    if current_type.is_some_and(|file_type| file_type.is_symlink()) {
        return FileNode {
            id: stable_id(&current.to_string_lossy()),
            name,
            relative_path,
            is_directory: false,
            children,
            modified: None,
            size: None,
        };
    }
    if current_type.is_some_and(|file_type| file_type.is_dir())
        && depth < max_depth
        && *count < MAX_TREE_NODES
    {
        match fs::read_dir(current) {
            Ok(entries) => {
                let mut paths = entries
                    .filter_map(Result::ok)
                    .map(|entry| entry.path())
                    .collect::<Vec<_>>();
                paths.sort_by_key(|path| {
                    let is_directory = fs::symlink_metadata(path)
                        .map(|metadata| metadata.file_type().is_dir())
                        .unwrap_or(false);
                    (
                        !is_directory,
                        path.file_name().map(|value| value.to_os_string()),
                    )
                });
                for path in paths {
                    if should_ignore(&path) {
                        continue;
                    }
                    let file_type = match fs::symlink_metadata(&path) {
                        Ok(metadata) => metadata.file_type(),
                        Err(_) => continue,
                    };
                    if file_type.is_symlink() {
                        continue;
                    }
                    if file_type.is_dir() {
                        let child = build_tree(root, &path, depth + 1, max_depth, count, warnings);
                        if child.children.is_empty() {
                            continue;
                        }
                        *count += 1;
                        children.push(child);
                    } else if security::is_document(&path) {
                        *count += 1;
                        children.push(build_tree(
                            root,
                            &path,
                            depth + 1,
                            max_depth,
                            count,
                            warnings,
                        ));
                    }
                    if *count >= MAX_TREE_NODES {
                        warnings.push(WorkspaceWarning {
                            path: current.to_string_lossy().into_owned(),
                            kind: "truncated".into(),
                            message: format!(
                                "Stopped after {MAX_TREE_NODES} visible items. Increase depth only if needed."
                            ),
                        });
                        break;
                    }
                }
            }
            Err(error) => warnings.push(WorkspaceWarning {
                path: current.to_string_lossy().into_owned(),
                kind: permission_kind(&error),
                message: format!("Skipped folder: {error}"),
            }),
        }
    }
    let is_directory = current_type.is_some_and(|file_type| file_type.is_dir());
    let file_metadata = current_metadata.as_ref().filter(|_| !is_directory);
    FileNode {
        id: stable_id(&current.to_string_lossy()),
        name,
        relative_path,
        is_directory,
        children,
        modified: file_metadata.and_then(modified_seconds),
        size: file_metadata.map(fs::Metadata::len),
    }
}

/// Last-modified time as whole seconds since the Unix epoch, when the file
/// system reports one that is not before it.
fn modified_seconds(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|elapsed| elapsed.as_secs())
}

/// Count the supported files already present in a rendered tree. This keeps
/// workspace opening on one bounded filesystem walk: `build_tree` has already
/// filtered ignored, symlinked, unsupported, and truncated entries.
pub fn count_markdown_tree(node: &FileNode) -> usize {
    if !node.is_directory {
        return 1;
    }
    node.children.iter().map(count_markdown_tree).sum()
}

/// Bump when the index layout or tokenizer changes. The index is a derived
/// cache, so a different version simply rebuilds it.
pub const INDEX_SCHEMA_VERSION: i64 = 3;

/// Files modified this recently are re-read even when size and mtime match,
/// because coarse filesystem timestamps can hide a same-size edit.
const RECENT_MTIME_WINDOW_NS: i64 = 2_000_000_000;

/// File name (without directory) of the SQLite index for a workspace id.
/// Workspace ids contain `:`, which NTFS treats as an alternate-data-stream
/// separator, so the id is reduced to portable characters first.
pub fn index_file_name(workspace_id: &str) -> String {
    format!(
        "{}.v{INDEX_SCHEMA_VERSION}.sqlite3",
        sanitize_file_component(workspace_id)
    )
}

/// Reduce an identifier to characters that are safe in a file name on every
/// supported platform (no `:`, separators, control characters, or leading dots).
pub fn sanitize_file_component(value: &str) -> String {
    let cleaned = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    if cleaned.is_empty() {
        "_".to_owned()
    } else {
        cleaned
    }
}

/// Counters describing one incremental pass.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct IndexStats {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
    pub unchanged: usize,
}

impl IndexStats {
    /// The visible file tree depends only on which Markdown files exist.
    pub fn file_set_changed(&self) -> bool {
        self.added > 0 || self.removed > 0
    }
}

/// Open (creating if needed) an index database with the connection settings
/// shared by the writer and the search readers.
pub fn open_index_connection(db_path: &Path) -> Result<Connection, anyhow::Error> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let connection = Connection::open(db_path)?;
    connection.busy_timeout(std::time::Duration::from_secs(5))?;
    connection.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;",
    )?;
    Ok(connection)
}

fn ensure_index_schema(connection: &Connection) -> Result<(), anyhow::Error> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != 0 && version != INDEX_SCHEMA_VERSION {
        connection.execute_batch(
            "DROP TABLE IF EXISTS markdown_fts; DROP TABLE IF EXISTS markdown_links; DROP TABLE IF EXISTS link_refs; DROP TABLE IF EXISTS tags; DROP TABLE IF EXISTS files;",
        )?;
    }
    connection.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS files(
            id INTEGER PRIMARY KEY,
            path TEXT NOT NULL UNIQUE,
            mtime_ns INTEGER NOT NULL,
            size INTEGER NOT NULL,
            hash TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            excerpt TEXT NOT NULL DEFAULT ''
         );
         CREATE TABLE IF NOT EXISTS tags(path TEXT NOT NULL, tag TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS tags_path ON tags(path);
         CREATE VIRTUAL TABLE IF NOT EXISTS markdown_fts USING fts5(
            document_id UNINDEXED, path UNINDEXED, title, source,
            tokenize = 'unicode61 remove_diacritics 2'
         );
         CREATE TABLE IF NOT EXISTS link_refs(
            id INTEGER PRIMARY KEY,
            source_path TEXT NOT NULL,
            line INTEGER NOT NULL,
            url TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS link_refs_source ON link_refs(source_path);
         CREATE TABLE IF NOT EXISTS markdown_links(
            id INTEGER PRIMARY KEY,
            source_path TEXT NOT NULL,
            target_path TEXT NOT NULL,
            line INTEGER NOT NULL,
            label TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS backlinks_target ON markdown_links(target_path, source_path, line);
         CREATE INDEX IF NOT EXISTS links_source ON markdown_links(source_path);
         PRAGMA user_version = {INDEX_SCHEMA_VERSION};"
    ))?;
    Ok(())
}

struct IndexedFile {
    id: i64,
    mtime_ns: i64,
    size: i64,
    hash: String,
}

fn content_hash(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    URL_SAFE_NO_PAD.encode(hasher.finalize())
}

fn modified_ns(metadata: &fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}

/// Incrementally synchronise the workspace index with the files on disk:
/// unchanged files (same size/mtime, or same content hash) are skipped,
/// changed files are upserted, and files that disappeared are deleted.
pub fn index_workspace(
    db_path: &Path,
    root: &Path,
    max_depth: usize,
) -> Result<IndexStats, anyhow::Error> {
    let started = std::time::Instant::now();
    let mut connection = open_index_connection(db_path)?;
    ensure_index_schema(&connection)?;
    let now_ns = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or_default();

    let mut warnings = Vec::new();
    let paths = bounded_markdown_walk(root, max_depth, &mut warnings);

    let transaction = connection.transaction()?;
    let mut existing: HashMap<String, IndexedFile> = {
        let mut statement =
            transaction.prepare("SELECT id, path, mtime_ns, size, hash FROM files")?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    IndexedFile {
                        id: row.get(0)?,
                        mtime_ns: row.get(2)?,
                        size: row.get(3)?,
                        hash: row.get(4)?,
                    },
                ))
            })?
            .collect::<Result<_, _>>()?
    };

    let mut stats = IndexStats::default();
    let mut changed_sources: Vec<PathBuf> = Vec::new();
    for path in paths {
        let key = path.to_string_lossy().into_owned();
        let previous = existing.remove(&key);
        let Ok(metadata) = fs::metadata(&path) else {
            if let Some(previous) = previous {
                remove_indexed_file(&transaction, previous.id, &key)?;
                stats.removed += 1;
            }
            continue;
        };
        let mtime_ns = modified_ns(&metadata);
        let size = metadata.len() as i64;
        if let Some(previous) = &previous
            && previous.mtime_ns == mtime_ns
            && previous.size == size
            && now_ns.saturating_sub(mtime_ns) > RECENT_MTIME_WINDOW_NS
        {
            stats.unchanged += 1;
            continue;
        }
        let decoded = read_bounded_markdown(&path).ok().and_then(|bytes| {
            let hash = content_hash(&bytes);
            decode_bytes(&bytes, &path)
                .ok()
                .map(|(source, ..)| (hash, source))
        });
        let Some((hash, source)) = decoded else {
            // Unreadable, oversized, or undecodable: not searchable.
            if let Some(previous) = previous {
                remove_indexed_file(&transaction, previous.id, &key)?;
                stats.removed += 1;
            }
            continue;
        };
        if let Some(previous) = &previous
            && previous.hash == hash
        {
            transaction.execute(
                "UPDATE files SET mtime_ns = ?1, size = ?2 WHERE id = ?3",
                params![mtime_ns, size, previous.id],
            )?;
            stats.unchanged += 1;
            continue;
        }
        let title = path
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or_default();
        let row_id = match &previous {
            Some(previous) => {
                transaction.execute(
                    "DELETE FROM markdown_fts WHERE rowid = ?1",
                    params![previous.id],
                )?;
                transaction.execute(
                    "UPDATE files SET mtime_ns = ?1, size = ?2, hash = ?3 WHERE id = ?4",
                    params![mtime_ns, size, hash, previous.id],
                )?;
                stats.updated += 1;
                previous.id
            }
            None => {
                transaction.execute(
                    "INSERT INTO files(path, mtime_ns, size, hash) VALUES (?1, ?2, ?3, ?4)",
                    params![key, mtime_ns, size, hash],
                )?;
                stats.added += 1;
                transaction.last_insert_rowid()
            }
        };
        transaction.execute(
            "INSERT INTO markdown_fts(rowid, document_id, path, title, source) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![row_id, stable_id(&key), key, title, source],
        )?;
        describe(&transaction, row_id, &key, &source)?;
        replace_link_refs(&transaction, &key, &source)?;
        changed_sources.push(path);
    }

    // Anything still in `existing` was not seen in this walk: it was deleted
    // or fell outside the current depth/limit.
    for (key, previous) in existing {
        remove_indexed_file(&transaction, previous.id, &key)?;
        stats.removed += 1;
    }

    // A link target can appear or vanish without its source changing, so when
    // the file set changed every source is re-resolved from the stored raw
    // references (no re-parsing); otherwise only changed sources are.
    let sources: Vec<String> = if stats.file_set_changed() {
        let mut statement = transaction.prepare("SELECT DISTINCT source_path FROM link_refs")?;
        statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?
    } else {
        changed_sources
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect()
    };
    for source in sources {
        resolve_links_for_source(&transaction, root, &source)?;
    }
    transaction.commit()?;
    performance::record(
        "workspace.index",
        started.elapsed(),
        0,
        None,
        Some(stats.added + stats.updated + stats.removed),
    );
    Ok(stats)
}

fn remove_indexed_file(
    transaction: &rusqlite::Transaction<'_>,
    id: i64,
    path: &str,
) -> Result<(), anyhow::Error> {
    transaction.execute("DELETE FROM markdown_fts WHERE rowid = ?1", params![id])?;
    transaction.execute("DELETE FROM files WHERE id = ?1", params![id])?;
    transaction.execute("DELETE FROM tags WHERE path = ?1", params![path])?;
    transaction.execute(
        "DELETE FROM link_refs WHERE source_path = ?1",
        params![path],
    )?;
    transaction.execute(
        "DELETE FROM markdown_links WHERE source_path = ?1",
        params![path],
    )?;
    Ok(())
}

/// What the library screen shows of a document without opening it.
fn describe(
    transaction: &rusqlite::Transaction<'_>,
    id: i64,
    path: &str,
    source: &str,
) -> Result<(), anyhow::Error> {
    let (title, excerpt) = crate::document_preview::summarize(source);
    transaction
        .prepare_cached("UPDATE files SET title = ?1, excerpt = ?2 WHERE id = ?3")?
        .execute(params![title, excerpt, id])?;
    transaction
        .prepare_cached("DELETE FROM tags WHERE path = ?1")?
        .execute(params![path])?;
    let mut insert = transaction.prepare_cached("INSERT INTO tags(path, tag) VALUES (?1, ?2)")?;
    for tag in crate::document_tags::tags(source) {
        insert.execute(params![path, tag])?;
    }
    Ok(())
}

fn replace_link_refs(
    transaction: &rusqlite::Transaction<'_>,
    source_path: &str,
    source: &str,
) -> Result<(), anyhow::Error> {
    transaction.execute(
        "DELETE FROM link_refs WHERE source_path = ?1",
        params![source_path],
    )?;
    let arena = comrak::Arena::new();
    let options = comrak::Options::default();
    let document = comrak::parse_document(&arena, source, &options);
    let mut insert = transaction
        .prepare_cached("INSERT INTO link_refs(source_path, line, url) VALUES (?1, ?2, ?3)")?;
    for node in document.descendants() {
        let data = node.data.borrow();
        if let comrak::nodes::NodeValue::Link(link) = &data.value
            && !link.url.is_empty()
            && !link.url.starts_with('#')
            && !link.url.contains("://")
        {
            insert.execute(params![
                source_path,
                data.sourcepos.start.line as i64,
                link.url
            ])?;
        }
    }
    Ok(())
}

fn resolve_links_for_source(
    transaction: &rusqlite::Transaction<'_>,
    root: &Path,
    source_path: &str,
) -> Result<(), anyhow::Error> {
    transaction.execute(
        "DELETE FROM markdown_links WHERE source_path = ?1",
        params![source_path],
    )?;
    let refs: Vec<(i64, String)> = {
        let mut statement =
            transaction.prepare_cached("SELECT line, url FROM link_refs WHERE source_path = ?1")?;
        statement
            .query_map(params![source_path], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?
    };
    let base = Path::new(source_path).parent().unwrap_or(root);
    let mut insert = transaction.prepare_cached(
        "INSERT INTO markdown_links(source_path, target_path, line, label) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (line, url) in refs {
        if let Ok(target) = crate::asset_ops::resolve_local_reference(base, Some(root), &url)
            && security::is_document(&target)
        {
            insert.execute(params![source_path, target.to_string_lossy(), line, url])?;
        }
    }
    Ok(())
}

pub fn search_files(root: &Path, query: &str, max_depth: usize) -> Vec<SearchResult> {
    let started = std::time::Instant::now();
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Vec::new();
    }
    let mut warnings = Vec::new();
    let results = bounded_markdown_walk(root, max_depth, &mut warnings)
        .into_iter()
        .filter_map(|path| {
            if !security::is_document(&path) {
                return None;
            }
            let bytes = read_bounded_markdown(&path).ok()?;
            let (source, _, _, _, _, _) = decode_bytes(&bytes, &path).ok()?;
            let line = source.lines().enumerate().find(|(_, line)| {
                let lower = line.to_lowercase();
                terms.iter().all(|term| lower.contains(term))
            })?;
            Some(SearchResult {
                document_id: stable_id(&path.to_string_lossy()),
                path: path.to_string_lossy().into_owned(),
                relative_path: path
                    .strip_prefix(root)
                    .ok()?
                    .to_string_lossy()
                    .replace('\\', "/"),
                title: path.file_name()?.to_string_lossy().into_owned(),
                snippet: line.1.trim().to_owned(),
                line: line.0 + 1,
            })
        })
        .take(50)
        .collect::<Vec<_>>();
    performance::record(
        "workspace.search",
        started.elapsed(),
        0,
        None,
        Some(results.len()),
    );
    results
}

pub(crate) fn bounded_markdown_walk(
    root: &Path,
    max_depth: usize,
    warnings: &mut Vec<WorkspaceWarning>,
) -> Vec<PathBuf> {
    walk_documents(root, max_depth, warnings)
        .into_iter()
        .map(walkdir::DirEntry::into_path)
        .collect()
}

/// The same walk with each file's metadata, which the directory listing
/// already holds on Windows.
pub(crate) fn bounded_document_walk(
    root: &Path,
    max_depth: usize,
    warnings: &mut Vec<WorkspaceWarning>,
) -> Vec<(PathBuf, walkdir::Metadata)> {
    walk_documents(root, max_depth, warnings)
        .into_iter()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            Some((entry.into_path(), metadata))
        })
        .collect()
}

fn walk_documents(
    root: &Path,
    max_depth: usize,
    warnings: &mut Vec<WorkspaceWarning>,
) -> Vec<walkdir::DirEntry> {
    let mut files = Vec::new();
    let walker = WalkDir::new(root)
        .max_depth(max_depth)
        .follow_links(false)
        .into_iter()
        // The root is the folder the user chose; only directories below it are
        // subject to the ignore list (a project folder may itself be called
        // `build` or `dist`).
        .filter_entry(|entry| entry.depth() == 0 || !should_ignore(entry.path()));
    for entry in walker {
        if files.len() >= MAX_DOCUMENTS {
            warnings.push(WorkspaceWarning {
                path: root.to_string_lossy().into_owned(),
                kind: "truncated".into(),
                message: format!("Only the first {MAX_DOCUMENTS} documents are covered"),
            });
            break;
        }
        match entry {
            Ok(entry) if entry.file_type().is_file() && security::is_document(entry.path()) => {
                files.push(entry)
            }
            Ok(_) => {}
            Err(error) => {
                let path = error
                    .path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .unwrap_or_default();
                warnings.push(WorkspaceWarning {
                    path,
                    kind: "unreadable".into(),
                    message: error.to_string(),
                });
            }
        }
    }
    files
}

/// Read a document for indexing, search or link updates. A file that a sync
/// client keeps online only is skipped: scanning must not download a drive.
pub(crate) fn read_bounded_markdown(path: &Path) -> std::io::Result<Vec<u8>> {
    if crate::cloud_folders::is_online_only(&fs::metadata(path)?) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "the file is stored online only",
        ));
    }
    if crate::textpack::is_pack(path) {
        return crate::textpack::read_text(path).map_err(std::io::Error::other);
    }
    let file = fs::File::open(path)?;
    let length = file.metadata()?.len();
    if length > MAX_INDEX_FILE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Markdown file exceeds the 30 MB indexing limit",
        ));
    }
    let mut bytes = Vec::with_capacity(length.min(MAX_INDEX_FILE_BYTES) as usize);
    file.take(MAX_INDEX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_INDEX_FILE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Markdown file exceeds the 30 MB indexing limit",
        ));
    }
    Ok(bytes)
}

fn permission_kind(error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => "permission".into(),
        _ => "unreadable".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backlinks_follow_resolved_markdown_references_and_disappear_after_edits() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("My Notes.md");
        fs::write(&target, "# Notes").unwrap();
        let source = dir.path().join("source.md");
        fs::write(
            &source,
            "# Source\n\n[Notes][target]\n\n[target]: My%20Notes.md\n",
        )
        .unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = Connection::open(&db).unwrap();
        let rows: i64 = connection
            .query_row(
                "SELECT count(*) FROM markdown_links WHERE target_path = ?1 AND line = 3",
                params![fs::canonicalize(&target).unwrap().to_string_lossy()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 1);
        drop(connection);
        fs::write(&source, "No inbound link remains").unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = Connection::open(db).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM markdown_links", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn clamp_scan_depth_defaults_to_three() {
        assert_eq!(clamp_scan_depth(None), 3);
        assert_eq!(clamp_scan_depth(Some(0)), 1);
        assert_eq!(clamp_scan_depth(Some(99)), 12);
    }

    #[test]
    fn tree_skips_nested_ignored_directories() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("notes")).unwrap();
        fs::create_dir_all(dir.path().join("notes/node_modules/pkg")).unwrap();
        fs::write(dir.path().join("notes/keep.md"), b"# Keep").unwrap();
        fs::write(
            dir.path().join("notes/node_modules/pkg/readme.md"),
            b"# Vendor",
        )
        .unwrap();
        let mut count = 0;
        let mut warnings = Vec::new();
        let tree = build_tree(dir.path(), dir.path(), 0, 8, &mut count, &mut warnings);
        assert_eq!(tree.children.len(), 1);
        assert_eq!(tree.children[0].children.len(), 1);
        assert_eq!(tree.children[0].children[0].name, "keep.md");
        assert_eq!(count_markdown_tree(&tree), 1);
    }

    #[test]
    fn tree_respects_max_depth() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a/b/c")).unwrap();
        fs::write(dir.path().join("root.md"), b"# Root").unwrap();
        fs::write(dir.path().join("a/one.md"), b"# One").unwrap();
        fs::write(dir.path().join("a/b/two.md"), b"# Two").unwrap();
        fs::write(dir.path().join("a/b/c/three.md"), b"# Three").unwrap();
        let mut count = 0;
        let mut warnings = Vec::new();
        let tree = build_tree(dir.path(), dir.path(), 0, 2, &mut count, &mut warnings);
        let names: Vec<String> = flatten_names(&tree);
        assert!(names.iter().any(|name| name == "root.md"));
        assert!(names.iter().any(|name| name == "one.md"));
        assert!(!names.iter().any(|name| name == "two.md"));
        assert!(!names.iter().any(|name| name == "three.md"));
    }

    #[test]
    fn tree_count_uses_only_visible_supported_files() {
        let tree = FileNode {
            id: "root".into(),
            name: "root".into(),
            relative_path: "".into(),
            is_directory: true,
            modified: None,
            size: None,
            children: vec![
                FileNode {
                    id: "one".into(),
                    name: "one.md".into(),
                    relative_path: "one.md".into(),
                    is_directory: false,
                    children: Vec::new(),
                    modified: None,
                    size: None,
                },
                FileNode {
                    id: "nested".into(),
                    name: "nested".into(),
                    relative_path: "nested".into(),
                    is_directory: true,
                    modified: None,
                    size: None,
                    children: vec![FileNode {
                        id: "two".into(),
                        name: "two.markdown".into(),
                        relative_path: "nested/two.markdown".into(),
                        is_directory: false,
                        children: Vec::new(),
                        modified: None,
                        size: None,
                    }],
                },
            ],
        };
        assert_eq!(count_markdown_tree(&tree), 2);
    }

    #[test]
    fn index_skips_undecodable_markdown_and_continues() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("ok.md"), b"# Ok").unwrap();
        fs::write(dir.path().join("bad.md"), [0x80, 0x81, 0x82]).unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = Connection::open(&db).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM markdown_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn bounded_index_reader_rejects_oversized_markdown_before_loading_it() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("large.md");
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_INDEX_FILE_BYTES + 1).unwrap();

        let error = read_bounded_markdown(&path).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn literal_search_treats_operator_words_as_text() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("notes.md"), b"Alpha OR beta\nOther line").unwrap();
        let results = search_files(dir.path(), "alpha OR beta", 3);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].relative_path, "notes.md");
        assert_eq!(results[0].line, 1);
    }

    #[test]
    fn reindex_removes_deleted_documents_from_fts() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("notes.md");
        let db = dir.path().join("index.sqlite3");
        fs::write(&path, b"# Keep").unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = Connection::open(&db).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM markdown_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        drop(connection);
        fs::remove_file(path).unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = Connection::open(&db).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM markdown_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    fn flatten_names(node: &FileNode) -> Vec<String> {
        let mut names = vec![node.name.clone()];
        for child in &node.children {
            names.extend(flatten_names(child));
        }
        names
    }

    fn fts_count(db: &Path) -> i64 {
        Connection::open(db)
            .unwrap()
            .query_row("SELECT count(*) FROM markdown_fts", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn a_second_pass_over_unchanged_files_adds_updates_and_removes_nothing() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "# A").unwrap();
        fs::write(dir.path().join("b.md"), "# B").unwrap();
        let db = dir.path().join("index.sqlite3");
        let first = index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!((first.added, first.updated, first.removed), (2, 0, 0));
        assert!(first.file_set_changed());
        let second = index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!((second.added, second.updated, second.removed), (0, 0, 0));
        assert_eq!(second.unchanged, 2);
        assert!(!second.file_set_changed());
        assert_eq!(fts_count(&db), 2);
    }

    #[test]
    fn only_the_edited_file_is_reindexed_and_deletions_are_removed() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "alpha").unwrap();
        fs::write(dir.path().join("b.md"), "beta").unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        fs::write(dir.path().join("a.md"), "alpha changed").unwrap();
        let edit = index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!((edit.added, edit.updated, edit.removed), (0, 1, 0));
        assert!(!edit.file_set_changed(), "an edit does not change the tree");
        assert_eq!(fts_count(&db), 2);
        fs::remove_file(dir.path().join("b.md")).unwrap();
        let delete = index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!((delete.added, delete.updated, delete.removed), (0, 0, 1));
        assert!(delete.file_set_changed());
        assert_eq!(fts_count(&db), 1);
        let connection = Connection::open(&db).unwrap();
        let files: i64 = connection
            .query_row("SELECT count(*) FROM files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(files, 1);
    }

    #[test]
    fn touching_a_file_without_changing_its_text_does_not_reparse_it() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, "same text").unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        fs::write(&path, "same text").unwrap(); // new mtime, identical bytes
        let stats = index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!((stats.added, stats.updated, stats.removed), (0, 0, 0));
    }

    #[test]
    fn a_link_target_created_later_resolves_without_touching_the_source() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("source.md"), "[later](later.md)").unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let links = |db: &Path| -> i64 {
            Connection::open(db)
                .unwrap()
                .query_row("SELECT count(*) FROM markdown_links", [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(links(&db), 0);
        fs::write(dir.path().join("later.md"), "# Later").unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!(links(&db), 1);
        fs::remove_file(dir.path().join("later.md")).unwrap();
        index_workspace(&db, dir.path(), 3).unwrap();
        assert_eq!(links(&db), 0, "links to deleted targets disappear");
    }

    #[test]
    fn narrowing_the_depth_drops_files_that_fell_out_of_range() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a/b")).unwrap();
        fs::write(dir.path().join("top.md"), "t").unwrap();
        fs::write(dir.path().join("a/b/deep.md"), "d").unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 5).unwrap();
        assert_eq!(fts_count(&db), 2);
        let narrowed = index_workspace(&db, dir.path(), 1).unwrap();
        assert_eq!(narrowed.removed, 1);
        assert_eq!(fts_count(&db), 1);
    }

    #[test]
    fn the_index_uses_wal_the_folding_tokenizer_and_a_links_primary_key() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "Café").unwrap();
        let db = dir.path().join("index.sqlite3");
        index_workspace(&db, dir.path(), 3).unwrap();
        let connection = open_index_connection(&db).unwrap();
        let mode: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");
        let sql: String = connection
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'markdown_fts'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(sql.contains("remove_diacritics 2"), "{sql}");
        let primary_keys: i64 = connection
            .query_row(
                "SELECT count(*) FROM pragma_table_info('markdown_links') WHERE pk > 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(primary_keys, 1);
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, INDEX_SCHEMA_VERSION);
    }

    #[test]
    fn index_file_names_never_contain_ntfs_stream_separators() {
        let name = index_file_name(&stable_id("C:/work"));
        assert!(!name.contains(':') && !name.contains('/') && !name.contains('\\'));
        assert!(
            name.starts_with("id_") && name.ends_with(".v3.sqlite3"),
            "{name}"
        );
        assert_eq!(sanitize_file_component(""), "_");
        assert_eq!(sanitize_file_component("a:b/c\\d.e"), "a_b_c_d_e");
    }

    #[test]
    fn a_workspace_root_with_an_ignored_directory_name_is_still_indexed_and_searched() {
        // `build`, `dist`, `target`, ... are skipped *below* the root, but the
        // folder the user explicitly opened must never be filtered out.
        let parent = tempdir().unwrap();
        for name in ["build", "dist", "target", "Recovery"] {
            let root = parent.path().join(name);
            fs::create_dir_all(root.join("sub")).unwrap();
            fs::write(root.join("a.md"), "# Alpha needle").unwrap();
            fs::write(root.join("sub").join("b.md"), "# Beta").unwrap();
            fs::create_dir_all(root.join("node_modules")).unwrap();
            fs::write(root.join("node_modules").join("skip.md"), "# Skip").unwrap();
            let db = parent.path().join(format!("{name}.sqlite3"));
            let stats = index_workspace(&db, &root, 3).unwrap();
            assert_eq!(stats.added, 2, "{name}: index must see the root's files");
            assert_eq!(fts_count(&db), 2, "{name}");
            assert_eq!(search_files(&root, "needle", 3).len(), 1, "{name}");
        }
    }
}
