//! Opening documents of other apps: Office, OpenDocument, CSV, web pages and
//! Google documents.
//!
//! A chosen file is read once, through its one-use grant, and never written.
//! The result is *staged*: an unsaved document whose private folder already
//! holds the converted pictures, so the preview, "Just read it" and an ordinary
//! Save As all work on it. Saving writes a new document the user can see.

use crate::asset_ops::{create_asset_file_exclusive, rollback_created_assets};
use crate::convert::{self, Converted, ExtraFile, Image, Kind, google};
use crate::store::{self, CommandError, PathGrant, PathGrantKind, SharedState, StoredDocument};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_log::log;
use url::Url;
use uuid::Uuid;

/// Folder of the staged conversions, beside the other unsaved documents.
const STAGED_DIR: &str = "converted";
const ASSETS: &str = "assets";
/// What the file picker offers besides Markdown. `convert::Kind` decides.
pub(crate) const PICKER_EXTENSIONS: &[&str] = &[
    "slate", "md", "markdown", "mdown", "mkdown", "textpack", "docx", "docm", "odt", "xlsx",
    "xlsm", "xls", "ods", "csv", "tsv", "pptx", "pptm", "ppsx", "odp", "html", "htm", "gdoc",
    "gsheet", "gslides",
];
const GOOGLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Staged folders of earlier runs are removed after this long.
const STALE_AFTER: Duration = Duration::from_secs(2 * 24 * 60 * 60);
const MAX_HTML_IMAGES: usize = 2000;
const MAX_STAGED: usize = 32;

struct Staged {
    title: String,
    markdown: String,
}

/// Conversions that are shown in the dialog and not yet opened or discarded.
#[derive(Default)]
pub struct StagedConversions(Mutex<HashMap<String, Staged>>);

impl StagedConversions {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Staged>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn get(&self, document_id: &str) -> Result<(String, String), CommandError> {
        self.lock()
            .get(document_id)
            .map(|staged| (staged.title.clone(), staged.markdown.clone()))
            .ok_or_else(|| CommandError::NotOpen("This document is no longer open.".into()))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedInfo {
    document_id: String,
    name: String,
    kind: &'static str,
    title: String,
    markdown: String,
    notes: Vec<String>,
}

/// What a chosen file turned out to be.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Imported {
    Document(ConvertedInfo),
    /// Converted by the webview's sanitizer, then handed back for staging.
    Html {
        name: String,
        html: String,
    },
    /// Only a pointer; the document itself is at Google.
    Google {
        name: String,
        link: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlImage {
    name: String,
    base64: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaveFormat {
    Slate,
    Md,
}

impl SaveFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Slate => "slate",
            Self::Md => "md",
        }
    }
}

impl From<convert::ConvertError> for CommandError {
    fn from(error: convert::ConvertError) -> Self {
        Self::Invalid(error.to_string())
    }
}

/// Whether the app can open this file by converting it.
pub(crate) fn is_convertible(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| Kind::of_name(name).is_some())
}

/// The grant a file gets when the user opens it: a document, or an import.
pub(crate) fn grant_kind(path: &Path) -> Option<PathGrantKind> {
    if crate::security::is_document(path) {
        Some(PathGrantKind::Document)
    } else if is_convertible(path) {
        Some(PathGrantKind::Import)
    } else {
        None
    }
}

fn staged_root(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("untitled").join(STAGED_DIR))
        .map_err(|error| CommandError::Unavailable(error.to_string()))
}

/// Whether `document` is the unsaved text of a conversion, whose pictures are
/// real files that a saved copy has to take along.
pub(crate) fn is_staged(document: &Path) -> bool {
    let mut folders = document.ancestors().skip(2);
    let is = |folder: Option<&Path>, name: &str| {
        folder
            .and_then(Path::file_name)
            .is_some_and(|found| found == name)
    };
    is(folders.next(), STAGED_DIR) && is(folders.next(), "untitled")
}

