//! File management inside an open workspace: create, rename, move, duplicate,
//! trash and reveal. The webview names entries by workspace-relative path only;
//! every path is resolved and checked here, nothing is ever overwritten, and
//! deleting always means the system trash.

use super::*;
use crate::asset_ops::{is_reserved_device_name, resolve_local_reference};
use crate::workspace_scan::{bounded_markdown_walk, read_bounded_markdown};
use serde::Serialize;

/// Result of a change: where the entry is now, and what happened to links.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Workspace-relative path of the created or moved entry.
    pub relative_path: String,
    /// Documents whose links were rewritten to follow the move.
    pub updated: Vec<String>,
    /// Documents that link here but were left alone (unsaved edits, bundles,
    /// or a file that could not be written).
    pub not_updated: Vec<String>,
}

fn invalid(message: impl Into<String>) -> CommandError {
    CommandError::Invalid(message.into())
}

/// A single file or folder name that works on Windows, macOS and Linux, so a
/// synced folder never holds a name another device cannot open.
fn checked_name(name: &str) -> Result<&str, CommandError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("Enter a name."));
    }
    if name.chars().count() > 200 {
        return Err(invalid("That name is too long."));
    }
    if name.starts_with('.') || name.ends_with('.') {
        return Err(invalid("A name cannot start or end with a dot."));
    }
    if let Some(character) = name
        .chars()
        .find(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(*ch))
    {
        return Err(invalid(format!(
            "A name cannot contain {}.",
            if character.is_control() {
                "control characters".to_owned()
            } else {
                character.to_string()
            }
        )));
    }
    if is_reserved_device_name(name) {
        return Err(invalid("Windows reserves that name. Choose another one."));
    }
    Ok(name)
}

