//! Storage adapter for Android and iOS (v1: IMPORT, then explicit Save / Export).
//!
//! The mobile pickers do not return filesystem paths. Android hands back a
//! `content://` URI (a transient grant that only a `ContentResolver` can open)
//! and iOS a security-scoped `file://` URL. The desktop pipeline (canonical
//! path, one-use path grant, atomic save, conflict and recovery handling) needs
//! a real path, so the native side bridges the two worlds:
//!
//! * **Open / import / image pick**: the selection is read through the Rust
//!   side of `tauri-plugin-fs` (on Android that asks the Android plugin for a
//!   file descriptor), bounded by the same size ceilings as the desktop
//!   readers, and copied to a private working copy at
//!   `<app_local_data_dir>/imports/<random-id>/<sanitised original name>`.
//!   The caller then continues exactly like the desktop path with that private
//!   path. For a Markdown document the private copy *is* the document: Save
//!   writes it atomically in place with the normal conflict/recovery logic.
//! * **Save As / Export**: the save dialog returns a URI for a freshly created
//!   (empty) document. `pick_save_path` stages a private target path and
//!   remembers the URI for it; `save_document_as` writes the encoded bytes to
//!   the URI *and* to the private target, then opens the private target. So
//!   after Save As the tab points at the private copy named like the exported
//!   file, and ordinary Save updates only that copy; Save As again exports a
//!   new snapshot. This keeps every command signature and IPC shape unchanged.
//!
//! * **Open with / Share to**: Android delivers `ACTION_VIEW` / `ACTION_SEND`
//!   intents. `mobile_intents.rs` receives the content URIs (or shared text) and
//!   feeds them through [`import_shared_uri`] / [`import_shared_text`] here, so
//!   they get the same bounds, name policy and private copy as a picked file.
//!
//! **Names.** Providers often expose only an opaque document id in the URI, so
//! on Android the real name comes from core Tauri's
//! `PathResolver::file_name`, which queries `OpenableColumns.DISPLAY_NAME`
//! through the ContentResolver (maintained in `tauri`, no extra dependency).
//! When the provider still yields nothing usable, the private copy is named
//! after the document's first `# heading` ([`refine_name`]).
//!
//! Nothing here grants the webview filesystem access: the fs plugin is
//! registered only so its Rust API can reach the Android plugin, and no `fs:*`
//! permission appears in any capability.
//!
//! The pure helpers (file-name sanitising, name policy, bounded reads, import
//! staging, stale-import pruning) are not platform gated so they are unit
//! tested on the desktop host; only the URI I/O is `cfg(mobile)`.
#![cfg_attr(not(mobile), allow(dead_code))]

use crate::store::CommandError;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use url::Url;
use uuid::Uuid;

/// Directory (under the app-local data dir) that holds private working copies.
pub(crate) const IMPORTS_DIR: &str = "imports";
/// Private copies untouched for this long and not in Recent are removed.
pub(crate) const STALE_IMPORT_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const MAX_STEM_CHARS: usize = 100;
/// File systems on Android cap one name at 255 bytes; 100 four-byte characters
/// would exceed that, so the stem is also bounded in bytes (the extension adds
/// at most `MAX_EXTENSION_CHARS + 1`).
const MAX_STEM_BYTES: usize = 200;
const MAX_TITLE_CHARS: usize = 60;
/// How far into a document the heading search looks.
const TITLE_SCAN_BYTES: usize = 8 * 1024;
const MAX_EXTENSION_CHARS: usize = 16;
const MAX_PENDING_EXPORTS: usize = 32;
const FALLBACK_STEM: &str = "Imported document";
const SHARED_TEXT_STEM: &str = "Shared text";
const WINDOWS_RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// What the user is choosing a file for; decides the accepted extensions and
/// the size ceiling (mirroring the desktop readers).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImportKind {
    Markdown,
    Html,
    Docx,
    Image,
}

impl ImportKind {
    pub(crate) fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Markdown => &["md", "markdown", "mdown", "mkdown"],
            Self::Html => &["html", "htm"],
            Self::Docx => &["docx"],
            Self::Image => &["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"],
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Markdown => "Markdown",
            Self::Html => "HTML",
            Self::Docx => "Word (.docx)",
            Self::Image => "image",
        }
    }

    pub(crate) fn max_bytes(self) -> u64 {
        match self {
            Self::Markdown => crate::workspace_scan::MAX_INDEX_FILE_BYTES,
            Self::Html | Self::Docx => crate::store::MAX_IMPORT_BYTES,
            Self::Image => crate::asset_ops::MAX_IMAGE_BYTES,
        }
    }

    pub(crate) fn limit_message(self) -> &'static str {
        match self {
            Self::Markdown => "The selected Markdown file exceeds the 30 MB safety limit.",
            Self::Html | Self::Docx => "The selected import exceeds the 30 MB safety limit.",
            Self::Image => "The selected image exceeds the 20 MB safety limit.",
        }
    }

    fn accepts(self, extension: &str) -> bool {
        self.extensions().contains(&extension)
    }

    /// Extension to use when the picker supplied no usable file name (content
    /// providers often expose only an opaque document id), judged from content.
    fn sniff_extension(self, head: &[u8]) -> Option<&'static str> {
        match self {
            Self::Markdown => looks_like_text(head).then_some("md"),
            Self::Html => looks_like_html(head).then_some("html"),
            Self::Docx => head.starts_with(b"PK\x03\x04").then_some("docx"),
            Self::Image => sniff_image_extension(head),
        }
    }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