/// Files beside a staged document that are not pictures and that `source`
/// refers to, as bundle entries.
pub(crate) fn extra_files(document: &Path, source: &str) -> Vec<(String, Vec<u8>)> {
    if !is_staged(document) {
        return Vec::new();
    }
    staged_files(document)
        .into_iter()
        .filter(|(name, _)| name.ends_with(".csv") && source.contains(&format!("{ASSETS}/{name}")))
        .filter_map(|(name, path)| Some((format!("{ASSETS}/{name}"), fs::read(path).ok()?)))
        .collect()
}

/// Names and paths of the pictures and tables that belong to a staged document.
fn staged_files(document: &Path) -> Vec<(String, PathBuf)> {
    let Some(folder) = document.parent().map(|parent| parent.join(ASSETS)) else {
        return Vec::new();
    };
    let mut files: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
        .collect();
    files.sort();
    files
}

/// Write a conversion into its own private folder and return the unsaved
/// document that stands for it. Its text is not written.
fn write_staged(root: &Path, converted: &Converted) -> Result<StoredDocument, CommandError> {
    let id = Uuid::new_v4();
    let folder = root.join(id.simple().to_string());
    let assets = folder.join(ASSETS);
    let write = || -> std::io::Result<()> {
        fs::create_dir_all(&assets)?;
        let files = converted
            .images
            .iter()
            .map(|image| (&image.name, &image.bytes))
            .chain(converted.files.iter().map(|file| (&file.name, &file.bytes)));
        for (name, bytes) in files {
            create_asset_file_exclusive(&assets.join(name), bytes)?;
        }
        Ok(())
    };
    if let Err(error) = write() {
        let _ = fs::remove_dir_all(&folder);
        return Err(CommandError::Io(format!(
            "Could not store the converted document: {error}"
        )));
    }
    let name = crate::mobile_files::sanitize_file_name(&format!("{}.md", converted.title));
    Ok(StoredDocument {
        id: format!("{}{id}", store::UNTITLED_DOCUMENT_PREFIX),
        path: folder.join(name),
        workspace_id: None,
        encoding: "UTF-8".into(),
        bom: false,
        line_ending: "\n".into(),
        final_newline: true,
        newline_sequences: vec!["\n".into()],
    })
}

fn stage(
    app: &AppHandle,
    name: String,
    kind: &'static str,
    converted: Converted,
) -> Result<ConvertedInfo, CommandError> {
    let conversions = app.state::<StagedConversions>();
    if conversions.lock().len() >= MAX_STAGED {
        return Err(CommandError::Unavailable(
            "Too many documents are waiting. Close some of them first.".into(),
        ));
    }
    let record = write_staged(&staged_root(app)?, &converted)?;
    let document_id = record.id.clone();
    store::lock_state(app.state::<SharedState>().inner())
        .documents
        .insert(document_id.clone(), record);
    conversions.lock().insert(
        document_id.clone(),
        Staged {
            title: converted.title.clone(),
            markdown: converted.markdown.clone(),
        },
    );
    Ok(ConvertedInfo {
        document_id,
        name,
        kind,
        title: converted.title,
        markdown: converted.markdown,
        notes: converted.notes,
    })
}

/// Read a chosen file and convert it. Nothing is requested from the network.
#[tauri::command]
pub async fn convert_import(app: AppHandle, token: String) -> Result<Imported, CommandError> {
    store::run_blocking(move || {
        let state = app.state::<SharedState>();
        let path = store::take_path_grant(state.inner(), token, PathGrantKind::Import)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_owned();
        let bytes = store::read_bounded_file(
            &path,
            store::MAX_IMPORT_BYTES,
            "This file is larger than 30 MB, which is too large to convert.",
        );
        // On a phone this is a private copy that has served its purpose.
        #[cfg(mobile)]
        crate::mobile_files::forget_import(&app, &path);
        let bytes = bytes?;
        match Kind::of_file(&name, &bytes) {
            Some(Kind::Html) => Ok(Imported::Html {
                name,
                html: convert::text::decode(&bytes),
            }),
            Some(Kind::GoogleStub) => Ok(Imported::Google {
                link: google::GoogleFile::from_stub(&name, &bytes)?.link(),
                name: convert::title_of(&name),
            }),
            kind => {
                let converted = convert::convert_document(&name, &bytes)?;
                let label = kind.map_or("Document", Kind::label);
                stage(&app, name, label, converted).map(Imported::Document)
            }
        }
    })
    .await
}

