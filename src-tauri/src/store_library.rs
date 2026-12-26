//! The library screen: every document of the open folder with its title, first
//! words, tags and groups, and changes to many of them at once.
//!
//! The list comes from the disk, so it is right even before the index is, and
//! takes titles, excerpts and tags from the index. Sorting, filtering and
//! paging happen in the webview; text search is answered here by the index.

use super::*;
use crate::library_groups::{self, Group, GroupChange};
use crate::workspace_scan::{bounded_document_walk, should_ignore};
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

/// Most matches a text search reports to the library list.
const MAX_MATCHES: i64 = 5_000;
const MAX_FOLDERS: usize = 10_000;

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFile {
    pub relative_path: String,
    /// The first heading; empty when there is none or the file is not indexed yet.
    pub title: String,
    pub excerpt: String,
    pub tags: Vec<String>,
    /// Seconds since 1970; 0 when unknown.
    pub modified: u64,
    pub size: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListing {
    pub files: Vec<LibraryFile>,
    /// Every folder, the empty ones too.
    pub folders: Vec<String>,
    pub groups: Vec<Group>,
    /// Why groups are missing, when they could not be read.
    pub groups_error: String,
    pub truncated: bool,
    pub indexing: bool,
}

struct Indexed {
    title: String,
    excerpt: String,
    tags: Vec<String>,
}

fn indexed_details(db_path: &Path) -> HashMap<String, Indexed> {
    with_read_connection(db_path, |connection| {
        let mut found: HashMap<String, Indexed> = connection
            .prepare_cached("SELECT path, title, excerpt FROM files")?
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    Indexed {
                        title: row.get(1)?,
                        excerpt: row.get(2)?,
                        tags: Vec::new(),
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut tags = connection.prepare_cached("SELECT path, tag FROM tags ORDER BY tag")?;
        let mut rows = tags.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            if let Some(entry) = found.get_mut(&path) {
                entry.tags.push(row.get(1)?);
            }
        }
        Ok(found)
    })
    .unwrap_or_default()
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// A folder of pictures belongs to the documents next to it: it is not a place to keep documents.
/// An empty folder is one, because someone just made it.
fn holds_files(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|entries| {
        entries.flatten().any(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_file())
                && !entry.file_name().to_string_lossy().starts_with('.')
        })
    })
}

fn folders_of(root: &Path, depth: usize, with_documents: &HashSet<PathBuf>) -> Vec<String> {
    walkdir::WalkDir::new(root)
        .min_depth(1)
        // One level less than files: a folder at the limit shows nothing inside.
        .max_depth(depth.saturating_sub(1).max(1))
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| {
            entry.file_type().is_dir()
                && !should_ignore(entry.path())
                && !entry.file_name().to_string_lossy().starts_with('.')
        })
        .filter_map(Result::ok)
        .filter(|entry| {
            let path = entry.path();
            with_documents.contains(path) || !holds_files(path)
        })
        .take(MAX_FOLDERS)
        .map(|entry| relative(root, entry.path()))
        .collect()
}

fn list(root: &Path, depth: usize, db_path: &Path, indexing: bool) -> LibraryListing {
    let mut warnings = Vec::new();
    let paths = bounded_document_walk(root, depth, &mut warnings);
    let mut with_documents = HashSet::new();
    for (path, _) in &paths {
        for folder in path
            .ancestors()
            .skip(1)
            .take_while(|folder| *folder != root)
        {
            if !with_documents.insert(folder.to_path_buf()) {
                break;
            }
        }
    }
    let mut details = indexed_details(db_path);
    let files = paths
        .into_iter()
        .filter_map(|(path, metadata)| {
            let found = details.remove(path.to_string_lossy().as_ref());
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |elapsed| elapsed.as_secs());
            let relative_path = relative(root, &path);
            // Anything under a hidden folder belongs to another program.
            if relative_path.split('/').any(|part| part.starts_with('.')) {
                return None;
            }
            let (title, excerpt, tags) = found
                .map(|entry| (entry.title, entry.excerpt, entry.tags))
                .unwrap_or_default();
            Some(LibraryFile {
                relative_path,
                title,
                excerpt,
                tags,
                modified,
                size: metadata.len(),
            })
        })
        .collect();
    let (groups, groups_error) = match library_groups::load(root) {
        Ok(found) => (found.groups, String::new()),
        Err(error) => (Vec::new(), error.to_string()),
    };
    LibraryListing {
        files,
        folders: folders_of(root, depth, &with_documents),
        groups,
        groups_error,
        truncated: warnings.iter().any(|warning| warning.kind == "truncated"),
        indexing,
    }
}

