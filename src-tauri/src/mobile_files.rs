//! Storage adapter for Android and iOS: work on a private copy, keep the original in step.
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
//!   path. Save writes the private copy atomically with the normal
//!   conflict/recovery logic, and then [`spawn_write_back`] updates the
//!   original (on this device or in a cloud provider such as Google Drive).
//!   The original is only replaced while it still holds what was last read or
//!   written here ([`write_back`]); otherwise the reader is told. Opening the
//!   copy again first picks up a newer original ([`spawn_refresh`]).
//! * **Save As / Export**: the save dialog returns a URI for a freshly created
//!   (empty) document. `pick_save_path` stages a private target path and
//!   remembers the URI for it; `save_document_as` writes the encoded bytes to
//!   the URI *and* to the private target, then opens the private target. So
//!   after Save As the tab points at the private copy named like the exported
//!   file, and the exported file is its original from then on.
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
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use url::Url;
use uuid::Uuid;

/// Directory (under the app-local data dir) that holds private working copies.
pub(crate) const IMPORTS_DIR: &str = "imports";
/// A picked TextPack is read into memory once, on a phone.
const MAX_PACK_IMPORT_BYTES: u64 = 96 * 1024 * 1024;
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
            Self::Markdown => &["md", "markdown", "mdown", "mkdown", "slate", "textpack"],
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

    /// Read limit for one selection. A TextPack also carries images.
    #[cfg_attr(desktop, allow(dead_code))]
    pub(crate) fn max_bytes_for(self, display: Option<&str>) -> u64 {
        if self == Self::Markdown
            && display.is_some_and(|name| crate::textpack::is_pack(Path::new(name)))
        {
            MAX_PACK_IMPORT_BYTES
        } else {
            self.max_bytes()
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

/// User-facing refusal for a picked document that is not Markdown.
pub(crate) const ONLY_MARKDOWN_MESSAGE: &str = "Only Slate documents (.slate, .textpack) and Markdown files (.md, .markdown, .mdown, .mkdown) can be opened.";

/// Strict check of a *provider display name* for the Android Markdown picker.
///
/// That picker has to admit `text/plain` and `application/octet-stream`
/// documents (providers report Markdown under those types), so the MIME filter
/// alone lets other files through. This is the real gate: the name must have a
/// non-empty stem and end in a Markdown extension (case-insensitive). A name
/// with no extension, a name that is only an extension, or one carrying a path
/// separator, a control character or an invisible/bidirectional format
/// character is refused instead of being sanitised into something acceptable.
/// It runs before the document is opened, so a refusal reads and stages nothing.
pub(crate) fn require_markdown_display_name(display: Option<&str>) -> Result<(), CommandError> {
    let refuse = || CommandError::Invalid(ONLY_MARKDOWN_MESSAGE.to_owned());
    let name = display.map(str::trim).filter(|name| !name.is_empty());
    let Some(name) = name else {
        return Err(refuse());
    };
    if name
        .chars()
        .any(|ch| matches!(ch, '/' | '\\') || ch.is_control() || is_invisible_format(ch))
    {
        return Err(refuse());
    }
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return Err(refuse());
    };
    if stem.trim_matches('.').is_empty()
        || !ImportKind::Markdown.accepts(&extension.to_ascii_lowercase())
    {
        return Err(refuse());
    }
    Ok(())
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

/// Sidecar inside an import folder: line 1 is the opaque key of the document the
/// copy came from (its `content:` URI), line 2 the SHA-256 of the bytes imported.
const SOURCE_RECORD: &str = ".import-source";

fn digest_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

struct SourceRecord {
    key: String,
    sha256: String,
}

fn read_source_record(dir: &Path) -> Option<SourceRecord> {
    let text = fs::read_to_string(dir.join(SOURCE_RECORD)).ok()?;
    let mut lines = text.lines();
    let key = lines.next()?.to_owned();
    let sha256 = lines.next()?.to_owned();
    (!key.is_empty() && sha256.len() == 64).then_some(SourceRecord { key, sha256 })
}

fn write_source_record(dir: &Path, key: &str, sha256: &str) {
    // Best effort: without the record the next import simply makes a new copy.
    let _ = fs::write(dir.join(SOURCE_RECORD), format!("{key}\n{sha256}\n"));
}

/// What happened to the original document after a save.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WriteBack {
    /// The original now holds the saved text.
    Saved,
    /// Someone else changed the original since it was read; it was left alone.
    Changed,
    /// The original could not be reached or does not accept changes.
    Unavailable,
}

/// Bring the original document in step with its private copy.
///
/// `read` and `write` reach the original. Nothing is written when the original
/// no longer holds the bytes this copy came from. Returns `None` for a document
/// that has no original (created here, or shared as text).
pub(crate) fn write_back(
    copy: &Path,
    read: &dyn Fn(&str) -> Option<Vec<u8>>,
    write: &dyn Fn(&str, &[u8]) -> bool,
) -> Option<WriteBack> {
    let dir = copy.parent()?;
    let record = read_source_record(dir)?;
    let bytes = fs::read(copy).ok()?;
    let hash = digest_hex(&bytes);
    let Some(original) = read(&record.key) else {
        return Some(WriteBack::Unavailable);
    };
    let original_hash = digest_hex(&original);
    if original_hash != hash {
        if original_hash != record.sha256 {
            return Some(WriteBack::Changed);
        }
        if !write(&record.key, &bytes) {
            // A write that stopped half way must not look like someone else's
            // change, or the next save could not repair it.
            if let Some(left) = read(&record.key) {
                write_source_record(dir, &record.key, &digest_hex(&left));
            }
            return Some(WriteBack::Unavailable);
        }
    }
    write_source_record(dir, &record.key, &hash);
    Some(WriteBack::Saved)
}

/// Pick up a newer original before the reader works on an old copy. Only a
/// copy without edits of its own is replaced. Returns whether it changed.
pub(crate) fn refresh_from_original(
    copy: &Path,
    read: &dyn Fn(&str) -> Option<Vec<u8>>,
    protected: &dyn Fn(&Path) -> bool,
) -> bool {
    let Some(dir) = copy.parent() else {
        return false;
    };
    let Some(record) = read_source_record(dir) else {
        return false;
    };
    let unedited = || fs::read(copy).is_ok_and(|bytes| digest_hex(&bytes) == record.sha256);
    if !unedited() || protected(copy) {
        return false;
    }
    let Some(original) = read(&record.key) else {
        return false;
    };
    let hash = digest_hex(&original);
    // The read can take seconds on a network; the copy may have been saved since.
    if hash == record.sha256 || original.is_empty() || !unedited() {
        return false;
    }
    if replace_file_atomically(copy, &original).is_err() {
        return false;
    }
    write_source_record(dir, &record.key, &hash);
    true
}

/// Replace `target` with `bytes` through a sibling temporary file, so a crash
/// leaves either the old or the new content, never a mix.
fn replace_file_atomically(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = target.with_file_name(format!(".replace-{}", new_import_id()));
    let write = || -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, target)
    };
    let result = write();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// One existing private copy, as seen while looking for a duplicate.
