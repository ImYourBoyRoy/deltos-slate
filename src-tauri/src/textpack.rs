//! Document bundles: one file that holds a Markdown document and its images.
//!
//! `.slate` is the app's own type and `.textpack` the shared one. Both hold the
//! same thing, so a `.slate` renamed to `.textpack` opens in other apps. The own
//! extension exists so that the system has exactly one app to open it with; a
//! `.slate` also starts with an uncompressed `mimetype` entry (as EPUB and
//! OpenDocument do), which lets a system recognise it by content.
//!
//! A `.textpack` is the zipped form of a TextBundle (<https://textbundle.org>),
//! the open format Bear, Ulysses, iA Writer and Marked read. Its layout is
//! `<name>.textbundle/{info.json, text.md, assets/…}`. Zip keeps a central
//! directory, so the text and any single image are read without unpacking the
//! rest.
//!
//! **Editing model.** Opening a pack extracts it to a private working folder,
//! `<app_local_data_dir>/packs/<32 hex>/`, holding `<pack name>.md`, its assets
//! and a `.pack.json` link back to the pack. The document pipeline (rendering,
//! asset resolution, paste, recovery) then works on ordinary files. Save writes
//! the *pack* first, atomically, and the working copy second, so the working
//! copy is never ahead of the file the user owns.
//!
//! **Trust.** A pack is untrusted input. Entry names are validated component by
//! component, links are refused, and sizes are enforced on the bytes actually
//! inflated, not on the header's claim. The link file is only honoured below the
//! app's own packs folder: a repository that ships a look-alike `.pack.json`
//! cannot redirect a save.

use crate::store::CommandError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub(crate) const SLATE_EXTENSION: &str = "slate";
const EXTENSIONS: [&str; 2] = [SLATE_EXTENSION, "textpack"];
const MIMETYPE_FILE: &str = "mimetype";
const SLATE_MIME: &str = "application/vnd.deltos.slate+zip";
const PACKS_DIR: &str = "packs";
const LINK_FILE: &str = ".pack.json";
/// Total inflated size of one pack.
pub(crate) const MAX_PACK_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;
const MAX_TEXT_BYTES: u64 = crate::workspace_scan::MAX_INDEX_FILE_BYTES;
/// Working folders untouched for this long are removed at startup. They only
/// mirror a pack on disk, so nothing is lost.
const STALE_WORKING_COPY: Duration = Duration::from_secs(30 * 24 * 60 * 60);

static PACKS_ROOT: OnceLock<PathBuf> = OnceLock::new();

pub fn is_pack(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| {
            EXTENSIONS
                .iter()
                .any(|extension| value.eq_ignore_ascii_case(extension))
        })
}

/// Whether `path` is the app's own type rather than a plain TextPack.
pub(crate) fn is_slate(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(SLATE_EXTENSION))
}

/// Remember the private packs folder. Called once during setup.
pub fn init(app: &AppHandle) {
    let Ok(base) = app.path().app_local_data_dir() else {
        return;
    };
    let root = base.join(PACKS_DIR);
    if fs::create_dir_all(&root).is_ok() {
        let _ = PACKS_ROOT.set(root.canonicalize().unwrap_or(root));
    }
}

/// Tests share one private folder for the whole process.
#[cfg(test)]
pub(crate) fn init_for_tests() {
    PACKS_ROOT.get_or_init(|| {
        let root = tempfile::tempdir().unwrap().keep();
        root.canonicalize().unwrap()
    });
}

fn packs_root() -> Result<&'static Path, CommandError> {
    PACKS_ROOT
        .get()
        .map(PathBuf::as_path)
        .ok_or_else(|| CommandError::Unavailable("Private storage is unavailable.".into()))
}

/// The pack a working copy mirrors.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PackLink {
    pub(crate) origin: PathBuf,
    /// Folder inside the zip that wraps the bundle (with a trailing slash), or
    /// empty for packs zipped without one. Kept so a save does not reshape a
    /// file another app made.
    prefix: String,
    text_name: String,
    /// Identity of the pack as last read or written.
    sha256: String,
    bytes: u64,
    modified_ns: u64,
}

fn link_below(root: &Path, document: &Path) -> Option<PackLink> {
    let dir = document.parent()?;
    if dir.parent()? != root {
        return None;
    }
    serde_json::from_slice(&fs::read(dir.join(LINK_FILE)).ok()?).ok()
}

