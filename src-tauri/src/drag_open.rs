//! Drag a Markdown file or a folder onto the window to open it.
//!
//! The webview never sees a dropped path. While a drag is over the window the webview receives only
//! a path-free `drag-state` event (what is being dragged, as counts) so it can show a drop overlay.
//! On the drop, native code classifies the paths, issues the same single-use, expiring path grants
//! the picker, the command line, and a second instance use (`document` / `workspace` kinds), and
//! emits them as `drop-open`; the webview then opens them through the normal grant commands.
//!
//! Dropped image files keep their own flow: they are issued `asset-drop` grants and emitted with the
//! drop position, exactly as before, so dropping an image onto the editor still inserts it as an
//! asset. A drop of Markdown and images does both.

use crate::{security, store};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{DragDropEvent, Emitter, Manager, Webview};
use tauri_plugin_log::log;

/// Documents opened by one drop. More than this are reported as skipped, never silently dropped.
const MAX_OPEN_DOCUMENTS: usize = 10;
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DropKind {
    /// A Markdown file (`.md`, `.markdown`, `.mdown`, `.mkdown`), or a file of
    /// another app that opens by being converted.
    Document,
    /// A directory, opened as a workspace.
    Folder,
    /// An image, handled by the editor's asset flow.
    Image,
    /// Anything else (including `.txt`, which is not a supported document type).
    Unsupported,
}

/// Classify one dropped path. Markdown is recognised by extension alone (no filesystem access);
/// the grant step re-checks that it is a real file. Only other paths are asked whether they are
/// directories.
pub(crate) fn classify(path: &Path, is_dir: impl Fn(&Path) -> bool) -> DropKind {
    if security::is_document(path) {
        return DropKind::Document;
    }
    if is_dir(path) {
        return DropKind::Folder;
    }
    if crate::convert_commands::is_convertible(path) {
        return DropKind::Document;
    }
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some(extension) if IMAGE_EXTENSIONS.contains(&extension) => DropKind::Image,
        _ => DropKind::Unsupported,
    }
}

/// What is being dragged, as counts only: safe to send to the webview.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DragSummary {
    pub documents: usize,
    pub folders: usize,
    pub images: usize,
    pub unsupported: usize,
}

pub(crate) fn summarize(paths: &[PathBuf], is_dir: impl Fn(&Path) -> bool) -> DragSummary {
    let mut summary = DragSummary::default();
    for path in paths {
        match classify(path, &is_dir) {
            DropKind::Document => summary.documents += 1,
            DropKind::Folder => summary.folders += 1,
            DropKind::Image => summary.images += 1,
            DropKind::Unsupported => summary.unsupported += 1,
        }
    }
    summary
}

/// `drag-state` payload: `active` is false when the drag left or ended.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DragStatePayload {
    active: bool,
    #[serde(flatten)]
    summary: DragSummary,
}

/// What a drop will do, decided from the paths alone.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct DropPlan {
    pub documents: Vec<PathBuf>,
    pub folder: Option<PathBuf>,
    /// Files for the editor's asset flow.
    pub assets: Vec<PathBuf>,
    /// Documents beyond the cap and folders beyond the first.
    pub skipped: usize,
}

pub(crate) fn plan_drop(paths: &[PathBuf], is_dir: impl Fn(&Path) -> bool) -> DropPlan {
    let mut plan = DropPlan::default();
    let mut other_files = Vec::new();
    for path in paths {
        match classify(path, &is_dir) {
            DropKind::Document if plan.documents.len() < MAX_OPEN_DOCUMENTS => {
                plan.documents.push(path.clone());
            }
            DropKind::Document => plan.skipped += 1,
            DropKind::Folder if plan.folder.is_none() => plan.folder = Some(path.clone()),
            DropKind::Folder => plan.skipped += 1,
            DropKind::Image => plan.assets.push(path.clone()),
            DropKind::Unsupported => other_files.push(path.clone()),
        }
    }
    // With nothing to open, unsupported files still go to the asset flow, which tells the user
    // which image types are accepted. Beside something to open they are ignored.
    if plan.documents.is_empty() && plan.folder.is_none() {
        plan.assets.extend(other_files);
    }
    plan
}

/// A one-use grant for a dropped document, re-checked as an existing file now.
fn grant_document(state: &store::SharedState, path: &Path) -> Option<store::PathGrant> {
    let canonical = security::canonical_existing(&path.to_string_lossy()).ok()?;
    let kind = crate::convert_commands::grant_kind(&canonical)?;
    store::issue_path_grant(state, canonical, kind).ok()
}