fn is_invisible_format(ch: char) -> bool {
    matches!(
        ch,
        '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Reduce an untrusted name to a single safe path component. Directory parts,
/// control and bidirectional-format characters, and characters that are
/// special on NTFS (including the `:` of alternate data streams) are removed
/// or replaced; Windows reserved device names are neutralised and the length
/// is capped. May return an empty string.
pub(crate) fn sanitize_file_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let mut cleaned = String::with_capacity(last.len());
    for ch in last.chars() {
        if ch.is_control() || is_invisible_format(ch) {
            continue;
        }
        cleaned.push(match ch {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            other => other,
        });
    }
    let cleaned = cleaned.trim_matches(|ch: char| ch == ' ' || ch == '.');
    if cleaned.is_empty() {
        return String::new();
    }
    let (stem, extension) = split_name(cleaned);
    let mut capped = String::new();
    for ch in stem.chars().take(MAX_STEM_CHARS) {
        if capped.len() + ch.len_utf8() > MAX_STEM_BYTES {
            break;
        }
        capped.push(ch);
    }
    let mut stem = capped;
    let stem_trimmed = stem.trim_end_matches([' ', '.']).len();
    stem.truncate(stem_trimmed);
    if stem.is_empty() {
        stem = "_".to_owned();
    }
    let device_name = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if WINDOWS_RESERVED.contains(&device_name.as_str()) {
        stem.insert(0, '_');
    }
    match extension {
        Some(extension) => format!("{stem}.{extension}"),
        None => stem,
    }
}

/// Split `name` into stem and extension at the last dot. The extension keeps
/// its case; it is only recognised when short and alphanumeric and the stem is
/// not empty.
fn split_name(name: &str) -> (&str, Option<&str>) {
    match name.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && !extension.is_empty()
                && extension.chars().count() <= MAX_EXTENSION_CHARS
                && extension.chars().all(|ch| ch.is_ascii_alphanumeric()) =>
        {
            (stem, Some(extension))
        }
        _ => (name, None),
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let (Some(high), Some(low)) = (
                (bytes[index + 1] as char).to_digit(16),
                (bytes[index + 2] as char).to_digit(16),
            )
        {
            out.push((high * 16 + low) as u8);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Best-effort display name from a picker URI. Document-provider URIs look like
/// `content://…/document/primary%3ANotes%2Fa.md`, so the last path segment is
/// decoded and cut after the last `/` or `:`. Opaque ids (`msf:1234`) come back
/// as digits and are treated as "no name" by [`resolve_name`].
pub(crate) fn display_name_from_url(url: &Url) -> Option<String> {
    let segment = url.path_segments()?.next_back()?;
    let decoded = percent_decode(segment);
    let name = decoded.rsplit(['/', '\\', ':']).next()?.to_owned();
    (!name.is_empty()).then_some(name)
}

fn looks_like_text(head: &[u8]) -> bool {
    if head.starts_with(&[0xFF, 0xFE]) || head.starts_with(&[0xFE, 0xFF]) {
        return true; // UTF-16 text legitimately contains NUL bytes
    }
    !head.contains(&0)
}

fn looks_like_html(head: &[u8]) -> bool {
    let text = String::from_utf8_lossy(&head[..head.len().min(1024)]);
    let text = text
        .trim_start_matches('\u{FEFF}')
        .trim_start()
        .to_ascii_lowercase();
    text.starts_with("<!doctype html") || text.starts_with("<html") || text.starts_with("<head")
}

fn sniff_image_extension(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        Some("gif")
    } else if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        Some("webp")
    } else if head.starts_with(b"BM") {
        Some("bmp")
    } else if head.len() >= 12 && &head[4..8] == b"ftyp" && &head[8..12] == b"avif" {
        Some("avif")
    } else {
        None
    }
}

fn is_opaque_stem(stem: &str) -> bool {
    stem.is_empty() || stem.chars().all(|ch| ch.is_ascii_digit())
}

/// Decide the file name of a private copy from the picker's display name and
/// the first bytes of the content. Returns a user-facing error when the
/// selection is not of the expected kind.
pub(crate) fn resolve_name(
    display: Option<&str>,
    kind: ImportKind,
    head: &[u8],
) -> Result<String, CommandError> {
    let cleaned = display.map(sanitize_file_name).unwrap_or_default();
    let (stem, extension) = split_name(&cleaned);
    let stem = if is_opaque_stem(stem) {
        FALLBACK_STEM
    } else {
        stem
    };
    match extension {
        Some(extension) if kind.accepts(&extension.to_ascii_lowercase()) => {
            Ok(format!("{stem}.{}", extension.to_ascii_lowercase()))
        }
        Some(extension) => Err(CommandError::Invalid(format!(
            "“{cleaned}” is not a supported {} file (.{extension}).",
            kind.label()
        ))),
        None => kind
            .sniff_extension(head)
            .map(|extension| format!("{stem}.{extension}"))
            .ok_or_else(|| {
                CommandError::Invalid(format!(
                    "The selected file does not look like a {} file.",
                    kind.label()
                ))
            }),
    }
}

/// Name of the private copy that backs a Save As target. The exported file
/// keeps whatever name the user chose in the picker; the private copy always
/// has a Markdown extension so it opens like any document.
pub(crate) fn export_name(display: Option<&str>, suggested: Option<&str>) -> String {
    let usable = |raw: Option<&str>| {
        let cleaned = raw.map(sanitize_file_name).unwrap_or_default();
        let (stem, extension) = split_name(&cleaned);
        if cleaned.is_empty() || is_opaque_stem(stem) {
            return None;
        }
        Some(match extension {
            Some(extension) if ImportKind::Markdown.accepts(&extension.to_ascii_lowercase()) => {
                format!("{stem}.{}", extension.to_ascii_lowercase())
            }
            _ => format!("{stem}.md"),
        })
    };
    usable(display)
        .or_else(|| usable(suggested))
        .unwrap_or_else(|| "Untitled.md".to_owned())
}

/// Name for a document that arrived from another app (`ACTION_VIEW` / share).
/// Like [`resolve_name`] for Markdown, but a plain `.txt` / `.text` file is
/// accepted too (the app advertises `text/plain`) and is stored as `.md`.
pub(crate) fn resolve_shared_name(
    display: Option<&str>,
    head: &[u8],
) -> Result<String, CommandError> {
    let cleaned = display.map(sanitize_file_name).unwrap_or_default();
    let (stem, extension) = split_name(&cleaned);
    let stem = if is_opaque_stem(stem) {
        FALLBACK_STEM
    } else {
        stem
    };
    match extension.map(str::to_ascii_lowercase) {
        Some(extension) if ImportKind::Markdown.accepts(&extension) => {
            Ok(format!("{stem}.{extension}"))
        }
        Some(extension) if matches!(extension.as_str(), "txt" | "text") => {
            if looks_like_text(head) {
                Ok(format!("{stem}.md"))
            } else {
                Err(CommandError::Invalid(format!(
                    "“{cleaned}” does not look like a text file."
                )))
            }
        }
        Some(extension) => Err(CommandError::Invalid(format!(
            "“{cleaned}” is not a supported Markdown or text file (.{extension})."
        ))),
        None => ImportKind::Markdown
            .sniff_extension(head)
            .map(|extension| format!("{stem}.{extension}"))
            .ok_or_else(|| {
                CommandError::Invalid("The shared file does not look like a text file.".into())
            }),
    }
}

/// Text of the first level-1 ATX heading in the first few KiB of a Markdown
/// document (YAML front matter and fenced code skipped), with inline emphasis
/// markers removed. Used only to name a private copy whose provider gave no
/// usable file name.
pub(crate) fn title_from_markdown(head: &[u8]) -> Option<String> {
    let head = &head[..head.len().min(TITLE_SCAN_BYTES)];
    if head.contains(&0) {
        return None; // UTF-16 or binary; not worth decoding for a name
    }
    let text = String::from_utf8_lossy(head);
    let text = text.trim_start_matches('\u{FEFF}');
    let mut lines = text.lines().peekable();
    if lines.peek().is_some_and(|line| line.trim_end() == "---") {
        lines.next();
        for line in lines.by_ref() {
            if matches!(line.trim_end(), "---" | "...") {
                break;
            }
        }
    }
    let mut fence: Option<char> = None;
    for line in lines {
        let trimmed = line.trim_start();
        let indent = line.len() - trimmed.len();
        if indent <= 3 && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            let marker = trimmed.chars().next();
            match fence {
                None => fence = marker,
                Some(open) if Some(open) == marker => fence = None,
                Some(_) => {}
            }
            continue;
        }
        if fence.is_some() || indent > 3 {
            continue;
        }
        let Some(rest) = trimmed.strip_prefix("# ") else {
            continue;
        };
        let rest = rest.trim().trim_end_matches('#').trim_end();
        let title: String = rest
            .chars()
            .filter(|ch| !matches!(ch, '*' | '_' | '`'))
            .map(|ch| if matches!(ch, '/' | '\\') { '-' } else { ch })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let title: String = title.chars().take(MAX_TITLE_CHARS).collect();
        let title = title.trim();
        if !title.is_empty() {
            return Some(title.to_owned());
        }
    }
    None
}

