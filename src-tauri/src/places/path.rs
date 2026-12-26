//! ./src-tauri/src/places/path.rs
//! Names and paths that crossed a trust boundary.
//!
//! A [`RelPath`] is relative, uses `/`, and every part is a name that works on
//! Windows, macOS, Linux and Android. It cannot leave its root, so joining one
//! to a local folder or a server folder is safe. Anything else is skipped and
//! reported, never "repaired": a repaired name could overwrite another file.

use super::{PlaceError, Result};
use std::fmt;
use std::path::{Path, PathBuf};

pub(crate) const MAX_DEPTH: usize = 32;
const MAX_NAME_BYTES: usize = 240;
const MAX_PATH_BYTES: usize = 1000;

/// Older copies at the place, one folder per day.
pub(crate) const VERSIONS: &str = ".deltos-versions";
/// Uploads that are not finished yet.
pub(crate) const TEMP_PREFIX: &str = ".deltos-tmp-";
/// Says which device backs up here.
pub(crate) const MARKER: &str = ".deltos-place.json";
/// Where deletions go, on both sides.
pub(crate) const DELETED: &str = crate::mobile_library::DELETED;

const GROUPS_FOLDER: &str = crate::library_groups::FOLDER;
const GROUPS_FILE: &str = "groups.json";

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub(crate) struct RelPath(String);

impl RelPath {
    pub(crate) fn root() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        raw.split('/')
            .try_fold(Self::root(), |path, part| path.join(part))
    }

    pub(crate) fn join(&self, name: &str) -> Result<Self> {
        check_name(name)?;
        let joined = if self.0.is_empty() {
            name.to_owned()
        } else {
            format!("{}/{name}", self.0)
        };
        if joined.len() > MAX_PATH_BYTES || joined.split('/').count() > MAX_DEPTH {
            return Err(PlaceError::Invalid("The path is too long.".into()));
        }
        Ok(Self(joined))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    pub(crate) fn is_root(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn parts(&self) -> impl Iterator<Item = &str> {
        self.0.split('/').filter(|part| !part.is_empty())
    }

    pub(crate) fn name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or_default()
    }

    pub(crate) fn parent(&self) -> Self {
        Self(
            self.0
                .rsplit_once('/')
                .map_or_else(String::new, |(parent, _)| parent.to_owned()),
        )
    }

    /// `notes/a.md` to (`a`, `.md`).
    pub(crate) fn stem_and_extension(&self) -> (&str, &str) {
        let name = self.name();
        match name.rfind('.') {
            Some(dot) if dot > 0 => name.split_at(dot),
            _ => (name, ""),
        }
    }

    /// Names that differ only in capitals are one file on Windows and macOS.
    pub(crate) fn key(&self) -> String {
        self.0.to_lowercase()
    }

    pub(crate) fn on_disk(&self, root: &Path) -> PathBuf {
        self.parts()
            .fold(root.to_path_buf(), |path, part| path.join(part))
    }
}