fn relative_to(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// An entry the tree can show: a document or a folder, never the root and
/// never through a symbolic link.
fn entry_in(root: &Path, relative: &str) -> Result<PathBuf, CommandError> {
    let path = security::safe_child(root, relative)?;
    if path == root {
        return Err(invalid(
            "The workspace folder itself cannot be changed here.",
        ));
    }
    if path.is_dir() || security::is_document(&path) {
        Ok(path)
    } else {
        Err(invalid("Only documents and folders can be changed here."))
    }
}

fn same_entry(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn free_target(target: &Path) -> Result<(), CommandError> {
    if fs::symlink_metadata(target).is_ok() {
        return Err(invalid(format!(
            "“{}” already exists in that folder.",
            target.file_name().unwrap_or_default().to_string_lossy()
        )));
    }
    Ok(())
}

fn create_file(
    root: &Path,
    folder: &str,
    name: &str,
    source: &str,
) -> Result<PathBuf, CommandError> {
    let mut target = ensure_folder(root, folder)?.join(checked_name(name)?);
    if !security::is_document(&target) {
        // "Release 1.2" is a title, not a file type.
        let mut with_extension = target.into_os_string();
        with_extension.push(".md");
        target = with_extension.into();
    }
    if crate::textpack::is_pack(&target) {
        free_target(&target)?;
        let bytes = crate::textpack::build_for(&target, source.as_bytes(), &[])?;
        crate::asset_ops::create_asset_file_exclusive(&target, &bytes)?;
    } else {
        free_target(&target)?;
        crate::asset_ops::create_asset_file_exclusive(&target, source.as_bytes())?;
    }
    Ok(target)
}

fn duplicate_file(root: &Path, relative: &str) -> Result<PathBuf, CommandError> {
    let path = entry_in(root, relative)?;
    if path.is_dir() {
        return Err(invalid("Only documents can be duplicated."));
    }
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    let folder = path.parent().unwrap_or(root);
    let target = (1..1000)
        .map(|index| {
            let suffix = if index == 1 {
                String::new()
            } else {
                format!(" {index}")
            };
            folder.join(format!("{stem} copy{suffix}.{extension}"))
        })
        .find(|candidate| fs::symlink_metadata(candidate).is_err())
        .ok_or_else(|| invalid("There are too many copies already."))?;
    crate::asset_ops::create_asset_file_exclusive(&target, &fs::read(&path)?)?;
    Ok(target)
}

/// Where `path` is after each `from` became its `to`. No entry contains another.
fn moved(path: &Path, moves: &[(PathBuf, PathBuf)]) -> PathBuf {
    for (from, to) in moves {
        match path.strip_prefix(from) {
            Ok(rest) if rest.as_os_str().is_empty() => return to.clone(),
            Ok(rest) => return to.join(rest),
            Err(_) => {}
        }
    }
    path.to_path_buf()
}

/// `../guide/setup.md`, the way people write it in Markdown.
fn relative_reference(from_dir: &Path, target: &Path) -> String {
    let from: Vec<_> = from_dir.components().collect();
    let to: Vec<_> = target.components().collect();
    let shared = from
        .iter()
        .zip(&to)
        .take_while(|(left, right)| left == right)
        .count();
    let mut parts = vec!["..".to_owned(); from.len() - shared];
    parts.extend(
        to[shared..]
            .iter()
            .map(|part| part.as_os_str().to_string_lossy().into_owned()),
    );
    parts.join("/")
}

/// Rewrite the local links and images of one document so they still point at
/// the same files after a move. Works on byte ranges: text that is not a
/// destination is untouched. `path` is the document's location *before* it.
fn follow_move(
    source: &str,
    path: &Path,
    root: &Path,
    moves: &[(PathBuf, PathBuf)],
) -> Option<String> {
    let old_dir = path.parent()?;
    let new_path = moved(path, moves);
    let new_dir = new_path.parent()?;
    let rendered = markdown::render(source, "github");
    let mut patches: Vec<(usize, usize, String)> = Vec::new();
    for span in &rendered.source_map.spans {
        let attribute = match span.kind.as_str() {
            "link" => "target",
            "html_link" => "href",
            "image" | "html_image" => "src",
            _ => continue,
        };
        let Some(raw) = span.attrs.get(attribute).and_then(|value| value.as_str()) else {
            continue;
        };
        let written = raw.split(['#', '?']).next().unwrap_or_default().trim();
        if written.is_empty() || is_non_local_reference(written) {
            continue;
        }
        let Ok(target) = resolve_local_reference(old_dir, Some(root), written) else {
            continue;
        };
        let new_target = moved(&target, moves);
        if new_target == target && new_dir == old_dir {
            continue;
        }
        // `/docs/a.md` is relative to the repository, not to the document.
        let reference = if written.starts_with('/') {
            if new_target == target {
                continue;
            }
            format!("/{}", relative_to(root, &new_target))
        } else {
            let prefix = if written.starts_with("./") { "./" } else { "" };
            format!("{prefix}{}", relative_reference(new_dir, &new_target))
        };
        let reference = markdown_destination_path(&reference);
        if reference != written
            && let Some((start, end)) =
                crate::bundle_export::destination_range(source, span, written)
        {
            patches.push((start, end, reference));
        }
    }
    patches.sort();
    patches.dedup();
    if patches.is_empty() {
        return None;
    }
    let mut updated = source.to_owned();
    for (start, end, reference) in patches.into_iter().rev() {
        updated.replace_range(start..end, &reference);
    }
    Some(updated)
}

/// Which documents a move can touch, decided from their text alone so that a
/// library of thousands is not parsed to move one file.
struct Affected {
    names: Option<aho_corasick::AhoCorasick>,
}

impl Affected {
    fn new(moves: &[(PathBuf, PathBuf)]) -> Self {
        let names = moves
            .iter()
            .filter_map(|(from, _)| from.file_name())
            .map(|name| name.to_string_lossy().to_lowercase());
        Self {
            names: aho_corasick::AhoCorasick::new(names).ok(),
        }
    }

    /// A link to a moved entry has to spell its name, plainly or percent-encoded.
    fn may_link(&self, source: &str) -> bool {
        let Some(names) = &self.names else {
            return true;
        };
        // An HTML character reference can hide any letter; those are rare.
        if source.contains("&#") {
            return true;
        }
        let text = source.to_lowercase();
        names.is_match(&text)
            || (text.contains('%')
                && names.is_match(
                    percent_encoding::percent_decode_str(&text)
                        .collect::<Vec<_>>()
                        .as_slice(),
                ))
            || (text.contains("&amp;") && names.is_match(&text.replace("&amp;", "&")))
    }
}

/// Move one entry and make every link in the workspace follow it.
fn relocate(
    root: &Path,
    from: &Path,
    to: &Path,
    unsaved: &[PathBuf],
) -> Result<FileChange, CommandError> {
    let mut change = relocate_all(root, &[(from.to_path_buf(), to.to_path_buf())], unsaved)?;
    change.relative_path = relative_to(root, to);
    Ok(change)
}

/// Move entries and make every link in the workspace follow them, in one pass
/// over the documents. `unsaved` holds documents with edits that are not on
/// disk; their files stay untouched. Either everything moves or nothing does.
pub(crate) fn relocate_all(
    root: &Path,
    moves: &[(PathBuf, PathBuf)],
    unsaved: &[PathBuf],
) -> Result<FileChange, CommandError> {
    for (from, to) in moves {
        if to.starts_with(from) && to != from && from.is_dir() {
            return Err(invalid("A folder cannot be moved into itself."));
        }
        // `readme.md` → `README.md` is the same file on Windows and macOS.
        if !same_entry(from, to) {
            free_target(to)?;
        }
        if let Some(open) = unsaved.iter().find(|path| path.starts_with(from)) {
            return Err(invalid(format!(
                "Save “{}” first. It has unsaved changes.",
                open.file_name().unwrap_or_default().to_string_lossy()
            )));
        }
    }
    // Work out the new text first, while every path still resolves.
    let affected = Affected::new(moves);
    let mut pending = Vec::new();
    let mut change = FileChange::default();
    for path in bounded_markdown_walk(root, usize::MAX, &mut Vec::new()) {
        let Ok(bytes) = read_bounded_markdown(&path) else {
            continue;
        };
        let Ok((source, encoding, bom, line_ending, final_newline, sequences)) =
            decode_bytes(&bytes, &path)
        else {
            continue;
        };
        let moves_itself = moves.iter().any(|(from, _)| path.starts_with(from));
        if !moves_itself && !affected.may_link(&source) {
            continue;
        }
        let Some(updated) = follow_move(&source, &path, root, moves) else {
            continue;
        };
        let shown = relative_to(root, &moved(&path, moves));
        if crate::textpack::is_pack(&path) || unsaved.contains(&path) {
            change.not_updated.push(shown);
            continue;
        }
        let bytes = encode_source(
            &updated,
            &encoding,
            bom,
            &line_ending,
            final_newline,
            &sequences,
        )?;
        pending.push((
            moved(&path, moves),
            shown,
            revision_for(&bytes_of(&path)?),
            bytes,
        ));
    }
    for (index, (from, to)) in moves.iter().enumerate() {
        if let Err(error) = fs::rename(from, to) {
            for (from, to) in moves[..index].iter().rev() {
                let _ = fs::rename(to, from);
            }
            return Err(error.into());
        }
    }
    for (path, shown, revision, bytes) in pending {
        let _lock = acquire_write_lock(&path);
        // Someone else may have saved the file since it was read.
        let unchanged = fs::read(&path).is_ok_and(|current| revision_for(&current) == revision);
        if unchanged && atomic_write_locked(&path, &bytes).is_ok() {
            change.updated.push(shown);
        } else {
            change.not_updated.push(shown);
        }
    }
    let relative: Vec<_> = moves
        .iter()
        .map(|(from, to)| (relative_to(root, from), relative_to(root, to)))
        .collect();
    crate::library_groups::follow_moves(root, &relative);
    Ok(change)
}

fn bytes_of(path: &Path) -> Result<Vec<u8>, CommandError> {
    fs::read(path).map_err(CommandError::from)
}

/// Rename keeps the document type unless a supported one was typed.
fn renamed(path: &Path, name: &str) -> Result<PathBuf, CommandError> {
    let name = checked_name(name)?;
    let folder = path
        .parent()
        .ok_or_else(|| invalid("That entry cannot be renamed."))?;
    let target = folder.join(name);
    if path.is_dir() {
        return Ok(target);
    }
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    if !security::is_document(&target) {
        return Ok(folder.join(format!("{name}.{extension}")));
    }
    if crate::textpack::is_pack(path) != crate::textpack::is_pack(&target)
        || crate::textpack::is_slate(path) != crate::textpack::is_slate(&target)
    {
        return Err(invalid("Use Save As to change the file type."));
    }
    Ok(target)
}

fn workspace_root(state: &SharedState, id: &str) -> Result<PathBuf, CommandError> {
    workspace_record(state, id).map(|workspace| workspace.root)
}

fn unsaved_paths(state: &SharedState, ids: &[String]) -> Vec<PathBuf> {
    let state = lock_state(state);
    ids.iter()
        .filter_map(|id| state.documents.get(id))
        .map(|record| crate::textpack::user_path(&record.path))
        .collect()
}

#[tauri::command]
pub async fn create_workspace_file(
    app: AppHandle,
    workspace_id: String,
    folder: String,
    name: String,
    source: Option<String>,
) -> Result<FileChange, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let path = create_file(&root, &folder, &name, source.as_deref().unwrap_or_default())?;
        queue_workspace_index(&app, state.inner(), &workspace_id)?;
        Ok(FileChange {
            relative_path: relative_to(&root, &path),
            ..FileChange::default()
        })
    })
    .await
}