struct ImportedCopy {
    dir: PathBuf,
    file: PathBuf,
    modified: SystemTime,
    record: Option<SourceRecord>,
}

fn imported_copies(local_data_dir: &Path) -> Vec<ImportedCopy> {
    let Ok(entries) = fs::read_dir(imports_root(local_data_dir)) else {
        return Vec::new();
    };
    let mut copies = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !is_import_id(name) || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let dir = entry.path();
        let Ok(children) = fs::read_dir(&dir) else {
            continue;
        };
        let files: Vec<_> = children
            .flatten()
            .filter(|child| {
                child.file_type().is_ok_and(|kind| kind.is_file())
                    && child.file_name() != SOURCE_RECORD
                    && !child.file_name().to_string_lossy().starts_with(".replace-")
            })
            .collect();
        // Only single-document folders are import copies; anything else is left alone.
        let [only] = files.as_slice() else { continue };
        let Ok(modified) = only.metadata().and_then(|meta| meta.modified()) else {
            continue;
        };
        copies.push(ImportedCopy {
            file: only.path(),
            record: read_source_record(&dir),
            dir,
            modified,
        });
    }
    // Newest first: a re-import should land on the copy the user touched last.
    copies.sort_by_key(|copy| std::cmp::Reverse(copy.modified));
    copies
}