/// The pack behind `document`, if it is a working copy this app made.
pub(crate) fn link_for(document: &Path) -> Option<PackLink> {
    link_below(PACKS_ROOT.get()?, document)
}

/// The path the user knows: the pack for a working copy, else the path itself.
pub(crate) fn user_path(document: &Path) -> PathBuf {
    link_for(document).map_or_else(|| document.to_path_buf(), |link| link.origin)
}

fn invalid(message: impl Into<String>) -> CommandError {
    CommandError::Invalid(message.into())
}

fn not_a_pack(detail: impl std::fmt::Display) -> CommandError {
    invalid(format!("This document could not be read: {detail}"))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut hasher = Sha256::new();
    let mut file = fs::File::open(path)?;
    let mut buffer = vec![0; 256 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok(hex(&hasher.finalize()));
        }
        hasher.update(&buffer[..read]);
    }
}

fn stamp(path: &Path) -> std::io::Result<(u64, u64)> {
    let metadata = fs::metadata(path)?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_nanos()).unwrap_or(u64::MAX)
        });
    Ok((metadata.len(), modified))
}

/// One name inside a pack that is also a safe name on every platform we write
/// to. Rejecting (rather than renaming) keeps a later save faithful.
fn safe_component(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 240
        && !matches!(name, "." | "..")
        && !name.ends_with([' ', '.'])
        && !name.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\\' | '/'
                )
        })
        && !crate::asset_ops::is_reserved_device_name(name)
}

fn is_system_noise(name: &str) -> bool {
    name.split('/')
        .any(|part| part == "__MACOSX" || part == ".DS_Store")
}

/// Entry names as text. One that cannot be decoded is reported as empty, which
/// the name checks refuse.
fn entry_names<R: Read + Seek>(archive: &ZipArchive<R>) -> impl Iterator<Item = String> + '_ {
    archive
        .file_names()
        .map(|name| name.map(|name| name.into_owned()).unwrap_or_default())
}

struct Layout {
    prefix: String,
    text_name: String,
}

/// Find the bundle's text file: the shallowest `text.*`, wrapped in at most one
/// folder as the format describes.
fn layout_of<R: Read + Seek>(archive: &ZipArchive<R>) -> Result<Layout, CommandError> {
    if archive.len() > MAX_ENTRIES {
        return Err(CommandError::TooLarge(format!(
            "This document holds more than {MAX_ENTRIES} files."
        )));
    }
    entry_names(archive)
        .filter(|name| !is_system_noise(name) && !name.ends_with('/'))
        .filter_map(|name| {
            let (prefix, file) = name
                .rfind('/')
                .map_or(("", name.as_str()), |at| name.split_at(at + 1));
            let extension = Path::new(file).extension()?.to_str()?.to_ascii_lowercase();
            let is_text = file.to_ascii_lowercase().starts_with("text.")
                && matches!(
                    extension.as_str(),
                    "md" | "markdown" | "mdown" | "mkdown" | "txt"
                );
            (is_text && prefix.matches('/').count() <= 1).then(|| Layout {
                prefix: prefix.to_owned(),
                text_name: file.to_owned(),
            })
        })
        .min_by_key(|layout| layout.prefix.len())
        .ok_or_else(|| not_a_pack("it has no Markdown text"))
}

fn open_archive(pack: &Path) -> Result<ZipArchive<std::io::BufReader<fs::File>>, CommandError> {
    let file = fs::File::open(pack)?;
    ZipArchive::new(std::io::BufReader::new(file)).map_err(not_a_pack)
}

/// Read only the document text of a pack (workspace search and indexing).
pub(crate) fn read_text(pack: &Path) -> Result<Vec<u8>, CommandError> {
    let mut archive = open_archive(pack)?;
    let layout = layout_of(&archive)?;
    let entry = archive
        .by_name(&format!("{}{}", layout.prefix, layout.text_name))
        .map_err(not_a_pack)?;
    read_limited(entry, MAX_TEXT_BYTES)
}

fn read_limited(reader: impl Read, limit: u64) -> Result<Vec<u8>, CommandError> {
    let mut bytes = Vec::new();
    reader
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(not_a_pack)?;
    if bytes.len() as u64 > limit {
        return Err(CommandError::TooLarge(
            "This document is larger than the app can open safely.".into(),
        ));
    }
    Ok(bytes)
}

fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), CommandError> {
    crate::store::atomic_write_locked(path, bytes).map_err(CommandError::from)
}