#[tauri::command]
pub async fn duplicate_workspace_file(
    app: AppHandle,
    workspace_id: String,
    relative_path: String,
) -> Result<FileChange, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let path = duplicate_file(&root, &relative_path)?;
        queue_workspace_index(&app, state.inner(), &workspace_id)?;
        Ok(FileChange {
            relative_path: relative_to(&root, &path),
            ..FileChange::default()
        })
    })
    .await
}

/// Rename (`new_name`) or move (`new_folder`) one entry.
#[tauri::command]
pub async fn move_workspace_entry(
    app: AppHandle,
    workspace_id: String,
    relative_path: String,
    new_name: Option<String>,
    new_folder: Option<String>,
    unsaved_document_ids: Vec<String>,
) -> Result<FileChange, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let from = entry_in(&root, &relative_path)?;
        let mut to = match new_name {
            Some(name) => renamed(&from, &name)?,
            None => from.clone(),
        };
        if let Some(folder) = new_folder {
            let folder = ensure_folder(&root, &folder)?;
            to = folder.join(to.file_name().unwrap_or_default());
        }
        if to == from {
            return Ok(FileChange {
                relative_path: relative_to(&root, &from),
                ..FileChange::default()
            });
        }
        let unsaved = unsaved_paths(state.inner(), &unsaved_document_ids);
        let change = relocate(&root, &from, &to, &unsaved)?;
        versions_follow(&app, &from, &to);
        queue_workspace_index(&app, state.inner(), &workspace_id)?;
        Ok(change)
    })
    .await
}