/// Take a web page the webview converted. The pictures come out of the page
/// itself and are checked like any other.
#[tauri::command]
pub async fn stage_converted_html(
    app: AppHandle,
    name: String,
    markdown: String,
    images: Vec<HtmlImage>,
    notes: Vec<String>,
) -> Result<ConvertedInfo, CommandError> {
    store::run_blocking(move || {
        if markdown.len() as u64 > store::MAX_IMPORT_BYTES || images.len() > MAX_HTML_IMAGES {
            return Err(CommandError::TooLarge(
                "This page is too large to convert.".into(),
            ));
        }
        let converted = Converted {
            title: convert::title_of(&name),
            markdown,
            images: images
                .into_iter()
                .map(html_image)
                .collect::<Result<_, _>>()?,
            files: Vec::<ExtraFile>::new(),
            notes,
        };
        stage(&app, name, Kind::Html.label(), converted)
    })
    .await
}

fn html_image(image: HtmlImage) -> Result<Image, CommandError> {
    let invalid = || CommandError::Invalid("A picture in this page is damaged.".into());
    let bytes = BASE64.decode(image.base64).map_err(|_| invalid())?;
    let extension = convert::image_extension(&bytes).ok_or_else(invalid)?;
    let stem = image
        .name
        .strip_suffix(&format!(".{extension}"))
        .filter(|stem| convert::text::slug(stem) == *stem)
        .ok_or_else(invalid)?;
    if bytes.len() as u64 > convert::MAX_IMAGE_BYTES {
        return Err(invalid());
    }
    Ok(Image {
        name: format!("{stem}.{extension}"),
        bytes,
    })
}

/// Download a Google document that is shared by link, and convert it. Only the
/// button that says so calls this.
#[tauri::command]
pub async fn convert_google_link(
    app: AppHandle,
    link: String,
) -> Result<ConvertedInfo, CommandError> {
    store::run_blocking(move || {
        let file = google::GoogleFile::from_link(&link)?;
        let deadline = Instant::now() + GOOGLE_TIMEOUT;
        let (title, bytes) = google::fetch(&file, |url| request(url, deadline))
            .map_err(|problem| CommandError::Network(problem.explain(file.kind).to_string()))?;
        let title = title.unwrap_or_else(|| "Google document".into());
        let name = format!("{title}.{}", file.kind.extension());
        let converted = convert::convert_document(&name, &bytes)?;
        let kind = match file.kind {
            google::GoogleKind::Document => "Google Doc",
            google::GoogleKind::Sheet => "Google Sheet",
            google::GoogleKind::Slides => "Google Slides",
        };
        stage(&app, title, kind, converted)
    })
    .await
}

/// One request to an address `google::fetch` approved: no redirects, no
/// cookies, and pinned to the public address the name resolved to.
fn request(url: &Url, deadline: Instant) -> Result<google::Answer, google::Problem> {
    let unreachable = |error: &dyn std::fmt::Display| {
        log::warn!("a Google document could not be requested: {error}");
        google::Problem::Unreachable
    };
    let target = crate::security::resolve_remote_target(url.as_str())
        .map_err(|error| unreachable(&error))?;
    let mut builder = client_builder(deadline);
    if let Some((domain, address)) = &target.pinned {
        builder = builder.resolve(domain, *address);
    }
    let client = builder.build().map_err(|error| unreachable(&error))?;
    // The address holds the document's ID, so it stays out of the log.
    send(&client, target.url).map_err(|error| unreachable(&error.without_url()))
}