fn save_link(dir: &Path, link: &PackLink) -> Result<(), CommandError> {
    let bytes = serde_json::to_vec(link).map_err(|error| CommandError::Io(error.to_string()))?;
    write_atomically(&dir.join(LINK_FILE), &bytes)
}

/// Name of the working document: the pack's own name, so the tab, title and
/// README detection read naturally.
fn working_name(pack: &Path) -> String {
    let stem = pack
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Document");
    let cleaned = crate::mobile_files::sanitize_file_name(&format!("{stem}.md"));
    if cleaned.is_empty() || cleaned == ".md" {
        "Document.md".into()
    } else {
        cleaned
    }
}

/// Extract `pack` into `dir`. Files already there are overwritten but never
/// removed: they can be images pasted into a tab that has not been saved yet.
/// Every name is checked before anything is written.
fn extract(pack: &Path, dir: &Path) -> Result<PathBuf, CommandError> {
    let (bytes, modified_ns) = stamp(pack)?;
    let sha256 = hash_file(pack)?;
    let mut archive = open_archive(pack)?;
    let layout = layout_of(&archive)?;
    let document_name = working_name(pack);
    let mut seen = HashSet::from([
        document_name.to_lowercase(),
        LINK_FILE.to_owned(),
        layout.text_name.to_lowercase(),
    ]);
    let mut entries: Vec<(usize, PathBuf)> = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(not_a_pack)?;
        let name = entry.name().map_err(not_a_pack)?.into_owned();
        if entry.is_dir() || is_system_noise(&name) {
            continue;
        }
        if entry.is_symlink() {
            return Err(not_a_pack("it contains a link"));
        }
        let Some(relative) = name.strip_prefix(&layout.prefix) else {
            continue;
        };
        if relative == layout.text_name || name == MIMETYPE_FILE {
            continue;
        }
        let parts: Vec<&str> = relative.split('/').collect();
        if parts.len() > 16 || !parts.iter().all(|part| safe_component(part)) {
            return Err(not_a_pack(format!("{relative:?} is not a usable name")));
        }
        if !seen.insert(relative.to_lowercase()) {
            return Err(not_a_pack(format!("{relative:?} appears twice")));
        }
        entries.push((index, parts.iter().collect()));
    }
    let text = read_limited(
        archive
            .by_name(&format!("{}{}", layout.prefix, layout.text_name))
            .map_err(not_a_pack)?,
        MAX_TEXT_BYTES,
    )?;
    fs::create_dir_all(dir)?;
    let mut remaining = MAX_PACK_BYTES;
    for (index, relative) in entries {
        let entry = archive.by_index(index).map_err(not_a_pack)?;
        let target = dir.join(relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        remaining -= copy_limited(entry, &target, remaining)?;
    }
    let document = dir.join(document_name);
    write_atomically(&document, &text)?;
    // Last: a folder without a link is never treated as a working copy.
    save_link(
        dir,
        &PackLink {
            origin: pack.to_path_buf(),
            prefix: layout.prefix,
            text_name: layout.text_name,
            sha256,
            bytes,
            modified_ns,
        },
    )?;
    Ok(document)
}

/// Stream one entry to disk, counting the bytes that really come out of it.
fn copy_limited(entry: impl Read, target: &Path, limit: u64) -> Result<u64, CommandError> {
    let mut file = fs::File::create(target)?;
    let written = std::io::copy(&mut entry.take(limit + 1), &mut file).map_err(not_a_pack)?;
    if written > limit {
        drop(file);
        let _ = fs::remove_file(target);
        return Err(CommandError::TooLarge(
            "This document is larger than the app can open safely.".into(),
        ));
    }
    Ok(written)
}

fn working_dir(root: &Path, pack: &Path) -> PathBuf {
    let digest = Sha256::digest(pack.to_string_lossy().as_bytes());
    root.join(&hex(&digest)[..32])
}

/// Open a pack and return its working document. A pack that has not changed
/// since it was last opened needs no extraction at all.
pub(crate) fn open(pack: &Path) -> Result<PathBuf, CommandError> {
    open_below(packs_root()?, pack)
}

fn open_below(root: &Path, pack: &Path) -> Result<PathBuf, CommandError> {
    let dir = working_dir(root, pack);
    let document = dir.join(working_name(pack));
    let _lock = crate::store::acquire_write_lock(&document);
    if let Some(link) = link_below(root, &document)
        && link.origin == pack
        && document.is_file()
    {
        sync_link(&document, link)?;
        return Ok(document);
    }
    extract(pack, &dir)
}