/// Like [`stage_import`], but opening the same document again does not pile up
/// another "Imported copy" (and another Recent row):
///
/// * a copy with the same name and byte-identical content is reused;
/// * a copy made from the same source (`source_key`, the `content:` URI) is
///   reused when the source has not changed since it was imported, even if the
///   user has edited and saved the copy since (their edits are kept);
/// * when the source changed but the copy was never edited, the copy is updated
///   in place, unless `protected` names it (an unrestored recovery snapshot
///   still describes its old content);
/// * when both changed, nothing is overwritten: a new copy is made.
pub(crate) fn stage_or_reuse_import(
    local_data_dir: &Path,
    source_key: Option<&str>,
    name: &str,
    bytes: &[u8],
    protected: &dyn Fn(&Path) -> bool,
) -> Result<PathBuf, CommandError> {
    let new_hash = digest_hex(bytes);
    for copy in imported_copies(local_data_dir) {
        let same_source = matches!(
            (source_key, &copy.record),
            (Some(key), Some(record)) if record.key == key
        );
        let same_name = copy
            .file
            .file_name()
            .is_some_and(|existing| existing == name);
        let length_matches = copy
            .file
            .metadata()
            .is_ok_and(|meta| meta.len() == bytes.len() as u64);
        let current = if (length_matches && (same_name || same_source)) || same_source {
            fs::read(&copy.file).ok()
        } else {
            None
        };
        let Some(current) = current else { continue };
        let reusable = if current == bytes {
            same_name || same_source
        } else if let Some(record) = copy.record.as_ref().filter(|_| same_source) {
            if record.sha256 == new_hash {
                true
            } else if digest_hex(&current) == record.sha256 && !protected(&copy.file) {
                if replace_file_atomically(&copy.file, bytes).is_err() {
                    continue;
                }
                true
            } else {
                false
            }
        } else {
            false
        };
        if !reusable {
            continue;
        }
        if let Some(key) = source_key {
            // Whichever branch matched, the source's current bytes are the ones just read.
            write_source_record(&copy.dir, key, &new_hash);
        }
        return Ok(copy.file.canonicalize().unwrap_or(copy.file));
    }
    let staged = stage_import(local_data_dir, name, bytes)?;
    if let (Some(key), Some(dir)) = (source_key, staged.parent()) {
        write_source_record(dir, key, &new_hash);
    }
    Ok(staged)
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

/// Name for a file that will be converted, or `None` when it is not one.
/// `exported` is set when the provider had to turn a document of its own (a
/// Google Doc) into a file; such a document may be called anything, even
/// `notes.md`. Providers may also leave the extension out of a name, in which
/// case the type decides.
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) fn convertible_name(
    display: Option<&str>,
    mime: Option<&str>,
    exported: Option<&str>,
) -> Option<String> {
    let display = display.map(str::trim).filter(|name| !name.is_empty());
    let kind = |name: &str| crate::convert::Kind::of_name(name);
    if let Some(extension) = exported {
        let suffix = format!(".{extension}");
        let name = display.unwrap_or("Google document");
        let stem = name.strip_suffix(&suffix).unwrap_or(name);
        let name = sanitize_file_name(&format!("{stem}{suffix}"));
        return kind(&name).map(|_| name);
    }
    if let Some(name) = display {
        if kind(name).is_some() {
            return Some(sanitize_file_name(name));
        }
        if crate::security::is_document(Path::new(name)) {
            return None;
        }
    }
    let extension = match mime?.split(';').next()?.trim() {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "application/vnd.ms-excel" => "xls",
        "application/vnd.oasis.opendocument.text" => "odt",
        "application/vnd.oasis.opendocument.spreadsheet" => "ods",
        "application/vnd.oasis.opendocument.presentation" => "odp",
        "text/csv" | "text/comma-separated-values" => "csv",
        "text/tab-separated-values" => "tsv",
        "text/html" => "html",
        _ => return None,
    };
    Some(sanitize_file_name(&format!(
        "{}.{extension}",
        display.unwrap_or(FALLBACK_STEM)
    )))
}

pub(crate) const CONVERT_LIMIT_MESSAGE: &str =
    "This file is larger than 30 MB, which is too large to convert.";
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) const GOOGLE_LINK_FILE: &str = "Google document.gdoc";

/// Shared text that is nothing but a link to a Google document, as Drive and
/// the Google apps share it, in the form of the file Drive keeps on computers.
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) fn google_link_stub(text: &str) -> Option<Vec<u8>> {
    let link = crate::convert::google::GoogleFile::from_link(text)
        .ok()?
        .link();
    serde_json::to_vec(&serde_json::json!({ "url": link })).ok()
}

// ---------------------------------------------------------------------------
// Android / iOS I/O
// ---------------------------------------------------------------------------

#[cfg(mobile)]
mod platform {
    use super::*;
    use tauri::{AppHandle, Emitter, Manager};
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