/// Give a private copy that only got the generic fallback name a meaningful
/// one from its first heading, keeping the (already validated) extension.
/// Names that came from the provider are returned unchanged.
pub(crate) fn refine_name(name: &str, head: &[u8]) -> String {
    let (stem, extension) = split_name(name);
    let Some(extension) = extension else {
        return name.to_owned();
    };
    if stem != FALLBACK_STEM && stem != SHARED_TEXT_STEM {
        return name.to_owned();
    }
    let Some(title) = title_from_markdown(head) else {
        return name.to_owned();
    };
    let candidate = sanitize_file_name(&format!("{title}.{extension}"));
    let (candidate_stem, candidate_extension) = split_name(&candidate);
    if candidate_extension.is_some() && !is_opaque_stem(candidate_stem) {
        candidate
    } else {
        name.to_owned()
    }
}

/// Read at most `max_bytes`, failing (never truncating) when the source is
/// larger. Works on streams of unknown length such as provider descriptors.
pub(crate) fn read_bounded(
    reader: impl Read,
    max_bytes: u64,
    limit_message: &str,
) -> Result<Vec<u8>, CommandError> {
    let mut bytes = Vec::new();
    reader
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|error| CommandError::Io(read_failure_message(&error)))?;
    if bytes.len() as u64 > max_bytes {
        return Err(CommandError::TooLarge(limit_message.to_owned()));
    }
    Ok(bytes)
}