/// Bring a working copy up to date if its pack changed elsewhere (another app,
/// a sync client). A no-op for ordinary documents and unchanged packs. The
/// normal revision check then sees the new text and reports a conflict.
pub(crate) fn sync(document: &Path) -> Result<(), CommandError> {
    if link_for(document).is_none() {
        return Ok(());
    }
    let _lock = crate::store::acquire_write_lock(document);
    sync_locked(document)
}

/// [`sync`] for a caller that already holds the document's write lock.
pub(crate) fn sync_locked(document: &Path) -> Result<(), CommandError> {
    link_for(document).map_or(Ok(()), |link| sync_link(document, link))
}

fn sync_link(document: &Path, mut link: PackLink) -> Result<(), CommandError> {
    let Ok((bytes, modified_ns)) = stamp(&link.origin) else {
        return Err(CommandError::Io(
            "The original document is missing. Use Save As to choose a new place.".into(),
        ));
    };
    if (bytes, modified_ns) == (link.bytes, link.modified_ns) {
        return Ok(());
    }
    let dir = document.parent().unwrap_or(Path::new("."));
    if hash_file(&link.origin)? == link.sha256 {
        link.bytes = bytes;
        link.modified_ns = modified_ns;
        return save_link(dir, &link);
    }
    extract(&link.origin, dir).map(|_| ())
}

/// Write `text` and the working assets back into the pack behind `document`,
/// then refresh the working copy. Returns false when `document` is an ordinary
/// file. The caller holds the document's write lock.
pub(crate) fn save_locked(
    document: &Path,
    text: &[u8],
    source: &str,
) -> Result<bool, CommandError> {
    let Some(link) = link_for(document) else {
        return Ok(false);
    };
    save_link_target(document, link, text, source)?;
    Ok(true)
}

fn save_link_target(
    document: &Path,
    mut link: PackLink,
    text: &[u8],
    source: &str,
) -> Result<(), CommandError> {
    let dir = document.parent().unwrap_or(Path::new("."));
    let known: HashSet<String> = entry_names(&open_archive(&link.origin)?).collect();
    let mut files = Vec::new();
    for entry in walkdir::WalkDir::new(dir)
        .follow_links(false)
        .sort_by_file_name()
    {
        let entry = entry.map_err(|error| CommandError::Io(error.to_string()))?;
        if !entry.file_type().is_file() || entry.path() == document {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(dir)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        // Leave out images that were pasted and then removed again; keep
        // everything the pack already had, referenced or not.
        let name = entry.file_name().to_string_lossy();
        if relative == LINK_FILE
            || relative == "info.json"
            || relative == MIMETYPE_FILE
            || !(known.contains(&format!("{}{relative}", link.prefix))
                || is_referenced(source, &name))
        {
            continue;
        }
        files.push((relative, entry.into_path()));
    }
    let info = fs::read(dir.join("info.json")).ok();
    let mut buffer = tempfile::NamedTempFile::new_in(link.origin.parent().unwrap_or(dir))?;
    write_pack(
        std::io::BufWriter::new(buffer.as_file_mut()),
        is_slate(&link.origin),
        &link.prefix,
        &link.text_name,
        text,
        info.as_deref(),
        files
            .iter()
            .map(|(name, path)| (name.as_str(), Source::File(path))),
    )?;
    crate::store::commit_temp_file(buffer, &link.origin)?;
    let (bytes, modified_ns) = stamp(&link.origin)?;
    link.sha256 = hash_file(&link.origin)?;
    link.bytes = bytes;
    link.modified_ns = modified_ns;
    // The link goes last. If the app dies before it, the next open sees a pack
    // that changed and extracts it again.
    write_atomically(document, text)?;
    save_link(dir, &link)
}

/// Whether the document mentions a file name, plainly or percent-encoded.
fn is_referenced(source: &str, file_name: &str) -> bool {
    source.contains(file_name)
        || source.contains(&file_name.replace(' ', "%20"))
        || crate::store::percent_decode(source).contains(file_name)
}

enum Source<'a> {
    File(&'a Path),
    Bytes(&'a [u8]),
}

/// Text compresses well; images and video already are, so storing them keeps
/// saving and opening large packs at disk speed.
fn method_for(name: &str) -> CompressionMethod {
    let extension = Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "mp4" | "webm" | "mov" | "zip"
    ) {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    }
}

fn info_json(existing: Option<&[u8]>) -> Vec<u8> {
    let mut info = existing
        .and_then(|bytes| {
            serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(bytes).ok()
        })
        .unwrap_or_default();
    info.entry("version").or_insert(2.into());
    info.entry("type")
        .or_insert("net.daringfireball.markdown".into());
    info.entry("transient").or_insert(false.into());
    info.entry("creatorIdentifier")
        .or_insert("com.deltos.slate".into());
    serde_json::to_vec_pretty(&info).unwrap_or_default()
}

fn write_pack<'a, W: Write + Seek>(
    target: W,
    slate: bool,
    prefix: &str,
    text_name: &str,
    text: &[u8],
    info: Option<&[u8]>,
    files: impl Iterator<Item = (&'a str, Source<'a>)>,
) -> Result<(), CommandError> {
    let fail = |error: zip::result::ZipError| {
        CommandError::Io(format!("Could not write the document: {error}"))
    };
    let mut zip = ZipWriter::new(target);
    let options = |name: &str| {
        SimpleFileOptions::default()
            .compression_method(method_for(name))
            .unix_permissions(0o644)
    };
    if slate {
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file(MIMETYPE_FILE, stored).map_err(fail)?;
        zip.write_all(SLATE_MIME.as_bytes())?;
    }
    let info = info_json(info);
    // Text first: a reader streaming the file gets the document immediately.
    for (name, bytes) in [("info.json", info.as_slice()), (text_name, text)] {
        zip.start_file(format!("{prefix}{name}"), options(name))
            .map_err(fail)?;
        zip.write_all(bytes)?;
    }
    for (name, source) in files {
        zip.start_file(format!("{prefix}{name}"), options(name))
            .map_err(fail)?;
        match source {
            Source::Bytes(bytes) => zip.write_all(bytes)?,
            Source::File(path) => {
                std::io::copy(&mut fs::File::open(path)?, &mut zip)?;
            }
        }
    }
    zip.finish().map_err(fail)?.flush()?;
    Ok(())
}