/// The saved earlier versions of a moved document, or of all in a moved folder.
fn versions_follow(app: &AppHandle, from: &Path, to: &Path) {
    if !to.is_dir() {
        return move_versions(app, from, to);
    }
    let back = [(to.to_path_buf(), from.to_path_buf())];
    for path in bounded_markdown_walk(to, usize::MAX, &mut Vec::new()) {
        move_versions(app, &moved(&path, &back), &path);
    }
}

/// Entries without the ones inside another chosen entry, which go along with it.
fn outermost(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.sort();
    paths.dedup();
    let mut kept: Vec<PathBuf> = Vec::with_capacity(paths.len());
    for path in paths {
        if !kept.iter().rev().any(|parent| path.starts_with(parent)) {
            kept.push(path);
        }
    }
    kept
}

/// `name.md`, or `name 2.md` when that is taken on disk or by another entry of the same move.
fn free_name_in(folder: &Path, from: &Path, taken: &[(PathBuf, PathBuf)]) -> PathBuf {
    let name = from.file_name().unwrap_or_default().to_string_lossy();
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !from.is_dir() => (stem, format!(".{extension}")),
        _ => (name.as_ref(), String::new()),
    };
    (1u32..)
        .map(|index| match index {
            1 => folder.join(name.as_ref()),
            _ => folder.join(format!("{stem} {index}{extension}")),
        })
        .find(|target| {
            fs::symlink_metadata(target).is_err() && !taken.iter().any(|(_, other)| other == target)
        })
        .unwrap_or_else(|| folder.join(name.as_ref()))
}

