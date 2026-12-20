//! Human-facing path text. `fs::canonicalize` returns Windows verbatim paths
//! (`\\?\C:\...`); those are correct for filesystem calls but ugly in the UI
//! and awkward for shell integrations such as "reveal in folder".

use std::path::{Path, PathBuf};

/// Classic Windows `MAX_PATH`; longer paths must keep the verbatim prefix.
const MAX_PATH: usize = 260;

/// Strip a verbatim prefix when the result is still a valid ordinary path.
pub(crate) fn strip_verbatim(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\")
        && raw.len() < MAX_PATH
    {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        let has_drive = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'\\';
        if has_drive && rest.len() < MAX_PATH {
            return rest.to_owned();
        }
    }
    raw.to_owned()
}

/// Path text for display in the UI.
pub(crate) fn display_string(path: &Path) -> String {
    strip_verbatim(&path.to_string_lossy())
}

/// Path suitable for handing to the OS file manager.
pub(crate) fn reveal_path(path: &Path) -> PathBuf {
    PathBuf::from(display_string(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbatim_drive_and_unc_prefixes_are_removed_for_display() {
        assert_eq!(strip_verbatim(r"\\?\C:\docs\a.md"), r"C:\docs\a.md");
        assert_eq!(
            strip_verbatim(r"\\?\UNC\server\share\a.md"),
            r"\\server\share\a.md"
        );
    }

    #[test]
    fn ordinary_unix_and_device_paths_are_untouched() {
        assert_eq!(strip_verbatim("/home/me/a.md"), "/home/me/a.md");
        assert_eq!(
            strip_verbatim(r"\\?\Volume{1234}\a.md"),
            r"\\?\Volume{1234}\a.md"
        );
        assert_eq!(strip_verbatim(r"C:\plain\a.md"), r"C:\plain\a.md");
    }

    #[test]
    fn very_long_verbatim_paths_keep_their_prefix() {
        let long = format!(r"\\?\C:\{}\a.md", "x".repeat(300));
        assert_eq!(strip_verbatim(&long), long);
    }
}