fn read_failure_message(error: &std::io::Error) -> String {
    format!(
        "Could not read the selected file ({error}). It may be unavailable offline, \
         a virtual provider file, or no longer accessible."
    )
}

pub(crate) fn imports_root(local_data_dir: &Path) -> PathBuf {
    local_data_dir.join(IMPORTS_DIR)
}

fn new_import_id() -> String {
    Uuid::new_v4().simple().to_string()
}

fn is_import_id(name: &str) -> bool {
    name.len() == 32
        && name
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Create `<root>/<fresh id>/` and return it canonicalised.
fn create_import_dir(local_data_dir: &Path) -> Result<PathBuf, CommandError> {
    let dir = imports_root(local_data_dir).join(new_import_id());
    fs::create_dir_all(&dir).map_err(|error| {
        CommandError::Io(format!(
            "Could not create private storage for the file: {error}"
        ))
    })?;
    dir.canonicalize()
        .map_err(|error| CommandError::Io(format!("Could not resolve private storage: {error}")))
}

/// Write `bytes` to a fresh private working copy named `name` and return its
/// canonical path. The directory is removed again if the write fails.
pub(crate) fn stage_import(
    local_data_dir: &Path,
    name: &str,
    bytes: &[u8],
) -> Result<PathBuf, CommandError> {
    let dir = create_import_dir(local_data_dir)?;
    let target = dir.join(name);
    let write = || -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)?;
        file.write_all(bytes)?;
        file.sync_all()
    };
    if let Err(error) = write() {
        let _ = fs::remove_dir_all(&dir);
        return Err(CommandError::Io(format!(
            "Could not copy the file into private storage: {error}"
        )));
    }
    Ok(target)
}