    /// Opaque identity of a selection, used to recognise the same document again.
    fn selection_key(selected: &FilePath) -> String {
        match selected {
            FilePath::Url(url) => url.as_str().to_owned(),
            FilePath::Path(path) => path.to_string_lossy().into_owned(),
        }
    }

    /// Private copies that an unrestored recovery snapshot still describes must not be
    /// rewritten underneath it.
    fn recovery_guard(app: &AppHandle) -> impl Fn(&Path) -> bool {
        let recovery = crate::store::recovery_original_paths(app);
        move |path| path_is_listed(path, &recovery)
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
        // iOS opens documents through this; Android has its own picker.
        if kind == ImportKind::Markdown
            && let Some(name) = convertible_name(display.as_deref(), None, None)
        {
            let bytes = read_bounded(
                open_for_read(app, selected)?,
                crate::store::MAX_IMPORT_BYTES,
                CONVERT_LIMIT_MESSAGE,
            )?;
            return stage_import(&local_data_dir(app)?, &name, &bytes);
        }
        import_named(app, selected, kind, display)
    }

    /// A file of another app (Office, CSV, a Google document), kept privately
    /// until the frontend converts it. `Ok(None)` when it is not one.
    #[cfg(target_os = "android")]
    fn import_convertible(
        app: &AppHandle,
        url: &Url,
        display: Option<&str>,
    ) -> Result<Option<PathBuf>, CommandError> {
        let exported = crate::mobile_intents::describe_document(app, url)?;
        let Some(name) = convertible_name(
            display,
            exported.mime.as_deref(),
            exported.extension.as_deref(),
        ) else {
            return Ok(None);
        };
        let limit = crate::store::MAX_IMPORT_BYTES;
        let message = CONVERT_LIMIT_MESSAGE;
        let bytes = if let Some(path) = exported.path {
            let read = fs::File::open(&path)
                .map_err(CommandError::from)
                .and_then(|file| read_bounded(file, limit, message));
            let _ = fs::remove_file(&path);
            read?
        } else {
            read_bounded(
                open_for_read(app, FilePath::Url(url.clone()))?,
                limit,
                message,
            )?
        };
        stage_import(&local_data_dir(app)?, &name, &bytes).map(Some)
    }

    /// Remove the private copy of a file that was only needed for converting.
    pub(crate) fn forget_import(app: &AppHandle, copy: &Path) {
        let Some(root) = local_data_dir(app)
            .ok()
            .and_then(|dir| imports_root(&dir).canonicalize().ok())
        else {
            return;
        };
        if let Some(folder) = copy.parent()
            && folder.parent() == Some(root.as_path())
            && folder
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(is_import_id)
        {
            let _ = fs::remove_dir_all(folder);
        }
    }

    /// Import a document chosen in the Android picker
    /// (`mobile_intents::pick_markdown_document`). The picker admits generic
    /// MIME types, so a file that is not convertible must have a Markdown
    /// display name (the provider's own, else the URI-derived guess) *before*
    /// it is opened, read or staged; otherwise nothing is copied into
    /// `imports/`.
    #[cfg(target_os = "android")]
    pub(crate) fn import_picked_markdown(
        app: &AppHandle,
        url: Url,
        provider_name: Option<String>,
    ) -> Result<PathBuf, CommandError> {
        let display = provider_name
            .filter(|name| !name.trim().is_empty())
            .or_else(|| url_name(app, &url));
        if let Some(copy) = import_convertible(app, &url, display.as_deref())? {
            return Ok(copy);
        }
        require_markdown_display_name(display.as_deref())?;
        import_named(app, FilePath::Url(url), ImportKind::Markdown, display)
    }