#[tauri::command]
pub async fn list_library(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
) -> Result<LibraryListing, CommandError> {
    let workspace = workspace_record(state.inner(), &workspace_id)?;
    let db_path = index_db_path(&app, &workspace_id)?;
    run_blocking(move || {
        Ok(list(
            &workspace.root,
            workspace.scan_depth,
            &db_path,
            workspace.indexing,
        ))
    })
    .await
}

fn matches(root: &Path, db_path: &Path, query: &str) -> Vec<String> {
    let query = fts_prefix_match_query(query);
    if query.is_empty() {
        return Vec::new();
    }
    with_read_connection(db_path, |connection| {
        connection
            .prepare_cached(
                "SELECT path FROM markdown_fts WHERE markdown_fts MATCH ?1 ORDER BY rank LIMIT ?2",
            )?
            .query_map(params![query, MAX_MATCHES], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()
    })
    .unwrap_or_default()
    .iter()
    .map(|path| relative(root, Path::new(path)))
    .collect()
}

/// Documents whose text matches, best first.
#[tauri::command]
pub async fn match_library(
    app: AppHandle,
    state: State<'_, SharedState>,
    workspace_id: String,
    query: String,
) -> Result<Vec<String>, CommandError> {
    let workspace = workspace_record(state.inner(), &workspace_id)?;
    let db_path = index_db_path(&app, &workspace_id)?;
    run_blocking(move || Ok(matches(&workspace.root, &db_path, &query))).await
}

#[tauri::command]
pub async fn change_groups(
    state: State<'_, SharedState>,
    workspace_id: String,
    change: GroupChange,
) -> Result<Vec<Group>, CommandError> {
    let workspace = workspace_record(state.inner(), &workspace_id)?;
    run_blocking(move || library_groups::change(&workspace.root, change)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_scan::index_workspace;

    #[test]
    fn lists_titles_tags_and_empty_folders_even_before_the_index_exists() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("Trips/Empty")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::create_dir_all(root.join("Trips/assets")).unwrap();
        fs::write(root.join("Trips/assets/map.png"), "x").unwrap();
        fs::write(root.join(".hidden/x.md"), "x").unwrap();
        fs::write(
            root.join("Trips/oslo.md"),
            "---\ntags: [travel, Norway]\n---\n# Oslo\n\nFjords and #food.\n",
        )
        .unwrap();
        let db = dir.path().join("index.sqlite3");
        let early = list(&root, 12, &db, true);
        assert_eq!(early.files.len(), 1);
        assert_eq!(early.files[0].title, "");
        assert_eq!(early.folders, ["Trips", "Trips/Empty"]);
        index_workspace(&db, &root, 12).unwrap();
        let listing = list(&root, 12, &db, false);
        assert_eq!(listing.files[0].title, "Oslo");
        assert_eq!(listing.files[0].excerpt, "Fjords and #food.");
        assert_eq!(listing.files[0].tags, ["Norway", "food", "travel"]);
        assert!(listing.files[0].modified > 0);
        assert_eq!(matches(&root, &db, "fjor"), ["Trips/oslo.md"]);
        assert!(matches(&root, &db, "zebra").is_empty());
    }

    /// `cargo test --release ten_thousand -- --ignored --nocapture`
    #[test]
    #[ignore = "timing"]
    fn ten_thousand_documents() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for index in 0..10_000 {
            let folder = root.join(format!("Folder {}", index % 200));
            fs::create_dir_all(&folder).unwrap();
            fs::write(
                folder.join(format!("Note {index}.md")),
                format!(
                    "# Note {index}\n\nSome words about topic {} #t{}\n\n[next](Note%20{}.md)\n",
                    index % 97,
                    index % 30,
                    (index + 200) % 10_000
                ),
            )
            .unwrap();
        }
        let db = dir.path().join("index.sqlite3");
        let time = |label: &str, work: &mut dyn FnMut()| {
            let started = Instant::now();
            work();
            println!("{label}: {:?}", started.elapsed());
        };
        time("first index", &mut || {
            index_workspace(&db, &root, 12).unwrap();
        });
        time("index again", &mut || {
            index_workspace(&db, &root, 12).unwrap();
        });
        time("list", &mut || {
            let listing = list(&root, 12, &db, false);
            assert_eq!(listing.files.len(), 10_000);
            println!(
                "json {} KB",
                serde_json::to_vec(&listing).unwrap().len() / 1024
            );
        });
        time("search", &mut || {
            assert!(matches(&root, &db, "topic").len() == MAX_MATCHES as usize);
        });
        let moves: Vec<_> = (0..200)
            .map(|index| {
                let name = format!("Note {}.md", index * 7);
                (
                    root.join(format!("Folder {}/{name}", index * 7 % 200)),
                    root.join(format!("Moved/{name}")),
                )
            })
            .collect();
        fs::create_dir_all(root.join("Moved")).unwrap();
        time("move 200", &mut || {
            relocate_all(&root, &moves, &[]).unwrap();
        });
    }
}