/// Remove import folders whose newest timestamp is older than `max_age` and
/// none of whose files is wanted by `keep` (e.g. still in Recent). Only
/// directories named like our random ids are ever touched. Returns how many
/// folders were removed.
pub(crate) fn prune_stale_imports(
    local_data_dir: &Path,
    now: SystemTime,
    max_age: Duration,
    keep: &dyn Fn(&Path) -> bool,
) -> usize {
    let Ok(entries) = fs::read_dir(imports_root(local_data_dir)) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        // `DirEntry::file_type` does not follow symlinks, so a link is skipped.
        if !is_import_id(name) || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let dir = entry.path();
        let mut newest = entry.metadata().and_then(|meta| meta.modified()).ok();
        let mut files = Vec::new();
        if let Ok(children) = fs::read_dir(&dir) {
            for child in children.flatten() {
                if let Ok(modified) = child.metadata().and_then(|meta| meta.modified()) {
                    newest = newest.max(Some(modified));
                }
                files.push(child.path());
            }
        }
        let Some(newest) = newest else { continue };
        let age = now.duration_since(newest).unwrap_or_default();
        if age < max_age || files.iter().any(|file| keep(file)) {
            continue;
        }
        if fs::remove_dir_all(&dir).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Destinations chosen in the save dialog, keyed by the private target path
/// that `pick_save_path` issued a grant for. Bounded; the oldest entry is
/// evicted first.
#[derive(Default)]
pub(crate) struct PendingExports(Mutex<Vec<(PathBuf, Url)>>);

impl PendingExports {
    pub(crate) fn insert(&self, target: PathBuf, destination: Url) {
        let mut pending = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        pending.retain(|(existing, _)| existing != &target);
        while pending.len() >= MAX_PENDING_EXPORTS {
            pending.remove(0);
        }
        pending.push((target, destination));
    }

    pub(crate) fn get(&self, target: &Path) -> Option<Url> {
        let pending = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        pending
            .iter()
            .find(|(existing, _)| existing == target)
            .map(|(_, destination)| destination.clone())
    }

    pub(crate) fn remove(&self, target: &Path) {
        let mut pending = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        pending.retain(|(existing, _)| existing != target);
    }
}

// ---------------------------------------------------------------------------
// Android / iOS I/O
// ---------------------------------------------------------------------------

#[cfg(mobile)]
mod platform {
    use super::*;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_dialog::FilePath;
    use tauri_plugin_fs::{FsExt, OpenOptions};
    use tauri_plugin_log::log;

    fn local_data_dir(app: &AppHandle) -> Result<PathBuf, CommandError> {
        app.path()
            .app_local_data_dir()
            .map_err(|error| CommandError::Io(format!("Private storage is unavailable: {error}")))
    }

    /// Real file name of a picked/shared selection. On Android a content URI
    /// carries only a provider document id, so the display name is read with
    /// core Tauri's `PathResolver::file_name` (`OpenableColumns.DISPLAY_NAME`);
    /// the URI-derived guess is the fallback.
    fn url_name(app: &AppHandle, url: &Url) -> Option<String> {
        #[cfg(target_os = "android")]
        if let Some(name) = app
            .path()
            .file_name(url.as_str())
            .filter(|name| !name.trim().is_empty())
        {
            return Some(name);
        }
        #[cfg(not(target_os = "android"))]
        let _ = app;
        display_name_from_url(url)
    }

    fn selection_name(app: &AppHandle, selected: &FilePath) -> Option<String> {
        match selected {
            FilePath::Url(url) => url_name(app, url),
            FilePath::Path(path) => path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_owned),
        }
    }

    fn open_for_read(app: &AppHandle, selected: FilePath) -> Result<fs::File, CommandError> {
        let mut options = OpenOptions::new();
        options.read(true);
        app.fs().open(selected, options).map_err(|error| {
            CommandError::Io(format!(
                "Could not open the selected file ({error}). The app may not have \
                 permission to read it, or it is a virtual or cloud-only file."
            ))
        })
    }

    /// Copy a picked file into private storage and return the private path.
    pub(crate) fn import_selection(
        app: &AppHandle,
        selected: FilePath,
        kind: ImportKind,
    ) -> Result<PathBuf, CommandError> {
        let display = selection_name(app, &selected);
        let file = open_for_read(app, selected)?;
        let bytes = read_bounded(file, kind.max_bytes(), kind.limit_message())?;
        let head = &bytes[..bytes.len().min(1024)];
        let mut name = resolve_name(display.as_deref(), kind, head)?;
        if kind == ImportKind::Markdown {
            name = refine_name(&name, &bytes[..bytes.len().min(TITLE_SCAN_BYTES)]);
        }
        stage_import(&local_data_dir(app)?, &name, &bytes)
    }

    /// Import a document another app handed to us (`ACTION_VIEW` / share). The
    /// URI is untrusted: only `content:` is accepted, it is read through the
    /// ContentResolver (never as a path), bounded, name-sanitised and copied
    /// to private storage like any picked file.
    pub(crate) fn import_shared_uri(app: &AppHandle, raw: &str) -> Result<PathBuf, CommandError> {
        let url = Url::parse(raw)
            .ok()
            .filter(|url| url.scheme() == "content")
            .ok_or_else(|| CommandError::Invalid("The shared item is not a document.".into()))?;
        let display = url_name(app, &url);
        let file = open_for_read(app, FilePath::Url(url))?;
        let kind = ImportKind::Markdown;
        let bytes = read_bounded(file, kind.max_bytes(), kind.limit_message())?;
        let name = resolve_shared_name(display.as_deref(), &bytes[..bytes.len().min(1024)])?;
        let name = refine_name(&name, &bytes[..bytes.len().min(TITLE_SCAN_BYTES)]);
        stage_import(&local_data_dir(app)?, &name, &bytes)
    }

    /// Import text shared from another app as a new private Markdown document.
    pub(crate) fn import_shared_text(app: &AppHandle, text: &str) -> Result<PathBuf, CommandError> {
        let kind = ImportKind::Markdown;
        if text.len() as u64 > kind.max_bytes() {
            return Err(CommandError::TooLarge(kind.limit_message().to_owned()));
        }
        let name = refine_name(
            &format!("{SHARED_TEXT_STEM}.md"),
            &text.as_bytes()[..text.len().min(TITLE_SCAN_BYTES)],
        );
        stage_import(&local_data_dir(app)?, &name, text.as_bytes())
    }

    /// Prepare a Save As: create the private target folder, remember the
    /// destination URI for it and return the (not yet written) private path.
    pub(crate) fn begin_export(
        app: &AppHandle,
        selected: FilePath,
        suggested: Option<&str>,
    ) -> Result<PathBuf, CommandError> {
        let FilePath::Url(destination) = &selected else {
            // A plain path (not expected on mobile) is written in place by the
            // normal desktop flow, so there is nothing to export separately.
            return Err(CommandError::Invalid(
                "The save location was not a document the app can write to.".into(),
            ));
        };
        let name = export_name(url_name(app, destination).as_deref(), suggested);
        let dir = create_import_dir(&local_data_dir(app)?)?;
        let target = dir.join(name);
        app.state::<PendingExports>()
            .insert(target.clone(), destination.clone());
        Ok(target)
    }

    /// If `target` was staged by [`begin_export`], write `bytes` to the
    /// destination URI the user chose. Must run before the private copy is
    /// written so a refused destination surfaces as an error.
    pub(crate) fn export_to_destination(
        app: &AppHandle,
        target: &Path,
        bytes: &[u8],
    ) -> Result<(), CommandError> {
        let pending = app.state::<PendingExports>();
        let Some(destination) = pending.get(target) else {
            return Ok(());
        };
        let mut options = OpenOptions::new();
        options.write(true).truncate(true);
        let mut file = app
            .fs()
            .open(FilePath::Url(destination), options)
            .map_err(|error| {
                CommandError::Io(format!(
                    "Could not write to the chosen location ({error}). Pick the \
                     destination again or choose another folder."
                ))
            })?;
        file.write_all(bytes)
            .and_then(|()| file.sync_all())
            .map_err(|error| {
                CommandError::Io(format!(
                    "Could not finish writing the exported file: {error}"
                ))
            })?;
        pending.remove(target);
        Ok(())
    }

    /// Remove old private copies once at startup (best effort, off-thread).
    pub(crate) fn spawn_stale_import_cleanup(app: AppHandle) {
        std::thread::spawn(move || {
            let Ok(base) = local_data_dir(&app) else {
                return;
            };
            // Copies that Recent or an unrestored recovery snapshot still names
            // are never pruned, whatever their age.
            let recovery = crate::store::recovery_original_paths(&app);
            let keep = |path: &Path| {
                let recent = crate::settings::is_recent(&app, &path.to_string_lossy())
                    .map(|known| known.is_some())
                    // If Recent cannot be read, keep the file rather than risk it.
                    .unwrap_or(true);
                recent || path_is_listed(path, &recovery)
            };
            let removed = prune_stale_imports(&base, SystemTime::now(), STALE_IMPORT_AGE, &keep);
            if removed > 0 {
                log::info!("removed {removed} stale private import folder(s)");
            }
        });
    }
}