/// A one-use grant for a dropped folder, re-checked as an existing directory now.
fn grant_workspace(state: &store::SharedState, path: &Path) -> Option<store::PathGrant> {
    let canonical = security::canonical_workspace(&path.to_string_lossy()).ok()?;
    store::issue_path_grant(state, canonical, store::PathGrantKind::Workspace).ok()
}

/// Grants for everything a drop opens: the folder first (so the files open inside it), then the
/// documents. The second value counts what could not be granted or was skipped.
pub(crate) fn open_grants(
    state: &store::SharedState,
    plan: &DropPlan,
) -> (Vec<store::PathGrant>, usize) {
    let mut grants = Vec::new();
    let mut skipped = plan.skipped;
    if let Some(folder) = &plan.folder {
        match grant_workspace(state, folder) {
            Some(grant) => grants.push(grant),
            None => skipped += 1,
        }
    }
    for document in &plan.documents {
        match grant_document(state, document) {
            Some(grant) => grants.push(grant),
            None => skipped += 1,
        }
    }
    (grants, skipped)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetDropPosition {
    x: f64,
    y: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetDropPayload {
    grants: Vec<store::AssetDropGrant>,
    position: AssetDropPosition,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DropOpenPayload {
    grants: Vec<store::PathGrant>,
    skipped: usize,
}

fn emit_drag_state<R: tauri::Runtime>(webview: &Webview<R>, active: bool, summary: DragSummary) {
    log_emit(
        webview.emit("drag-state", DragStatePayload { active, summary }),
        "emit drag-state",
    );
}

fn log_emit(result: tauri::Result<()>, what: &str) {
    if let Err(error) = result {
        log::warn!("{what} failed: {error}");
    }
}

/// Entry point for the webview's drag-and-drop events.
pub(crate) fn on_drag_drop<R: tauri::Runtime>(webview: &Webview<R>, event: &DragDropEvent) {
    match event {
        DragDropEvent::Enter { paths, .. } => {
            emit_drag_state(webview, true, summarize(paths, Path::is_dir));
        }
        DragDropEvent::Leave => emit_drag_state(webview, false, DragSummary::default()),
        DragDropEvent::Drop { paths, position } => {
            emit_drag_state(webview, false, DragSummary::default());
            let webview = webview.clone();
            let paths = paths.clone();
            let (x, y) = (position.x, position.y);
            // Resolving paths can touch slow (network) locations; keep it off the event thread.
            tauri::async_runtime::spawn_blocking(move || finish_drop(&webview, &paths, x, y));
        }
        _ => {}
    }
}

fn finish_drop<R: tauri::Runtime>(webview: &Webview<R>, paths: &[PathBuf], x: f64, y: f64) {
    let plan = plan_drop(paths, Path::is_dir);
    let state = webview.state::<store::SharedState>();
    let (grants, skipped) = open_grants(state.inner(), &plan);
    if !grants.is_empty() || skipped > 0 {
        log_emit(
            webview.emit("drop-open", DropOpenPayload { grants, skipped }),
            "emit drop-open",
        );
    }
    if !plan.assets.is_empty() {
        let grants = store::issue_asset_drop_grants(state.inner(), plan.assets);
        log_emit(
            webview.emit(
                "asset-drop",
                AssetDropPayload {
                    grants,
                    position: AssetDropPosition { x, y },
                },
            ),
            "emit asset-drop",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn paths(items: &[&str]) -> Vec<PathBuf> {
        items.iter().map(PathBuf::from).collect()
    }

    fn never_dir(_: &Path) -> bool {
        false
    }

    #[test]
    fn classifies_markdown_folders_images_and_everything_else() {
        let is_dir = |path: &Path| path.ends_with("notes");
        assert_eq!(
            classify(Path::new("a/Readme.MD"), is_dir),
            DropKind::Document
        );
        assert_eq!(
            classify(Path::new("a/x.markdown"), is_dir),
            DropKind::Document
        );
        assert_eq!(classify(Path::new("a/x.mdown"), is_dir), DropKind::Document);
        assert_eq!(
            classify(Path::new("a/x.mkdown"), is_dir),
            DropKind::Document
        );
        assert_eq!(classify(Path::new("a/notes"), is_dir), DropKind::Folder);
        assert_eq!(classify(Path::new("a/pic.PNG"), is_dir), DropKind::Image);
        assert_eq!(classify(Path::new("a/pic.avif"), is_dir), DropKind::Image);
        assert_eq!(
            classify(Path::new("a/todo.txt"), is_dir),
            DropKind::Unsupported
        );
        assert_eq!(
            classify(Path::new("a/noext"), is_dir),
            DropKind::Unsupported
        );
    }

    #[test]
    fn summary_counts_kinds_and_carries_no_paths() {
        let is_dir = |path: &Path| path.ends_with("dir");
        let summary = summarize(
            &paths(&["/x/a.md", "/x/b.md", "/x/dir", "/x/p.jpg", "/x/t.txt"]),
            is_dir,
        );
        assert_eq!(
            summary,
            DragSummary {
                documents: 2,
                folders: 1,
                images: 1,
                unsupported: 1
            }
        );
        let json = serde_json::to_string(&DragStatePayload {
            active: true,
            summary,
        })
        .expect("payload serialises");
        assert_eq!(
            json,
            r#"{"active":true,"documents":2,"folders":1,"images":1,"unsupported":1}"#
        );
        assert!(!json.contains("/x/"), "a drag payload must be path-free");
    }

    #[test]
    fn plan_opens_documents_and_the_first_folder_and_leaves_images_to_the_asset_flow() {
        let is_dir = |path: &Path| path.to_string_lossy().contains("dir");
        let plan = plan_drop(
            &paths(&[
                "/a/one.md",
                "/a/dir1",
                "/a/dir2",
                "/a/pic.png",
                "/a/skip.txt",
            ]),
            is_dir,
        );
        assert_eq!(plan.documents, paths(&["/a/one.md"]));
        assert_eq!(plan.folder, Some(PathBuf::from("/a/dir1")));
        assert_eq!(plan.assets, paths(&["/a/pic.png"]));
        assert_eq!(plan.skipped, 1, "the second folder is reported, not opened");
    }

    #[test]
    fn plan_caps_documents_and_reports_the_rest() {
        let many: Vec<PathBuf> = (0..MAX_OPEN_DOCUMENTS + 3)
            .map(|index| PathBuf::from(format!("/a/{index}.md")))
            .collect();
        let plan = plan_drop(&many, never_dir);
        assert_eq!(plan.documents.len(), MAX_OPEN_DOCUMENTS);
        assert_eq!(plan.skipped, 3);
    }

    #[test]
    fn unsupported_files_reach_the_asset_flow_only_when_nothing_opens() {
        let alone = plan_drop(&paths(&["/a/todo.txt"]), never_dir);
        assert_eq!(alone.assets, paths(&["/a/todo.txt"]));
        let beside = plan_drop(&paths(&["/a/todo.txt", "/a/read.md"]), never_dir);
        assert!(beside.assets.is_empty());
    }

    #[test]
    fn grants_are_single_use_kind_checked_and_refuse_missing_or_wrong_paths() {
        let dir = tempfile::tempdir().expect("temp dir");
        let note = dir.path().join("note.md");
        fs::write(&note, "# Hi\n").expect("write note");
        let text = dir.path().join("plain.txt");
        fs::write(&text, "x").expect("write text");
        let state = store::initial_state();

        let plan = DropPlan {
            documents: vec![note.clone(), dir.path().join("missing.md")],
            folder: Some(dir.path().to_path_buf()),
            ..DropPlan::default()
        };
        let (grants, skipped) = open_grants(&state, &plan);
        assert_eq!(skipped, 1, "the missing document is skipped");
        assert_eq!(
            grants
                .iter()
                .map(|grant| grant.kind.as_str())
                .collect::<Vec<_>>(),
            vec!["workspace", "document"],
            "the folder opens first so the file lands inside it"
        );

        let document = grants
            .iter()
            .find(|grant| grant.kind == "document")
            .unwrap();
        let workspace = grants
            .iter()
            .find(|grant| grant.kind == "workspace")
            .unwrap();
        // A grant opens only what it was issued for, and only once.
        assert!(
            store::take_path_grant(
                &state,
                document.token.clone(),
                store::PathGrantKind::Workspace
            )
            .is_err()
        );
        let path = store::take_path_grant(
            &state,
            document.token.clone(),
            store::PathGrantKind::Document,
        )
        .expect("document grant is valid once");
        assert_eq!(path, note.canonicalize().expect("canonical note"));
        assert!(
            store::take_path_grant(
                &state,
                document.token.clone(),
                store::PathGrantKind::Document
            )
            .is_err(),
            "a drop grant cannot be replayed"
        );
        assert!(
            store::take_path_grant(
                &state,
                workspace.token.clone(),
                store::PathGrantKind::Workspace
            )
            .is_ok()
        );

        // A non-Markdown file and a path that is not a directory never receive a grant.
        assert!(grant_document(&state, &text).is_none());
        assert!(grant_workspace(&state, &note).is_none());
    }
}