/// What happened to many entries at once.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkChange {
    /// Old and new workspace-relative paths; the new one is empty when it was deleted.
    pub moved: Vec<(String, String)>,
    pub updated: Vec<String>,
    pub not_updated: Vec<String>,
    /// Entries that could not be changed, with the reason.
    pub failed: Vec<(String, String)>,
}

/// Move many entries into one folder. Names that are taken get a number.
#[tauri::command]
pub async fn move_workspace_entries(
    app: AppHandle,
    workspace_id: String,
    relative_paths: Vec<String>,
    new_folder: String,
    unsaved_document_ids: Vec<String>,
) -> Result<BulkChange, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let mut entries = Vec::with_capacity(relative_paths.len());
        for relative in &relative_paths {
            entries.push(entry_in(&root, relative)?);
        }
        let folder = ensure_folder(&root, &new_folder)?;
        let mut moves: Vec<(PathBuf, PathBuf)> = Vec::new();
        for from in outermost(entries) {
            if from.parent() == Some(folder.as_path()) {
                continue;
            }
            let to = free_name_in(&folder, &from, &moves);
            moves.push((from, to));
        }
        if moves.is_empty() {
            return Ok(BulkChange::default());
        }
        let unsaved = unsaved_paths(state.inner(), &unsaved_document_ids);
        let change = relocate_all(&root, &moves, &unsaved)?;
        for (from, to) in &moves {
            versions_follow(&app, from, to);
        }
        queue_workspace_index(&app, state.inner(), &workspace_id)?;
        Ok(BulkChange {
            moved: moves
                .iter()
                .map(|(from, to)| (relative_to(&root, from), relative_to(&root, to)))
                .collect(),
            updated: change.updated,
            not_updated: change.not_updated,
            failed: Vec::new(),
        })
    })
    .await
}

/// Delete many entries, to the trash or the phone's "Recently deleted".
#[tauri::command]
pub async fn trash_workspace_entries(
    app: AppHandle,
    workspace_id: String,
    relative_paths: Vec<String>,
) -> Result<BulkChange, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let mut change = BulkChange::default();
        let mut entries = Vec::with_capacity(relative_paths.len());
        for relative in relative_paths {
            match entry_in(&root, &relative) {
                Ok(path) => entries.push(path),
                Err(error) => change.failed.push((relative, error.to_string())),
            }
        }
        for path in outermost(entries) {
            let shown = relative_to(&root, &path);
            match move_to_trash(&root, &path) {
                Ok(()) => change.moved.push((shown, String::new())),
                Err(error) => change.failed.push((shown, error.to_string())),
            }
        }
        queue_workspace_index(&app, state.inner(), &workspace_id)?;
        Ok(change)
    })
    .await
}

/// Make an empty folder, with its parents when they are missing.
#[tauri::command]
pub async fn create_workspace_folder(
    app: AppHandle,
    workspace_id: String,
    folder: String,
) -> Result<String, CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let path = ensure_folder(&root, &folder)?;
        if path == root {
            return Err(invalid("Enter a name."));
        }
        Ok(relative_to(&root, &path))
    })
    .await
}

/// A folder of the workspace, created when it does not exist yet. The empty
/// path is the root.
fn ensure_folder(root: &Path, relative: &str) -> Result<PathBuf, CommandError> {
    let mut current = root.to_path_buf();
    for part in relative.split(['/', '\\']).filter(|part| !part.is_empty()) {
        let next = current.join(checked_name(part)?);
        if fs::symlink_metadata(&next).is_err() {
            fs::create_dir(&next)?;
        }
        // Re-resolve each step: a link must not lead out of the workspace.
        current = security::safe_child(root, &relative_to(root, &next))?;
        if !current.is_dir() {
            return Err(invalid(format!("“{part}” is not a folder.")));
        }
    }
    Ok(current)
}

#[tauri::command]
pub async fn trash_workspace_entry(
    app: AppHandle,
    workspace_id: String,
    relative_path: String,
) -> Result<(), CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let path = entry_in(&root, &relative_path)?;
        move_to_trash(&root, &path)?;
        queue_workspace_index(&app, state.inner(), &workspace_id)
    })
    .await
}