fn client_builder(deadline: Instant) -> reqwest::blocking::ClientBuilder {
    crate::remote_tls::apply_blocking(reqwest::blocking::Client::builder())
        .timeout(
            deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(1)),
        )
        .redirect(reqwest::redirect::Policy::none())
}

fn send(client: &reqwest::blocking::Client, url: Url) -> reqwest::Result<google::Answer> {
    let response = client.get(url).send()?;
    let header = |name: reqwest::header::HeaderName| {
        response
            .headers()
            .get(name)
            .map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned())
    };
    Ok(google::Answer {
        status: response.status().as_u16(),
        location: header(reqwest::header::LOCATION),
        content_type: header(reqwest::header::CONTENT_TYPE).unwrap_or_default(),
        disposition: header(reqwest::header::CONTENT_DISPOSITION).unwrap_or_default(),
        body: Box::new(response),
    })
}

/// "Just read it": open the conversion as an unsaved document.
#[tauri::command]
pub async fn open_converted(
    app: AppHandle,
    document_id: String,
    profile: Option<String>,
    compatibility_target: Option<String>,
) -> Result<tauri::ipc::Response, CommandError> {
    store::run_blocking(move || {
        let (title, markdown) = app.state::<StagedConversions>().get(&document_id)?;
        let record = store::document_record(app.state::<SharedState>().inner(), &document_id)?;
        let mut opened = store::load_opened_document_from_source(
            &record,
            &markdown,
            profile.as_deref().unwrap_or("github"),
            compatibility_target.as_deref(),
            None,
            &[],
            store::revision_for(&[]),
        )?;
        opened.meta.file_name = format!("{title}.md");
        opened.title = title;
        let response = crate::render_frame::response_for_opened(&opened)?;
        // From here on it is an ordinary unsaved document.
        app.state::<StagedConversions>().lock().remove(&document_id);
        Ok(response)
    })
    .await
}

/// The user closed the dialog: forget the conversion and its pictures.
#[tauri::command]
pub async fn discard_converted(app: AppHandle, document_id: String) -> Result<(), CommandError> {
    store::run_blocking(move || {
        if app
            .state::<StagedConversions>()
            .lock()
            .remove(&document_id)
            .is_none()
        {
            return Ok(()); // Opened, or already discarded.
        }
        let record = store::lock_state(app.state::<SharedState>().inner())
            .documents
            .remove(&document_id);
        if let Some(folder) = record.as_ref().and_then(|record| record.path.parent())
            && let Err(error) = fs::remove_dir_all(folder)
        {
            log::warn!("could not remove a converted document: {error}");
        }
        Ok(())
    })
    .await
}

/// Save the conversion as a new document and return a grant to open it. A
/// computer asks where; a phone keeps it in "My documents". `None` when the
/// user cancelled.
#[tauri::command]
pub async fn save_converted(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    format: SaveFormat,
) -> Result<Option<PathGrant>, CommandError> {
    let (title, markdown) = app.state::<StagedConversions>().get(&document_id)?;
    let record = store::document_record(state.inner(), &document_id)?;
    let file_name =
        crate::mobile_files::sanitize_file_name(&format!("{title}.{}", format.extension()));
    let Some(target) = save_target(&app, file_name, format).await? else {
        return Ok(None);
    };
    let identity = fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
    if store::lock_state(&state)
        .documents
        .values()
        .any(|open| crate::textpack::user_path(&open.path) == identity)
    {
        return Err(CommandError::Invalid(
            "A document with this name is open. Choose another name.".into(),
        ));
    }
    let written = store::run_blocking(move || {
        write_saved(&record.path, &markdown, &target)?;
        crate::security::canonical_existing(&target.to_string_lossy()).map_err(Into::into)
    })
    .await?;
    store::issue_path_grant(state.inner(), written, PathGrantKind::Document).map(Some)
}