/// True when `path` is one of `listed` (compared canonically, so `/data/data`
/// and `/data/user/0` spellings of the same file match).
fn path_is_listed(path: &Path, listed: &[PathBuf]) -> bool {
    let canonical = path.canonicalize().ok();
    listed.iter().any(|candidate| {
        candidate == path
            || canonical.as_ref().is_some_and(|canonical| {
                candidate
                    .canonicalize()
                    .is_ok_and(|candidate| &candidate == canonical)
            })
    })
}

#[cfg(mobile)]
pub(crate) use platform::{
    begin_export, export_to_destination, import_selection, spawn_stale_import_cleanup,
};
#[cfg(target_os = "android")]
pub(crate) use platform::{import_shared_text, import_shared_uri};

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use tempfile::tempdir;

    #[test]
    fn sanitising_strips_directories_and_traversal() {
        assert_eq!(sanitize_file_name(r"..\..\x.md"), "x.md");
        assert_eq!(sanitize_file_name("../../etc/passwd.md"), "passwd.md");
        assert_eq!(sanitize_file_name("/abs/path/notes.md"), "notes.md");
        assert_eq!(sanitize_file_name(".."), "");
        assert_eq!(sanitize_file_name("..."), "");
        assert_eq!(sanitize_file_name("dir/"), "");
    }

    #[test]
    fn sanitising_neutralises_ntfs_and_control_characters() {
        assert_eq!(sanitize_file_name("a:b.md"), "a_b.md");
        assert_eq!(sanitize_file_name("file.md:stream"), "file.md_stream");
        assert_eq!(sanitize_file_name("a\u{0}b\n.md"), "ab.md");
        assert_eq!(sanitize_file_name("w<>\"|?*x.md"), "w______x.md");
        assert_eq!(sanitize_file_name("re\u{202E}dm.md"), "redm.md");
        assert_eq!(sanitize_file_name("  spaced name.md  "), "spaced name.md");
        assert_eq!(sanitize_file_name("trailing.md. ."), "trailing.md");
    }

    #[test]
    fn sanitising_handles_empty_reserved_and_long_names() {
        assert_eq!(sanitize_file_name(""), "");
        assert_eq!(sanitize_file_name("\u{1}\u{2}"), "");
        assert_eq!(sanitize_file_name("CON.md"), "_CON.md");
        assert_eq!(sanitize_file_name("nul"), "_nul");
        assert_eq!(sanitize_file_name("Com1.txt.md"), "_Com1.txt.md");
        assert_eq!(sanitize_file_name("console.md"), "console.md");
        let long = format!("{}.md", "n".repeat(500));
        let cleaned = sanitize_file_name(&long);
        assert_eq!(cleaned.chars().count(), MAX_STEM_CHARS + ".md".len());
        assert!(cleaned.ends_with(".md"));
        let wide = format!("{}.md", "é".repeat(500));
        assert!(sanitize_file_name(&wide).len() < 260);
    }

    #[test]
    fn names_resolve_to_the_expected_kind() {
        let md = ImportKind::Markdown;
        assert_eq!(
            resolve_name(Some("Notes.MD"), md, b"# x").unwrap(),
            "Notes.md"
        );
        assert_eq!(
            resolve_name(Some("a:b.markdown"), md, b"").unwrap(),
            "a_b.markdown"
        );
        let error = resolve_name(Some("photo.png"), md, b"# x").unwrap_err();
        assert!(matches!(error, CommandError::Invalid(_)));
        assert!(error.to_string().contains("not a supported Markdown file"));
        assert!(resolve_name(Some("notes.txt"), md, b"# x").is_err());
        // Executable-looking or traversal names never survive as a path.
        assert!(resolve_name(Some(r"..\..\evil.exe"), md, b"# x").is_err());
        assert_eq!(
            resolve_name(Some(r"..\..\x.md"), md, b"# x").unwrap(),
            "x.md"
        );
    }

    #[test]
    fn opaque_provider_names_fall_back_to_content_sniffing() {
        let md = ImportKind::Markdown;
        assert_eq!(
            resolve_name(None, md, b"# Title").unwrap(),
            "Imported document.md"
        );
        assert_eq!(
            resolve_name(Some("1234"), md, b"text").unwrap(),
            "Imported document.md"
        );
        assert_eq!(
            resolve_name(Some("README"), md, b"text").unwrap(),
            "README.md"
        );
        assert!(resolve_name(Some(""), md, b"\x00\x01binary").is_err());
        assert!(resolve_name(Some("5"), md, &[0xFF, 0xFE, b'#', 0]).is_ok());
        assert_eq!(
            resolve_name(Some("77"), ImportKind::Image, b"\x89PNG\r\n\x1a\nrest").unwrap(),
            "Imported document.png"
        );
        assert!(resolve_name(Some("77"), ImportKind::Image, b"not an image").is_err());
        assert_eq!(
            resolve_name(None, ImportKind::Docx, b"PK\x03\x04..").unwrap(),
            "Imported document.docx"
        );
        assert_eq!(
            resolve_name(None, ImportKind::Html, b"  <!DOCTYPE html><p>").unwrap(),
            "Imported document.html"
        );
        assert!(resolve_name(None, ImportKind::Html, b"plain text").is_err());
    }

    #[test]
    fn uri_display_names_are_decoded() {
        let name = |raw: &str| display_name_from_url(&Url::parse(raw).unwrap());
        assert_eq!(
            name(
                "content://com.android.externalstorage.documents/document/primary%3ANotes%2Fa%20b.md"
            ),
            Some("a b.md".into())
        );
        assert_eq!(
            name("content://com.android.providers.downloads.documents/document/msf%3A1234"),
            Some("1234".into())
        );
        assert_eq!(name("content://media/external/file/42"), Some("42".into()));
        assert_eq!(
            name("file:///storage/emulated/0/Download/x%C3%A9.md"),
            Some("xé.md".into())
        );
        assert_eq!(name("content://host/"), None);
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
        assert_eq!(percent_decode("%41"), "A");
    }

    #[test]
    fn export_names_always_end_in_markdown() {
        assert_eq!(export_name(Some("plan.md"), Some("Untitled.md")), "plan.md");
        assert_eq!(export_name(Some("plan.txt"), None), "plan.md");
        assert_eq!(
            export_name(Some("123"), Some("Draft.markdown")),
            "Draft.markdown"
        );
        assert_eq!(export_name(None, None), "Untitled.md");
        assert_eq!(export_name(Some("CON"), None), "_CON.md");
        assert_eq!(export_name(Some(r"..\..\x.md"), None), "x.md");
    }

    #[test]
    fn long_multibyte_names_stay_within_the_file_system_limit() {
        // 100 CJK characters are 300 bytes: more than the 255-byte NAME_MAX.
        let cjk = format!("{}.md", "漢".repeat(300));
        let cleaned = sanitize_file_name(&cjk);
        assert!(cleaned.len() <= 255, "{} bytes", cleaned.len());
        assert!(cleaned.ends_with(".md"));
        assert!(cleaned.starts_with('漢'));
        let emoji = format!("{}.markdown", "😀".repeat(300));
        assert!(sanitize_file_name(&emoji).len() <= 255);
        // The staged file can really be created with such a name.
        let root = tempdir().unwrap();
        let staged = stage_import(root.path(), &cleaned, b"x").unwrap();
        assert!(staged.is_file());
    }

    #[test]
    fn shared_names_accept_markdown_and_plain_text() {
        assert_eq!(
            resolve_shared_name(Some("Notes.MD"), b"# x").unwrap(),
            "Notes.md"
        );
        assert_eq!(
            resolve_shared_name(Some("todo.txt"), b"- a").unwrap(),
            "todo.md"
        );
        assert_eq!(
            resolve_shared_name(Some("1234"), b"text").unwrap(),
            "Imported document.md"
        );
        assert_eq!(
            resolve_shared_name(None, b"# Plan").unwrap(),
            "Imported document.md"
        );
        assert_eq!(
            resolve_shared_name(Some(r"..\..\x.txt"), b"hi").unwrap(),
            "x.md"
        );
        assert!(resolve_shared_name(Some("a.txt"), b"\x00\x01").is_err());
        assert!(resolve_shared_name(Some("a.png"), b"# x").is_err());
        assert!(resolve_shared_name(Some("a.html"), b"<p>").is_err());
        assert!(resolve_shared_name(None, b"\x00bin").is_err());
    }

    #[test]
    fn titles_come_from_the_first_level_one_heading() {
        let title = |text: &str| title_from_markdown(text.as_bytes());
        assert_eq!(title("# Trip plan\n\nbody"), Some("Trip plan".into()));
        assert_eq!(title("\n\n  # Spaced  out  #\n"), Some("Spaced out".into()));
        assert_eq!(title("## Only a subheading\ntext"), None);
        assert_eq!(title("#NoSpace\n"), None);
        assert_eq!(
            title("# **Bold** _and_ `code`"),
            Some("Bold and code".into())
        );
        assert_eq!(title("# A/B \\ C"), Some("A-B - C".into()));
        assert_eq!(
            title("---\ntitle: Front\n# not a heading\n---\n# Real"),
            Some("Real".into())
        );
        assert_eq!(
            title("```\n# in a fence\n```\n# After"),
            Some("After".into())
        );
        assert_eq!(title("    # indented code\n"), None);
        assert_eq!(title("\u{FEFF}# Bom"), Some("Bom".into()));
        assert_eq!(title("#  \n# Second"), Some("Second".into()));
        assert_eq!(title_from_markdown(b"\xFF\xFE#\x00 x\x00"), None);
        let long = format!("# {}", "w".repeat(200));
        assert_eq!(title(&long).unwrap().chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn opaque_names_are_refined_from_the_heading_only() {
        assert_eq!(
            refine_name("Imported document.md", b"# Trip plan\n"),
            "Trip plan.md"
        );
        assert_eq!(
            refine_name("Shared text.md", b"# Idea: a/b?\n"),
            "Idea_ a-b_.md"
        );
        // A real provider name is never replaced.
        assert_eq!(refine_name("Notes.md", b"# Trip plan\n"), "Notes.md");
        // No heading, numeric heading or unsafe leftovers keep the fallback.
        assert_eq!(
            refine_name("Imported document.md", b"just text"),
            "Imported document.md"
        );
        assert_eq!(
            refine_name("Imported document.md", b"# 2024\n"),
            "Imported document.md"
        );
        assert_eq!(
            refine_name("Imported document", b"# X"),
            "Imported document"
        );
        assert_eq!(refine_name("Imported document.md", b"# CON\n"), "_CON.md");
    }

    #[test]
    fn listed_paths_match_by_canonical_location() {
        let root = tempdir().unwrap();
        let file = stage_import(root.path(), "a.md", b"x").unwrap();
        let other = stage_import(root.path(), "b.md", b"x").unwrap();
        assert!(path_is_listed(&file, std::slice::from_ref(&file)));
        assert!(!path_is_listed(&other, std::slice::from_ref(&file)));
        // A different spelling of the same file still matches.
        let dotted = file.parent().unwrap().join(".").join("a.md");
        assert!(path_is_listed(&dotted, &[file]));
        assert!(!path_is_listed(&other, &[]));
    }

    #[test]
    fn bounded_reads_reject_oversize_instead_of_truncating() {
        assert_eq!(
            read_bounded(Cursor::new(b"abcd"), 4, "big").unwrap(),
            b"abcd"
        );
        let error = read_bounded(Cursor::new(b"abcde"), 4, "too big").unwrap_err();
        assert!(matches!(error, CommandError::TooLarge(_)));
        assert_eq!(error.to_string(), "too big");
        assert!(read_bounded(Cursor::new(b""), 0, "big").unwrap().is_empty());
    }

    #[test]
    fn staged_imports_are_private_unique_and_cleaned_on_failure() {
        let root = tempdir().unwrap();
        let first = stage_import(root.path(), "a.md", b"one").unwrap();
        let second = stage_import(root.path(), "a.md", b"two").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(&first).unwrap(), b"one");
        assert!(first.starts_with(root.path().canonicalize().unwrap().join(IMPORTS_DIR)));
        assert_eq!(first.file_name().unwrap(), "a.md");
        // A name that cannot be created removes its folder again.
        let before = fs::read_dir(imports_root(root.path())).unwrap().count();
        assert!(stage_import(root.path(), "no/such/dir.md", b"x").is_err());
        assert_eq!(
            fs::read_dir(imports_root(root.path())).unwrap().count(),
            before
        );
    }

    #[test]
    fn pruning_removes_only_old_unreferenced_import_folders() {
        let root = tempdir().unwrap();
        let old = stage_import(root.path(), "old.md", b"x").unwrap();
        let recent = stage_import(root.path(), "recent.md", b"x").unwrap();
        let fresh = stage_import(root.path(), "fresh.md", b"x").unwrap();
        // Not ours: wrong name shape must never be deleted.
        let foreign = imports_root(root.path()).join("keep-me");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("f.md"), b"x").unwrap();

        let later = SystemTime::now() + STALE_IMPORT_AGE + Duration::from_secs(60);
        let keep = |path: &Path| path.canonicalize().is_ok_and(|path| path == recent);
        let removed = prune_stale_imports(root.path(), later, STALE_IMPORT_AGE, &keep);
        assert_eq!(
            removed, 2,
            "old and fresh are stale at `later`; recent is kept"
        );
        assert!(!old.exists() && !fresh.exists());
        assert!(recent.exists());
        assert!(foreign.exists());

        let removed_now =
            prune_stale_imports(root.path(), SystemTime::now(), STALE_IMPORT_AGE, &|_| false);
        assert_eq!(removed_now, 0, "nothing recent is removed");
    }

    #[test]
    fn pending_exports_are_bounded_and_removable() {
        let pending = PendingExports::default();
        let url = Url::parse("content://h/document/x").unwrap();
        for index in 0..(MAX_PENDING_EXPORTS + 5) {
            pending.insert(PathBuf::from(format!("t{index}")), url.clone());
        }
        assert!(pending.get(Path::new("t0")).is_none(), "oldest evicted");
        let newest = format!("t{}", MAX_PENDING_EXPORTS + 4);
        assert!(pending.get(Path::new(&newest)).is_some());
        pending.remove(Path::new(&newest));
        assert!(pending.get(Path::new(&newest)).is_none());
    }
}