    fn import_named(
        app: &AppHandle,
        selected: FilePath,
        kind: ImportKind,
        display: Option<String>,
    ) -> Result<PathBuf, CommandError> {
        let key = selection_key(&selected);
        let file = open_for_read(app, selected)?;
        let limit = kind.max_bytes_for(display.as_deref());
        let bytes = read_bounded(file, limit, kind.limit_message())?;
        let head = &bytes[..bytes.len().min(1024)];
        let mut name = resolve_name(display.as_deref(), kind, head)?;
        if kind == ImportKind::Markdown && !crate::textpack::is_pack(Path::new(&name)) {
            name = refine_name(&name, &bytes[..bytes.len().min(TITLE_SCAN_BYTES)]);
        }
        stage_or_reuse_import(
            &local_data_dir(app)?,
            Some(&key),
            &name,
            &bytes,
            &recovery_guard(app),
        )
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
        #[cfg(target_os = "android")]
        if let Some(copy) = import_convertible(app, &url, display.as_deref())? {
            return Ok(copy);
        }
        let key = url.as_str().to_owned();
        let file = open_for_read(app, FilePath::Url(url))?;
        let kind = ImportKind::Markdown;
        let limit = kind.max_bytes_for(display.as_deref());
        let bytes = read_bounded(file, limit, kind.limit_message())?;
        let mut name = resolve_shared_name(display.as_deref(), &bytes[..bytes.len().min(1024)])?;
        if !crate::textpack::is_pack(Path::new(&name)) {
            name = refine_name(&name, &bytes[..bytes.len().min(TITLE_SCAN_BYTES)]);
        }
        stage_or_reuse_import(
            &local_data_dir(app)?,
            Some(&key),
            &name,
            &bytes,
            &recovery_guard(app),
        )
    }