impl fmt::Display for RelPath {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub(crate) fn check_name(name: &str) -> Result<()> {
    let bad = name.is_empty()
        || name.len() > MAX_NAME_BYTES
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|ch| ch.is_control() || r#"<>:"/\|?*"#.contains(ch) || is_deceptive(ch))
        || crate::asset_ops::is_reserved_device_name(name);
    if bad {
        return Err(PlaceError::Invalid(
            "The name can't be used on every device.".into(),
        ));
    }
    Ok(())
}

/// Bytes that were not text, and marks that make a name read as another one.
fn is_deceptive(ch: char) -> bool {
    matches!(ch, '\u{fffd}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// `path` with `suffix` before the ending, and the name cut to fit.
pub(crate) fn with_suffix(path: &RelPath, suffix: &str) -> Result<RelPath> {
    let (stem, extension) = path.stem_and_extension();
    let mut end = stem.len().min(150);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    path.parent()
        .join(&format!("{}{suffix}{extension}", &stem[..end]))
}

/// A folder on a server as chosen by browsing: absolute, and without `..`.
pub(crate) fn check_server_folder(raw: &str) -> Result<String> {
    let ok = raw.starts_with('/')
        && raw.len() <= 2000
        && !raw
            .chars()
            .any(|ch| ch.is_control() || ch == '\\' || ch == '\u{fffd}')
        && raw.split('/').all(|part| part != ".." && part != ".");
    if !ok {
        return Err(PlaceError::Invalid("Choose a folder on the server.".into()));
    }
    let trimmed = raw.trim_end_matches('/');
    Ok(if trimmed.is_empty() { "/" } else { trimmed }.to_owned())
}

pub(crate) fn join_server(root: &str, path: &RelPath) -> String {
    if path.is_root() {
        root.to_owned()
    } else {
        format!("{}/{path}", root.trim_end_matches('/'))
    }
}

/// Folders and files that are never copied.
pub(crate) fn is_ignored(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules"
                | "__pycache__"
                | "$Recycle.Bin"
                | "$RECYCLE.BIN"
                | "System Volume Information"
                | "@eaDir"
                | "#recycle"
                | "lost+found"
        )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileClass {
    Document,
    Media,
    /// The groups the user sorted their documents into, see `library_groups`.
    Groups,
}

/// Whether this key is the file with the user's groups.
pub(crate) fn is_groups(key: &str) -> bool {
    key.split_once('/') == Some((GROUPS_FOLDER, GROUPS_FILE))
}

/// Whether `name` in `folder` is copied, and as what. Folders give `None`.
pub(crate) fn classify_in(folder: &RelPath, name: &str) -> Option<FileClass> {
    if folder.as_str() == GROUPS_FOLDER {
        return (name == GROUPS_FILE).then_some(FileClass::Groups);
    }
    classify(name)
}

/// [`is_ignored`], but for the one hidden folder with something of the user's.
pub(crate) fn is_ignored_in(folder: &RelPath, name: &str) -> bool {
    if folder.is_root() {
        name == DELETED || (is_ignored(name) && name != GROUPS_FOLDER)
    } else if folder.as_str() == GROUPS_FOLDER {
        name != GROUPS_FILE
    } else {
        is_ignored(name)
    }
}

pub(crate) const MEDIA: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "mp4", "webm", "mov", "m4v", "ogv",
    "mp3", "m4a", "wav", "ogg",
];

pub(crate) fn classify(name: &str) -> Option<FileClass> {
    if crate::security::is_document(Path::new(name)) {
        return Some(FileClass::Document);
    }
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    MEDIA
        .contains(&extension.as_str())
        .then_some(FileClass::Media)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_that_could_leave_the_folder_or_break_a_device_are_refused() {
        for bad in [
            "",
            ".",
            "..",
            "../a.md",
            "a/../b.md",
            "/etc/passwd",
            "a//b.md",
            "a\\b.md",
            "C:/x.md",
            "a\0.md",
            "a\nb.md",
            "a\r\nDELE b",
            "CON",
            "nul.md",
            "com1.md",
            "a.md ",
            "a.md.",
            "what?.md",
            "a|b.md",
            "a\u{202e}dm.exe",
            "bad\u{fffd}.md",
        ] {
            assert!(RelPath::parse(bad).is_err(), "{bad:?}");
        }
        assert!(RelPath::parse(&"a/".repeat(MAX_DEPTH + 1)).is_err());
        assert!(RelPath::parse(&"x".repeat(300)).is_err());
        for good in [
            "a.md",
            "Übung/日本語 😀.md",
            ".deltos-versions/x",
            "a b/c.d.slate",
        ] {
            assert_eq!(RelPath::parse(good).unwrap().as_str(), good);
        }
    }

    #[test]
    fn parts_of_a_path() {
        let path = RelPath::parse("Notes/v1.2/a.b.md").unwrap();
        assert_eq!(path.name(), "a.b.md");
        assert_eq!(path.parent().as_str(), "Notes/v1.2");
        assert_eq!(path.stem_and_extension(), ("a.b", ".md"));
        assert_eq!(path.key(), "notes/v1.2/a.b.md");
        assert!(RelPath::parse("a.md").unwrap().parent().is_root());
    }

    #[test]
    fn server_folders_are_absolute_and_plain() {
        assert_eq!(check_server_folder("/home/me/").unwrap(), "/home/me");
        assert_eq!(check_server_folder("/").unwrap(), "/");
        for bad in ["home", "/a/../b", "/a\r\nDELE x", ""] {
            assert!(check_server_folder(bad).is_err(), "{bad:?}");
        }
        let path = RelPath::parse("a/b.md").unwrap();
        assert_eq!(join_server("/", &path), "/a/b.md");
        assert_eq!(join_server("/x", &path), "/x/a/b.md");
    }

    #[test]
    fn only_documents_and_media_are_copied() {
        assert_eq!(classify("a.MD"), Some(FileClass::Document));
        assert_eq!(classify("a.slate"), Some(FileClass::Document));
        assert_eq!(classify("a.PNG"), Some(FileClass::Media));
        assert_eq!(classify("a.exe"), None);
        let (root, hidden) = (RelPath::root(), RelPath::parse(".deltos").unwrap());
        assert!(!is_ignored_in(&root, ".deltos") && is_ignored_in(&root, DELETED));
        assert_eq!(classify_in(&hidden, "groups.json"), Some(FileClass::Groups));
        assert!(is_ignored_in(&hidden, "note.md") && classify_in(&hidden, "a.md").is_none());
        assert!(is_ignored_in(&RelPath::parse("a").unwrap(), ".deltos"));
        assert!(is_ignored(".git") && is_ignored("node_modules") && !is_ignored("build"));
    }
}