#[cfg(mobile)]
async fn save_target(
    app: &AppHandle,
    file_name: String,
    format: SaveFormat,
) -> Result<Option<PathBuf>, CommandError> {
    let app = app.clone();
    store::run_blocking(move || {
        let root = crate::mobile_library::library_root(&app)?.canonicalize()?;
        let stem = file_name
            .rsplit_once('.')
            .map_or(file_name.as_str(), |(stem, _)| stem);
        crate::mobile_library::free_path(&root, stem, &format!(".{}", format.extension())).map(Some)
    })
    .await
}

#[cfg(desktop)]
async fn save_target(
    app: &AppHandle,
    file_name: String,
    format: SaveFormat,
) -> Result<Option<PathBuf>, CommandError> {
    let filter: (&'static str, &'static [&'static str]) = match format {
        SaveFormat::Slate => ("Slate document", &["slate"]),
        SaveFormat::Md => ("Markdown document", &["md", "markdown"]),
    };
    let Some(mut path) = store::choose_file(
        app.clone(),
        None,
        "Save the converted document",
        Some(filter),
        Some(file_name),
        true,
        crate::mobile_files::ImportKind::Markdown,
    )
    .await?
    else {
        return Ok(None);
    };
    let matches_format = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| filter.1.contains(&extension.to_ascii_lowercase().as_str()));
    if !matches_format {
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(format!(".{}", format.extension()));
        path.set_file_name(name);
        // The dialog asked about another name, so this one was never approved.
        if fs::symlink_metadata(&path).is_ok() {
            return Err(CommandError::Invalid(
                "There is already a file with this name. Choose another name.".into(),
            ));
        }
    }
    store::resolve_save_target(&path).map(Some)
}

/// Write the document at `target`: one bundle, or Markdown with its pictures in
/// `assets` beside it. Files that are already there are never replaced; a
/// picture whose name is taken gets another one.
fn write_saved(staged: &Path, markdown: &str, target: &Path) -> Result<(), CommandError> {
    let _write_lock = store::acquire_write_lock(target);
    let files = staged_files(staged);
    if crate::textpack::is_pack(target) {
        let assets = files
            .into_iter()
            .map(|(name, path)| Ok((format!("{ASSETS}/{name}"), fs::read(path)?)))
            .collect::<std::io::Result<Vec<_>>>()?;
        let bytes = crate::textpack::build_for(target, markdown.as_bytes(), &assets)?;
        return Ok(store::atomic_write_locked(target, &bytes)?);
    }
    let folder = target.parent().unwrap_or(Path::new(".")).join(ASSETS);
    let mut created = Vec::new();
    let mut text = markdown.to_owned();
    let mut write = || -> Result<(), CommandError> {
        if !files.is_empty() {
            fs::create_dir_all(&folder)?;
        }
        for (name, path) in &files {
            let bytes = fs::read(path)?;
            let saved = save_beside(&folder, name, &bytes, &mut created)?;
            if saved != *name {
                text = text.replace(
                    &format!("]({ASSETS}/{name})"),
                    &format!("]({ASSETS}/{saved})"),
                );
            }
        }
        store::atomic_write_locked(target, text.as_bytes())?;
        Ok(())
    };
    let result = write();
    if result.is_err() {
        rollback_created_assets(&created);
    }
    result
}

fn save_beside(
    folder: &Path,
    name: &str,
    bytes: &[u8],
    created: &mut Vec<PathBuf>,
) -> Result<String, CommandError> {
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
    for index in 1..10_000 {
        let candidate = if index == 1 {
            name.to_owned()
        } else {
            format!("{stem}-v{index}.{extension}")
        };
        let path = folder.join(&candidate);
        match create_asset_file_exclusive(&path, bytes) {
            Ok(()) => {
                created.push(path);
                return Ok(candidate);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if fs::read(&path).is_ok_and(|existing| existing == bytes) {
                    return Ok(candidate);
                }
            }
            Err(error) => return Err(error.into()),
        }
    }
    Err(CommandError::Io(
        "There are too many files with this name.".into(),
    ))
}