/// Build a new pack for `target` in memory from document text and
/// `(name, bytes)` assets.
pub(crate) fn build_for(
    target: &Path,
    text: &[u8],
    assets: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, CommandError> {
    let title = target.file_stem().unwrap_or_default().to_string_lossy();
    build_kind(is_slate(target), &title, text, assets)
}

#[cfg(test)]
pub(crate) fn build(
    title: &str,
    text: &[u8],
    assets: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, CommandError> {
    build_kind(false, title, text, assets)
}

fn build_kind(
    slate: bool,
    title: &str,
    text: &[u8],
    assets: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, CommandError> {
    let stem = crate::asset_ops::safe_asset_stem(title);
    let mut buffer = std::io::Cursor::new(Vec::new());
    write_pack(
        &mut buffer,
        slate,
        &format!("{stem}.textbundle/"),
        "text.md",
        text,
        None,
        assets
            .iter()
            .map(|(name, bytes)| (name.as_str(), Source::Bytes(bytes))),
    )?;
    Ok(buffer.into_inner())
}

/// Files that must sit beside a Markdown copy of a pack for its images to work:
/// `(relative path, source file)`. Empty for ordinary documents.
pub(crate) fn companion_files(document: &Path, source: &str) -> Vec<(PathBuf, PathBuf)> {
    if link_for(document).is_none() && !crate::convert_commands::is_staged(document) {
        return Vec::new();
    }
    let Some(dir) = document.parent() else {
        return Vec::new();
    };
    walkdir::WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && entry.path() != document)
        .filter(|entry| {
            entry.file_name() != LINK_FILE
                && is_referenced(source, &entry.file_name().to_string_lossy())
        })
        .filter_map(|entry| {
            let relative = entry.path().strip_prefix(dir).ok()?.to_path_buf();
            Some((relative, entry.into_path()))
        })
        .collect()
}

/// Remove old working folders (best effort, off the main thread).
pub fn spawn_cleanup(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(root) = PACKS_ROOT.get() else {
            return;
        };
        // An unrestored recovery snapshot still needs its working copy.
        let recovering = crate::store::recovery_original_paths(&app);
        let Ok(entries) = fs::read_dir(root) else {
            return;
        };
        let now = SystemTime::now();
        for entry in entries.flatten() {
            let dir = entry.path();
            let Ok(metadata) = fs::metadata(dir.join(LINK_FILE)).or_else(|_| entry.metadata())
            else {
                continue;
            };
            let stale = metadata
                .modified()
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age > STALE_WORKING_COPY);
            if stale && !recovering.iter().any(|path| path.starts_with(&dir)) {
                let _ = fs::remove_dir_all(dir);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage";

    fn root(dir: &Path) -> PathBuf {
        let root = dir.join("private");
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn pack_with(dir: &Path, text: &str, assets: &[(&str, &[u8])]) -> PathBuf {
        let assets: Vec<_> = assets
            .iter()
            .map(|(name, bytes)| ((*name).to_owned(), bytes.to_vec()))
            .collect();
        let pack = dir.join("Trip.textpack");
        fs::write(&pack, build("Trip", text.as_bytes(), &assets).unwrap()).unwrap();
        pack
    }

    fn raw_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn a_slate_document_announces_its_type_and_keeps_it_through_an_edit() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = dir.path().join("Trip.SLATE");
        assert!(is_pack(&pack) && is_slate(&pack));
        let assets = [("assets/a.png".to_owned(), PNG.to_vec())];
        fs::write(
            &pack,
            build_for(&pack, b"![a](assets/a.png)", &assets).unwrap(),
        )
        .unwrap();
        let announces = |path: &Path| {
            let bytes = fs::read(path).unwrap();
            &bytes[30..38] == b"mimetype" && bytes[38..].starts_with(SLATE_MIME.as_bytes())
        };
        assert!(announces(&pack));

        let document = open_below(&root, &pack).unwrap();
        assert!(!document.with_file_name("mimetype").exists());
        let link = link_below(&root, &document).unwrap();
        let edited = "Edited ![a](assets/a.png)";
        save_link_target(&document, link, edited.as_bytes(), edited).unwrap();
        assert!(announces(&pack));
        assert_eq!(read_text(&pack).unwrap(), edited.as_bytes());

        // The same bytes are a TextPack to any other app.
        let shared = dir.path().join("Trip.textpack");
        fs::copy(&pack, &shared).unwrap();
        assert_eq!(read_text(&shared).unwrap(), edited.as_bytes());
    }

    #[test]
    fn a_pack_round_trips_text_and_images_through_an_edit() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = pack_with(
            dir.path(),
            "# Trip\n\n![a](assets/a.png)\n",
            &[("assets/a.png", PNG)],
        );
        assert_eq!(read_text(&pack).unwrap(), b"# Trip\n\n![a](assets/a.png)\n");

        let document = open_below(&root, &pack).unwrap();
        assert_eq!(document.file_name().unwrap(), "Trip.md");
        let working = document.parent().unwrap();
        assert_eq!(fs::read(working.join("assets/a.png")).unwrap(), PNG);

        // One pasted image that is used, one that was pasted and removed again.
        fs::write(working.join("assets/new one.png"), PNG).unwrap();
        fs::write(working.join("assets/orphan.png"), PNG).unwrap();
        let edited = "# Trip\n\n![n](assets/new%20one.png)\n";
        let link = link_below(&root, &document).unwrap();
        assert_eq!(link.origin, pack);
        save_link_target(&document, link, edited.as_bytes(), edited).unwrap();

        assert_eq!(read_text(&pack).unwrap(), edited.as_bytes());
        let archive = open_archive(&pack).unwrap();
        let names: Vec<_> = entry_names(&archive).collect();
        assert!(names.contains(&"Trip.textbundle/assets/new one.png".to_owned()));
        assert!(
            names.contains(&"Trip.textbundle/assets/a.png".to_owned()),
            "{names:?}"
        );
        assert!(!names.iter().any(|name| name.contains("orphan")));
        assert!(!names.iter().any(|name| name.contains(LINK_FILE)));
    }

    #[test]
    fn reopening_an_unchanged_pack_does_not_extract_it_again() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = pack_with(dir.path(), "one\n", &[("assets/a.png", PNG)]);
        let document = open_below(&root, &pack).unwrap();
        let image = document.parent().unwrap().join("assets/a.png");
        fs::remove_file(&image).unwrap();
        assert_eq!(open_below(&root, &pack).unwrap(), document);
        assert!(!image.exists());
    }

    #[test]
    fn a_pack_changed_elsewhere_refreshes_the_working_copy_and_keeps_new_images() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = pack_with(dir.path(), "one\n", &[]);
        let document = open_below(&root, &pack).unwrap();
        let pasted = document.parent().unwrap().join("assets/pasted.png");
        fs::create_dir_all(pasted.parent().unwrap()).unwrap();
        fs::write(&pasted, PNG).unwrap();

        sync_link(&document, link_below(&root, &document).unwrap()).unwrap();
        assert_eq!(fs::read(&document).unwrap(), b"one\n");

        pack_with(dir.path(), "changed by a sync client\n", &[]);
        sync_link(&document, link_below(&root, &document).unwrap()).unwrap();
        assert_eq!(fs::read(&document).unwrap(), b"changed by a sync client\n");
        assert!(pasted.is_file());

        fs::remove_file(&pack).unwrap();
        assert!(sync_link(&document, link_below(&root, &document).unwrap()).is_err());
    }

    #[test]
    fn packs_from_other_apps_keep_their_shape() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = dir.path().join("Other.textpack");
        raw_zip(
            &pack,
            &[
                (
                    "info.json",
                    br#"{"version":1,"creatorIdentifier":"net.shinyfrog.bear","x":{"k":1}}"#,
                ),
                ("__MACOSX/text.md", b"noise"),
                ("text.markdown", b"hello\n"),
                ("QuickLook/Preview.png", PNG),
            ],
        );
        let document = open_below(&root, &pack).unwrap();
        let link = link_below(&root, &document).unwrap();
        save_link_target(&document, link, b"bye\n", "bye\n").unwrap();
        let mut archive = open_archive(&pack).unwrap();
        let mut names: Vec<_> = entry_names(&archive).collect();
        names.sort();
        assert_eq!(
            names,
            ["QuickLook/Preview.png", "info.json", "text.markdown"]
        );
        let info = read_limited(archive.by_name("info.json").unwrap(), 4096).unwrap();
        let info: serde_json::Value = serde_json::from_slice(&info).unwrap();
        assert_eq!(info["creatorIdentifier"], "net.shinyfrog.bear");
        assert_eq!(info["version"], 1);
        assert_eq!(info["x"]["k"], 1);
    }

    #[test]
    fn hostile_entry_names_are_refused_and_write_nothing_outside() {
        for name in [
            "../escape.png",
            "assets/../../escape.png",
            "/etc/escape.png",
            "C:/escape.png",
            "assets/a.png:stream",
            "assets\\..\\escape.png",
            "assets/NUL.png",
            "assets/trailing.",
            ".pack.json",
            "ASSETS/A.png",
        ] {
            let dir = tempdir().unwrap();
            let root = root(dir.path());
            let pack = dir.path().join("Bad.textpack");
            raw_zip(
                &pack,
                &[("text.md", b"x"), ("assets/a.png", PNG), (name, PNG)],
            );
            assert!(open_below(&root, &pack).is_err(), "{name}");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "{name}");
            assert!(!dir.path().join("escape.png").exists(), "{name}");
        }
    }

    #[test]
    fn files_that_are_not_packs_are_reported_and_keep_the_last_good_copy() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let pack = pack_with(dir.path(), "good\n", &[]);
        let document = open_below(&root, &pack).unwrap();
        fs::write(&pack, b"not a zip").unwrap();
        assert!(open_below(&root, &pack).is_err());
        assert_eq!(fs::read(&document).unwrap(), b"good\n");
        raw_zip(&pack, &[("readme.md", b"no text entry")]);
        assert!(open_below(&root, &pack).is_err());
    }

    #[test]
    fn inflated_size_is_enforced_on_real_bytes() {
        assert!(read_limited(std::io::repeat(0), 1024).is_err());
        assert_eq!(read_limited(&b"abc"[..], 3).unwrap(), b"abc");
    }

    #[test]
    fn a_link_file_outside_the_private_folder_is_ignored() {
        let dir = tempdir().unwrap();
        let root = root(dir.path());
        let fake = dir
            .path()
            .join("repo/packs/0123456789abcdef0123456789abcdef");
        fs::create_dir_all(&fake).unwrap();
        fs::write(
            fake.join(LINK_FILE),
            br#"{"origin":"/victim","prefix":"","textName":"text.md","sha256":"","bytes":0,"modifiedNs":0}"#,
        )
        .unwrap();
        fs::write(fake.join("a.md"), b"x").unwrap();
        assert!(link_below(&root, &fake.join("a.md")).is_none());
    }
}