#[cfg(desktop)]
fn move_to_trash(_root: &Path, path: &Path) -> Result<(), CommandError> {
    // The Windows shell does not accept `\\?\` paths.
    trash::delete(crate::display_path::reveal_path(path)).map_err(|error| {
        CommandError::Io(format!(
            "Could not move it to the trash, so nothing was deleted: {error}"
        ))
    })
}

#[cfg(mobile)]
fn move_to_trash(root: &Path, path: &Path) -> Result<(), CommandError> {
    crate::mobile_library::delete(root, path)
}

#[tauri::command]
pub async fn reveal_workspace_entry(
    app: AppHandle,
    workspace_id: String,
    relative_path: String,
) -> Result<(), CommandError> {
    run_blocking(move || {
        let state = app.state::<SharedState>();
        let root = workspace_root(state.inner(), &workspace_id)?;
        let path = if relative_path.is_empty() {
            root
        } else {
            entry_in(&root, &relative_path)?
        };
        app.opener()
            .reveal_item_in_dir(crate::display_path::reveal_path(&path))
            .map_err(|error| CommandError::Io(format!("Could not show the file: {error}")))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{TempDir, tempdir};

    fn workspace(files: &[(&str, &str)]) -> (TempDir, PathBuf) {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for (name, text) in files {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        (dir, root)
    }

    fn read(root: &Path, name: &str) -> String {
        fs::read_to_string(root.join(name)).unwrap()
    }

    #[test]
    fn links_follow_a_file_that_moves_and_everything_else_stays_byte_for_byte() {
        let (_dir, root) = workspace(&[
            (
                "guide/setup.md",
                "[home](../README.md#top) ![p](img/a%20b.png)\r\n[ref]\r\n\r\n[ref]: ../README.md\r\n",
            ),
            ("guide/img/a b.png", "png"),
            (
                "README.md",
                "[Setup](guide/setup.md#one \"T\") and `guide/setup.md`\n\n<a href=\"guide/setup.md\">x</a> [web](https://e.com/guide/setup.md) [root](/guide/setup.md)\n",
            ),
            ("other.md", "[same](README.md)\n"),
        ]);
        let folder = ensure_folder(&root, "docs/new").unwrap();
        let change = relocate(
            &root,
            &root.join("guide/setup.md"),
            &folder.join("install guide.md"),
            &[],
        )
        .unwrap();
        assert_eq!(change.relative_path, "docs/new/install guide.md");
        assert_eq!(change.updated.len(), 2, "{change:?}");
        assert_eq!(
            read(&root, "README.md"),
            "[Setup](docs/new/install%20guide.md#one \"T\") and `guide/setup.md`\n\n<a href=\"docs/new/install%20guide.md\">x</a> [web](https://e.com/guide/setup.md) [root](/docs/new/install%20guide.md)\n"
        );
        assert_eq!(
            read(&root, "docs/new/install guide.md"),
            "[home](../../README.md#top) ![p](../../guide/img/a%20b.png)\r\n[ref]\r\n\r\n[ref]: ../../README.md\r\n"
        );
        assert_eq!(read(&root, "other.md"), "[same](README.md)\n");
    }

    #[test]
    fn many_files_move_in_one_pass_and_link_to_each_other_afterwards() {
        let (_dir, root) = workspace(&[
            ("a.md", "[b](b.md) [c](c.md)\n"),
            ("b.md", "[a](a.md)\n"),
            ("c.md", "[a](A%2Emd) [b](./b.md)\n"),
            ("Kept/a.md", "taken\n"),
        ]);
        let folder = root.join("Kept");
        let mut moves = Vec::new();
        for name in ["a.md", "b.md"] {
            let from = root.join(name);
            let to = free_name_in(&folder, &from, &moves);
            moves.push((from, to));
        }
        assert_eq!(moves[0].1, folder.join("a 2.md"));
        relocate_all(&root, &moves, &[]).unwrap();
        assert_eq!(read(&root, "Kept/a.md"), "taken\n");
        assert_eq!(read(&root, "Kept/a 2.md"), "[b](b.md) [c](../c.md)\n");
        assert_eq!(read(&root, "Kept/b.md"), "[a](a%202.md)\n");
        assert!(read(&root, "c.md").contains("(./Kept/b.md)"));
    }

    #[test]
    fn a_folder_and_a_file_inside_it_move_once() {
        let inside = PathBuf::from("/w/a/b.md");
        let kept = outermost(vec![inside, "/w/a".into(), "/w/ab.md".into()]);
        assert_eq!(kept, [PathBuf::from("/w/a"), "/w/ab.md".into()]);
    }

    #[test]
    fn renaming_a_folder_updates_links_into_it_but_not_inside_it() {
        let (_dir, root) = workspace(&[
            ("a/one.md", "[two](two.md) [up](../top.md)\n"),
            ("a/two.md", "x\n"),
            ("top.md", "[one](a/one.md)\n"),
        ]);
        let change = relocate(&root, &root.join("a"), &root.join("b"), &[]).unwrap();
        assert_eq!(change.updated, ["top.md"]);
        assert_eq!(read(&root, "top.md"), "[one](b/one.md)\n");
        assert_eq!(read(&root, "b/one.md"), "[two](two.md) [up](../top.md)\n");
        assert!(relocate(&root, &root.join("b"), &root.join("b/c"), &[]).is_err());
    }

    #[test]
    fn unsaved_documents_block_their_own_move_and_are_never_rewritten() {
        let (_dir, root) = workspace(&[("a.md", "x\n"), ("b.md", "[a](a.md)\n")]);
        let (a, b) = (root.join("a.md"), root.join("b.md"));
        assert!(relocate(&root, &a, &root.join("c.md"), std::slice::from_ref(&a)).is_err());
        assert!(a.is_file());
        let change = relocate(&root, &a, &root.join("c.md"), &[b]).unwrap();
        assert_eq!(change.not_updated, ["b.md"]);
        assert_eq!(read(&root, "b.md"), "[a](a.md)\n");
    }

    #[test]
    fn nothing_is_ever_overwritten() {
        let (_dir, root) = workspace(&[("a.md", "a"), ("b.md", "b")]);
        assert!(relocate(&root, &root.join("a.md"), &root.join("b.md"), &[]).is_err());
        assert!(create_file(&root, "", "b", "new").is_err());
        assert_eq!(read(&root, "b.md"), "b");
        let copy = duplicate_file(&root, "a.md").unwrap();
        assert_eq!(copy.file_name().unwrap(), "a copy.md");
        assert_eq!(
            duplicate_file(&root, "a.md").unwrap().file_name().unwrap(),
            "a copy 2.md"
        );
    }

    #[test]
    fn names_and_paths_cannot_leave_the_workspace() {
        let (_dir, root) = workspace(&[("a.md", "a"), ("notes.txt", "t")]);
        for name in [
            "", "..", "../x", "a/b", "NUL", "con.md", "x:y", ".hidden", "end.",
        ] {
            assert!(create_file(&root, "", name, "").is_err(), "{name:?}");
        }
        for path in ["", ".", "..", "notes.txt", "missing.md"] {
            assert!(entry_in(&root, path).is_err(), "{path:?}");
        }
        assert!(ensure_folder(&root, "../out").is_err());
        let made = create_file(&root, "", "Release 1.2", "# R\n").unwrap();
        assert_eq!(made.file_name().unwrap(), "Release 1.2.md");
    }

    #[test]
    fn rename_keeps_the_type_and_allows_a_change_of_case() {
        let (_dir, root) = workspace(&[("readme.md", "x")]);
        let path = root.join("readme.md");
        assert_eq!(
            renamed(&path, "Guide v2.0").unwrap(),
            root.join("Guide v2.0.md")
        );
        assert!(renamed(&path, "x.textpack").is_err());
        let change = relocate(&root, &path, &renamed(&path, "README").unwrap(), &[]).unwrap();
        assert_eq!(change.relative_path, "README.md");
        let name = fs::read_dir(&root).unwrap().next().unwrap().unwrap();
        assert_eq!(name.file_name(), "README.md");
    }
}