/// Remove what earlier runs left behind, except where a recovery snapshot still
/// needs the pictures.
pub fn spawn_cleanup(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(root) = staged_root(&app) else {
            return;
        };
        let recovering = store::recovery_original_paths(&app);
        remove_stale(&root, SystemTime::now(), &recovering);
    });
}

fn remove_stale(root: &Path, now: SystemTime, recovering: &[PathBuf]) {
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let folder = entry.path();
        let stale = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > STALE_AFTER);
        if stale && !recovering.iter().any(|path| path.starts_with(&folder)) {
            let _ = fs::remove_dir_all(folder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use tempfile::tempdir;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage";

    fn converted() -> Converted {
        Converted {
            title: "Plan: Q3/Q4".into(),
            markdown:
                "# Plan\n\n![](assets/plan-1.png)\n\n[Whole sheet as CSV](assets/plan-1.csv)\n"
                    .into(),
            images: vec![Image {
                name: "plan-1.png".into(),
                bytes: PNG.into(),
            }],
            files: vec![ExtraFile {
                name: "plan-1.csv".into(),
                bytes: b"a,b\r\n".to_vec(),
            }],
            notes: Vec::new(),
        }
    }

    fn staged(dir: &Path) -> StoredDocument {
        write_staged(&dir.join("untitled").join(STAGED_DIR), &converted()).unwrap()
    }

    #[test]
    fn a_staged_conversion_is_an_unsaved_document_with_real_pictures() {
        let dir = tempdir().unwrap();
        let record = staged(dir.path());
        assert!(store::is_untitled_document(&record));
        assert!(is_staged(&record.path));
        assert!(!is_staged(Path::new("/home/me/converted/x/a.md")));
        assert!(!record.path.exists(), "the text itself is not saved");
        assert_eq!(staged_files(&record.path).len(), 2);
        // An ordinary Save As takes the pictures and the table along.
        let source = &converted().markdown;
        assert_eq!(
            crate::textpack::companion_files(&record.path, source).len(),
            2
        );
        assert_eq!(extra_files(&record.path, source).len(), 1);
        assert!(extra_files(&record.path, "no table").is_empty());
    }

    #[test]
    fn markdown_is_saved_with_its_files_and_replaces_none() {
        let dir = tempdir().unwrap();
        let record = staged(dir.path());
        let out = dir.path().join("out");
        fs::create_dir_all(out.join(ASSETS)).unwrap();
        fs::write(out.join("assets/plan-1.png"), b"someone else's").unwrap();
        let target = out.join("Plan.md");
        write_saved(&record.path, &converted().markdown, &target).unwrap();
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "# Plan\n\n![](assets/plan-1-v2.png)\n\n[Whole sheet as CSV](assets/plan-1.csv)\n"
        );
        assert_eq!(
            fs::read(out.join("assets/plan-1.png")).unwrap(),
            b"someone else's"
        );
        assert_eq!(fs::read(out.join("assets/plan-1-v2.png")).unwrap(), PNG);
    }

    #[test]
    fn a_bundle_holds_the_text_and_every_file() {
        let dir = tempdir().unwrap();
        let record = staged(dir.path());
        let target = dir.path().join("Plan.slate");
        write_saved(&record.path, &converted().markdown, &target).unwrap();
        let archive = zip::ZipArchive::new(fs::File::open(&target).unwrap()).unwrap();
        let names: Vec<String> = archive
            .file_names()
            .map(|name| name.unwrap().into_owned())
            .collect();
        for file in ["text.md", "assets/plan-1.png", "assets/plan-1.csv"] {
            assert!(names.iter().any(|name| name.ends_with(file)), "{names:?}");
        }
        assert_eq!(
            crate::textpack::read_text(&target).unwrap(),
            converted().markdown.as_bytes()
        );
    }

    #[test]
    fn page_pictures_are_checked_by_content_and_name() {
        let image = |name: &str, bytes: &[u8]| {
            html_image(HtmlImage {
                name: name.into(),
                base64: BASE64.encode(bytes),
            })
        };
        assert_eq!(image("page-1.png", PNG).unwrap().name, "page-1.png");
        assert!(image("page-1.jpg", PNG).is_err());
        assert!(image("../page.png", PNG).is_err());
        assert!(image("page-1.png", b"<svg/>").is_err());
    }

    #[test]
    fn opened_files_get_the_grant_that_fits() {
        assert_eq!(grant_kind(Path::new("a.MD")), Some(PathGrantKind::Document));
        for name in PICKER_EXTENSIONS {
            assert!(
                grant_kind(Path::new(&format!("a.{name}"))).is_some(),
                "{name}"
            );
        }
        assert_eq!(grant_kind(Path::new("a.DOCX")), Some(PathGrantKind::Import));
        for name in ["a.txt", "a.pdf", "a.doc", "docx", "a.exe"] {
            assert_eq!(grant_kind(Path::new(name)), None, "{name}");
        }
    }

    #[test]
    fn old_folders_go_unless_a_recovery_needs_them() {
        let dir = tempdir().unwrap();
        let (old, kept) = (dir.path().join("old"), dir.path().join("kept"));
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&kept).unwrap();
        remove_stale(dir.path(), SystemTime::now(), &[]);
        assert!(old.is_dir());
        let later = SystemTime::now() + STALE_AFTER * 2;
        remove_stale(dir.path(), later, &[kept.join("a.md")]);
        assert!(!old.exists() && kept.is_dir());
    }

    /// Answers each connection with the next response.
    fn serve(responses: Vec<Vec<u8>>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            responses
                .into_iter()
                .map(|response| {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut head = Vec::new();
                    let mut byte = [0];
                    while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() > 0 {
                        head.push(byte[0]);
                    }
                    stream.write_all(&response).unwrap();
                    String::from_utf8(head).unwrap()
                })
                .collect()
        });
        (port, server)
    }

    #[test]
    fn a_shared_document_arrives_over_http_and_converts() {
        let id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
        let link = format!("https://docs.google.com/spreadsheets/d/{id}/edit#gid=0");
        let body = include_bytes!("../test-fixtures/convert/sample.xlsx");
        let mut found = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/vnd.openxmlformats\r\ncontent-disposition: attachment; filename=\"Budget.xlsx\"\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        found.extend_from_slice(body);
        let moved = b"HTTP/1.1 307 Moved\r\nlocation: https://doc-1.googleusercontent.com/x/y\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
        let (port, server) = serve(vec![moved.to_vec(), found]);

        let file = google::GoogleFile::from_link(&link).unwrap();
        let client = client_builder(Instant::now() + Duration::from_secs(20))
            .build()
            .unwrap();
        let (title, bytes) = google::fetch(&file, |url| {
            // The mock stands in for both hosts.
            let mut local = Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
            local.set_path(url.path());
            local.set_query(url.query());
            send(&client, local).map_err(|_| google::Problem::Unreachable)
        })
        .ok()
        .unwrap();
        assert_eq!(title.as_deref(), Some("Budget"));
        let converted = convert::convert_document("Budget.xlsx", &bytes).unwrap();
        assert!(converted.markdown.contains("$1,234.50"));

        let requests = server.join().unwrap();
        assert!(requests[0].starts_with(&format!(
            "GET /spreadsheets/d/{id}/export?format=xlsx HTTP/1.1"
        )));
        assert!(requests[1].starts_with("GET /x/y HTTP/1.1"));
        for request in requests {
            let request = request.to_lowercase();
            assert!(!request.contains("cookie:") && !request.contains("referer:"));
        }
    }

    #[test]
    fn addresses_inside_the_network_are_never_requested() {
        for url in ["https://127.0.0.1/", "https://localhost/"] {
            let answer = request(
                &Url::parse(url).unwrap(),
                Instant::now() + Duration::from_secs(1),
            );
            assert!(matches!(answer, Err(google::Problem::Unreachable)));
        }
    }
}