    /// Import text shared from another app as a new private Markdown document.
    pub(crate) fn import_shared_text(app: &AppHandle, text: &str) -> Result<PathBuf, CommandError> {
        let kind = ImportKind::Markdown;
        if text.len() as u64 > kind.max_bytes() {
            return Err(CommandError::TooLarge(kind.limit_message().to_owned()));
        }
        if let Some(stub) = google_link_stub(text) {
            return stage_import(&local_data_dir(app)?, GOOGLE_LINK_FILE, &stub);
        }
        let name = refine_name(
            &format!("{SHARED_TEXT_STEM}.md"),
            &text.as_bytes()[..text.len().min(TITLE_SCAN_BYTES)],
        );
        stage_or_reuse_import(
            &local_data_dir(app)?,
            None,
            &name,
            text.as_bytes(),
            &recovery_guard(app),
        )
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
    /// written so a refused destination surfaces as an error. False when
    /// nothing was staged for `target`.
    pub(crate) fn export_to_destination(
        app: &AppHandle,
        target: &Path,
        bytes: &[u8],
    ) -> Result<bool, CommandError> {
        let pending = app.state::<PendingExports>();
        let Some(destination) = pending.get(target) else {
            return Ok(false);
        };
        let mut options = OpenOptions::new();
        options.write(true).truncate(true);
        let mut file = app
            .fs()
            .open(FilePath::Url(destination.clone()), options)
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
        if let Some(dir) = target.parent() {
            // From now on this is the document's original: Save updates it.
            persist_access(app, &destination);
            write_source_record(dir, destination.as_str(), &digest_hex(bytes));
        }
        pending.remove(target);
        Ok(true)
    }

    /// Keep access to a chosen document after the app restarts.
    fn persist_access(app: &AppHandle, url: &Url) {
        #[cfg(target_os = "android")]
        crate::mobile_intents::persist_access(app, url);
        #[cfg(not(target_os = "android"))]
        let _ = (app, url);
    }

    fn original_url(key: &str) -> Option<Url> {
        Url::parse(key)
            .ok()
            .filter(|url| matches!(url.scheme(), "content" | "file"))
    }

    fn read_original(app: &AppHandle, key: &str) -> Option<Vec<u8>> {
        let file = open_for_read(app, FilePath::Url(original_url(key)?)).ok()?;
        read_bounded(file, MAX_PACK_IMPORT_BYTES, "").ok()
    }

    fn write_original(app: &AppHandle, key: &str, bytes: &[u8]) -> bool {
        let Some(url) = original_url(key) else {
            return false;
        };
        let mut options = OpenOptions::new();
        options.write(true).truncate(true);
        app.fs()
            .open(FilePath::Url(url), options)
            .and_then(|mut file| {
                file.write_all(bytes)?;
                // Some providers hand out a pipe, which cannot be synced.
                let _ = file.sync_all();
                Ok(())
            })
            .inspect_err(|error| log::warn!("the original could not be written: {error}"))
            .is_ok()
    }

    /// Update the original after a save, off-thread: a cloud provider can take
    /// seconds, and the private copy already holds the text. Runs one at a
    /// time and reads the copy when its turn comes, so the last save wins.
    pub(crate) fn spawn_write_back(app: AppHandle, document_id: String, copy: PathBuf) {
        static TURN: Mutex<()> = Mutex::new(());
        std::thread::spawn(move || {
            let _turn = TURN
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let outcome = write_back(&copy, &|key| read_original(&app, key), &|key, bytes| {
                write_original(&app, key, bytes)
            });
            if let Some(outcome) = outcome {
                let payload = serde_json::json!({ "documentId": document_id, "outcome": outcome });
                if let Err(error) = app.emit("original-saved", payload) {
                    log::warn!("could not emit original-saved: {error}");
                }
            }
        });
    }

    /// Look for a newer original after a document opened; an unedited copy is
    /// replaced and the reader reloads it like any file that changed on disk.
    pub(crate) fn spawn_refresh(app: AppHandle, document_id: String, copy: PathBuf) {
        std::thread::spawn(move || {
            let guard = recovery_guard(&app);
            if refresh_from_original(&copy, &|key| read_original(&app, key), &guard) {
                let _ = app.emit("document-changed", document_id);
            }
        });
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
    begin_export, export_to_destination, forget_import, import_selection, spawn_refresh,
    spawn_stale_import_cleanup, spawn_write_back,
};
#[cfg(target_os = "android")]
pub(crate) use platform::{import_picked_markdown, import_shared_text, import_shared_uri};

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::Cursor;
    use tempfile::tempdir;

    #[test]
    fn files_to_convert_are_recognised_by_name_type_or_export() {
        let word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        let name = |display, mime, exported| convertible_name(display, mime, exported);
        assert_eq!(name(Some("a.docx"), None, None).as_deref(), Some("a.docx"));
        assert_eq!(
            name(Some("Plan"), Some(word), None).as_deref(),
            Some("Plan.docx")
        );
        assert_eq!(name(Some("notes.md"), Some("text/html"), None), None);
        assert_eq!(name(Some("a.txt"), Some("text/plain"), None), None);
        assert_eq!(name(None, None, None), None);
        // A Google Doc has no file; its title may look like any file name.
        assert_eq!(
            name(
                Some("notes.md"),
                Some("application/vnd.google-apps.document"),
                Some("docx")
            )
            .as_deref(),
            Some("notes.md.docx")
        );
        assert_eq!(
            name(Some("a.docx"), None, Some("docx")).as_deref(),
            Some("a.docx")
        );
        assert_eq!(name(Some("a"), None, Some("exe")), None);
    }

    #[test]
    fn only_a_bare_google_link_is_treated_as_one() {
        let link = "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?usp=drivesdk";
        let stub = google_link_stub(&format!("{link}\n")).unwrap();
        assert!(crate::convert::google::GoogleFile::from_stub(GOOGLE_LINK_FILE, &stub).is_ok());
        assert!(google_link_stub(&format!("Look at {link}")).is_none());
        assert!(google_link_stub("# Notes").is_none());
        let sheet = link.replace("document", "spreadsheets");
        let stub = google_link_stub(&sheet).unwrap();
        let file = crate::convert::google::GoogleFile::from_stub(GOOGLE_LINK_FILE, &stub).unwrap();
        assert_eq!(file.kind, crate::convert::google::GoogleKind::Sheet);
    }

    /// A private copy of `original`, which stands in for the provider.
    fn copied(original: &str) -> (tempfile::TempDir, PathBuf, RefCell<Vec<u8>>) {
        let base = tempdir().unwrap();
        let copy = stage_or_reuse_import(
            base.path(),
            Some("content://drive/1"),
            "a.md",
            original.as_bytes(),
            &|_| false,
        )
        .unwrap();
        (base, copy, RefCell::new(original.as_bytes().to_vec()))
    }

    #[test]
    fn a_save_reaches_the_original_and_the_next_one_does_too() {
        let (_base, copy, original) = copied("one");
        let read = |_: &str| Some(original.borrow().clone());
        let write = |_: &str, bytes: &[u8]| {
            *original.borrow_mut() = bytes.to_vec();
            true
        };
        for text in ["two", "three"] {
            fs::write(&copy, text).unwrap();
            assert_eq!(write_back(&copy, &read, &write), Some(WriteBack::Saved));
            assert_eq!(*original.borrow(), text.as_bytes());
        }
    }

    #[test]
    fn an_original_changed_elsewhere_is_never_overwritten() {
        let (_base, copy, original) = copied("one");
        fs::write(&copy, "mine").unwrap();
        *original.borrow_mut() = b"theirs".to_vec();
        let read = |_: &str| Some(original.borrow().clone());
        let outcome = write_back(&copy, &read, &|_, _| panic!("must not write"));
        assert_eq!(outcome, Some(WriteBack::Changed));
        assert!(!refresh_from_original(&copy, &read, &|_| false));
        assert_eq!(fs::read(&copy).unwrap(), b"mine");
    }

    #[test]
    fn an_unreachable_or_half_written_original_can_be_saved_again() {
        let (_base, copy, original) = copied("one");
        fs::write(&copy, "two").unwrap();
        assert_eq!(
            write_back(&copy, &|_| None, &|_, _| true),
            Some(WriteBack::Unavailable)
        );
        let read = |_: &str| Some(original.borrow().clone());
        let broken = |_: &str, _: &[u8]| {
            *original.borrow_mut() = b"t".to_vec();
            false
        };
        assert_eq!(
            write_back(&copy, &read, &broken),
            Some(WriteBack::Unavailable)
        );
        let write = |_: &str, bytes: &[u8]| {
            *original.borrow_mut() = bytes.to_vec();
            true
        };
        assert_eq!(write_back(&copy, &read, &write), Some(WriteBack::Saved));
        assert_eq!(*original.borrow(), b"two");
    }

    #[test]
    fn opening_again_picks_up_a_newer_original_unless_recovery_needs_the_copy() {
        let (_base, copy, original) = copied("one");
        *original.borrow_mut() = b"newer".to_vec();
        let read = |_: &str| Some(original.borrow().clone());
        assert!(!refresh_from_original(&copy, &read, &|_| true));
        assert!(refresh_from_original(&copy, &read, &|_| false));
        assert_eq!(fs::read(&copy).unwrap(), b"newer");
        assert!(!refresh_from_original(&copy, &read, &|_| false));
    }

    #[test]
    fn a_document_without_an_original_is_only_saved_here() {
        let base = tempdir().unwrap();
        let copy = stage_import(base.path(), "a.md", b"x").unwrap();
        assert_eq!(write_back(&copy, &|_| None, &|_, _| true), None);
    }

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
    fn the_android_markdown_picker_accepts_only_markdown_display_names() {
        for name in [
            "notes.md",
            "NOTES.MD",
            "Read Me.Md",
            "a.markdown",
            "a.mdown",
            "a.mkdown",
            "a.MarkDown",
            "v1.2.notes.md",
            "my.png.md",
            "  padded.md  ",
            "é ü.md",
        ] {
            assert!(
                require_markdown_display_name(Some(name)).is_ok(),
                "{name:?} should be accepted"
            );
        }
        for name in [
            "photo.png",
            "notes.txt",
            "notes.md.txt",
            "README",
            "md",
            ".md",
            "..md",
            "..md.png",
            "a.md.png",
            "notes.mdx",
            "notes.md.",
            "notes.md ~",
            "../evil.md",
            "dir/notes.md",
            r"..\evil.md",
            r"C:\notes.md",
            "notes.md/",
            "a.png/b.md",
            "notes\u{0}.png",
            "no\n.md",
            "re\u{202E}dm.md",
            "",
            "   ",
        ] {
            let error = require_markdown_display_name(Some(name))
                .expect_err(&format!("{name:?} should be refused"));
            assert!(matches!(error, CommandError::Invalid(_)));
            assert_eq!(error.to_string(), ONLY_MARKDOWN_MESSAGE);
        }
        assert_eq!(
            require_markdown_display_name(None).unwrap_err().to_string(),
            "Only Slate documents (.slate, .textpack) and Markdown files (.md, .markdown, .mdown, .mkdown) can be opened."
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

    fn copies_in(root: &Path) -> usize {
        fs::read_dir(imports_root(root)).map_or(0, |entries| entries.count())
    }

    fn never(_: &Path) -> bool {
        false
    }

    #[test]
    fn reopening_identical_content_reuses_the_private_copy() {
        let root = tempdir().unwrap();
        let first =
            stage_or_reuse_import(root.path(), Some("content://m/1"), "a.md", b"one", &never)
                .unwrap();
        let again =
            stage_or_reuse_import(root.path(), Some("content://m/1"), "a.md", b"one", &never)
                .unwrap();
        // The same bytes under another URI (a different app handing over the same file) too.
        let other =
            stage_or_reuse_import(root.path(), Some("content://n/9"), "a.md", b"one", &never)
                .unwrap();
        assert_eq!(first, again);
        assert_eq!(first, other);
        assert_eq!(copies_in(root.path()), 1);
        // Shared text has no source key but still deduplicates on name and bytes.
        let text =
            stage_or_reuse_import(root.path(), None, "Shared text.md", b"hi", &never).unwrap();
        let text_again =
            stage_or_reuse_import(root.path(), None, "Shared text.md", b"hi", &never).unwrap();
        assert_eq!(text, text_again);
        assert_eq!(copies_in(root.path()), 2);
    }

    #[test]
    fn different_content_or_name_stays_a_separate_copy() {
        let root = tempdir().unwrap();
        let first =
            stage_or_reuse_import(root.path(), Some("content://m/1"), "a.md", b"one", &never)
                .unwrap();
        let other_bytes =
            stage_or_reuse_import(root.path(), Some("content://m/2"), "a.md", b"two", &never)
                .unwrap();
        let other_name =
            stage_or_reuse_import(root.path(), Some("content://m/3"), "b.md", b"one", &never)
                .unwrap();
        assert_ne!(first, other_bytes);
        assert_ne!(first, other_name);
        assert_eq!(copies_in(root.path()), 3);
    }

    #[test]
    fn an_edited_copy_is_kept_while_its_source_is_unchanged() {
        let root = tempdir().unwrap();
        let key = Some("content://m/1");
        let copy = stage_or_reuse_import(root.path(), key, "a.md", b"one", &never).unwrap();
        fs::write(&copy, b"one, edited and saved").unwrap();
        let again = stage_or_reuse_import(root.path(), key, "a.md", b"one", &never).unwrap();
        assert_eq!(copy, again);
        assert_eq!(fs::read(&again).unwrap(), b"one, edited and saved");
        assert_eq!(copies_in(root.path()), 1);
    }

    #[test]
    fn a_changed_source_updates_an_untouched_copy_in_place() {
        let root = tempdir().unwrap();
        let key = Some("content://m/1");
        let copy = stage_or_reuse_import(root.path(), key, "a.md", b"one", &never).unwrap();
        let updated = stage_or_reuse_import(root.path(), key, "a.md", b"one v2", &never).unwrap();
        assert_eq!(copy, updated);
        assert_eq!(fs::read(&updated).unwrap(), b"one v2");
        assert_eq!(copies_in(root.path()), 1);
        // No temporary file is left behind and the record follows the new bytes.
        let names: Vec<_> = fs::read_dir(copy.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");
        let third = stage_or_reuse_import(root.path(), key, "a.md", b"one v2", &never).unwrap();
        assert_eq!(copy, third);
    }

    #[test]
    fn nothing_is_overwritten_when_both_sides_changed_or_recovery_needs_the_file() {
        let root = tempdir().unwrap();
        let key = Some("content://m/1");
        let copy = stage_or_reuse_import(root.path(), key, "a.md", b"one", &never).unwrap();
        fs::write(&copy, b"edited").unwrap();
        let both = stage_or_reuse_import(root.path(), key, "a.md", b"two", &never).unwrap();
        assert_ne!(copy, both);
        assert_eq!(fs::read(&copy).unwrap(), b"edited");
        assert_eq!(fs::read(&both).unwrap(), b"two");

        // An unedited copy that an unrestored recovery snapshot names is not rewritten either.
        let guarded =
            stage_or_reuse_import(root.path(), Some("content://m/2"), "c.md", b"c1", &never)
                .unwrap();
        let protect = |path: &Path| path.canonicalize().is_ok_and(|path| path == guarded);
        let fresh =
            stage_or_reuse_import(root.path(), Some("content://m/2"), "c.md", b"c2", &protect)
                .unwrap();
        assert_ne!(guarded, fresh);
        assert_eq!(fs::read(&guarded).unwrap(), b"c1");
        assert_eq!(fs::read(&fresh).unwrap(), b"c2");
    }

    #[test]
    fn folders_that_are_not_single_import_copies_are_never_reused_or_touched() {
        let root = tempdir().unwrap();
        let foreign = imports_root(root.path()).join("keep-me");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("a.md"), b"one").unwrap();
        let multi = imports_root(root.path()).join(new_import_id());
        fs::create_dir_all(&multi).unwrap();
        fs::write(multi.join("a.md"), b"one").unwrap();
        fs::write(multi.join("b.md"), b"two").unwrap();
        let staged = stage_or_reuse_import(root.path(), None, "a.md", b"one", &never).unwrap();
        assert!(!staged.starts_with(&foreign) && !staged.starts_with(&multi));
        assert_eq!(fs::read(foreign.join("a.md")).unwrap(), b"one");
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
