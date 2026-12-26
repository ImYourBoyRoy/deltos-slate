//! What the home screen shows of a recent document: its title, its first
//! words and when it last changed. Only documents already in the native recent
//! list are read, so the webview cannot use this to look into other files.
use crate::store::{CommandError, run_blocking};
use std::fs::{self, Metadata};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;
use tauri::AppHandle;

const MAX_PREVIEWS: usize = 12;
const MAX_READ: u64 = 24 * 1024;
const MAX_EXCERPT: usize = 180;

#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentPreview {
    pub path: String,
    pub title: String,
    pub excerpt: String,
    /// Seconds since 1970; 0 when unknown.
    pub modified: u64,
    pub missing: bool,
}

#[tauri::command]
pub async fn get_recent_previews(app: AppHandle) -> Result<Vec<DocumentPreview>, CommandError> {
    run_blocking(move || {
        let recent = crate::settings::recent_paths(&app)?;
        Ok(recent
            .iter()
            .take(MAX_PREVIEWS)
            .map(|path| preview(path))
            .collect())
    })
    .await
}

fn preview(path: &Path) -> DocumentPreview {
    let shown = crate::display_path::display_string(path);
    let Ok(metadata) = fs::metadata(path) else {
        return DocumentPreview {
            path: shown,
            missing: true,
            ..DocumentPreview::default()
        };
    };
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_secs());
    let text = if only_in_the_cloud(&metadata) {
        String::new()
    } else {
        first_text(path).unwrap_or_default()
    };
    let (title, excerpt) = summarize(&text);
    DocumentPreview {
        path: shown,
        title,
        excerpt,
        modified,
        missing: false,
    }
}

/// Reading such a file would download it just to draw the home screen.
fn only_in_the_cloud(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_OPEN: u32 = 0x4_0000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        metadata.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::darwin::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        metadata.st_flags() & SF_DATALESS != 0
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = metadata;
        false
    }
}

fn first_text(path: &Path) -> Option<String> {
    let bytes = if crate::textpack::is_pack(path) {
        crate::textpack::read_text(path).ok()?
    } else {
        let mut bytes = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(MAX_READ)
            .read_to_end(&mut bytes)
            .ok()?;
        bytes
    };
    // UTF-16 files start with a byte order mark; everything else is read as UTF-8.
    let (source, ..) = crate::source_format::decode_bytes(&bytes, path).unwrap_or_else(|_| {
        (
            String::from_utf8_lossy(&bytes).into_owned(),
            String::new(),
            false,
            String::new(),
            false,
            Vec::new(),
        )
    });
    Some(source)
}

/// The first heading and the first words of prose, without Markdown marks.
pub(crate) fn summarize(source: &str) -> (String, String) {
    let mut title = String::new();
    let mut excerpt = String::new();
    let mut fence = None;
    let mut lines = source.trim_start_matches('\u{feff}').lines().peekable();
    if lines.peek().is_some_and(|line| line.trim_end() == "---") {
        lines.next();
        for line in lines.by_ref() {
            if matches!(line.trim_end(), "---" | "...") {
                break;
            }
        }
    }
    for line in lines {
        let line = line.trim();
        let mark = line.chars().next().filter(|c| matches!(c, '`' | '~'));
        if mark.is_some_and(|c| line.chars().take_while(|other| *other == c).count() >= 3) {
            if fence.is_none() {
                fence = mark;
            } else if fence == mark {
                fence = None;
            }
            continue;
        }
        if fence.is_some()
            || line.is_empty()
            || line.starts_with(['|', '<'])
            || line.starts_with("$$")
            || line.starts_with("> [!")
            || line
                .chars()
                .all(|c| matches!(c, '-' | '=' | '*' | '_' | ' '))
        {
            continue;
        }
        let heading = line.trim_start_matches('#');
        let text = plain(heading.trim_start_matches(['>', '-', '*', '+', ' ']));
        if text.is_empty() {
            continue;
        }
        if title.is_empty() && heading.len() < line.len() && heading.starts_with(' ') {
            title = text;
            continue;
        }
        if !excerpt.is_empty() {
            excerpt.push(' ');
        }
        excerpt.push_str(&text);
        if excerpt.chars().count() >= MAX_EXCERPT {
            excerpt = excerpt.chars().take(MAX_EXCERPT).collect();
            break;
        }
    }
    (title, excerpt)
}

/// `**bold** and [a link](x)` as "bold and a link". Images disappear.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    for checkbox in ["[ ] ", "[x] ", "[X] "] {
        rest = rest.strip_prefix(checkbox).unwrap_or(rest);
    }
    while let Some(character) = rest.chars().next() {
        let image = rest.starts_with("![");
        if (character == '[' || image)
            && let Some(close) = rest.find("](")
            && let Some(end) = rest[close..].find(')')
        {
            if !image {
                out.push_str(&plain(&rest[1..close]));
            }
            rest = &rest[close + end + 1..];
            continue;
        }
        // Inline HTML such as `<sub>`; "a < b" is text.
        if character == '<'
            && rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '/')
            && let Some(end) = rest.find('>')
        {
            rest = &rest[end + 1..];
            continue;
        }
        if !matches!(character, '*' | '`' | '~' | '\\') {
            out.push(character);
        }
        rest = &rest[character.len_utf8()..];
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_out_inline_html() {
        assert_eq!(plain("H<sub>2</sub>O, a < b"), "H2O, a < b");
    }

    #[test]
    fn takes_the_title_and_first_words() {
        let source = "---\ntags: a\n---\n# Trip **plan**\n\n![map](m.png)\n\nWe fly to [Oslo](o.md) on *Friday*.\n\n| a |\n| - |\n\n- [ ] Pack\n";
        assert_eq!(
            summarize(source),
            (
                "Trip plan".to_owned(),
                "We fly to Oslo on Friday. Pack".to_owned()
            )
        );
    }

    #[test]
    fn code_and_unfinished_marks_do_no_harm() {
        assert_eq!(
            summarize("```js\nlet a\n```\nText [open"),
            (String::new(), "Text [open".to_owned())
        );
        assert_eq!(summarize(""), (String::new(), String::new()));
        assert_eq!(summarize("---\nnever closed").1, "");
        assert_eq!(summarize("](x)[").1, "](x)[");
    }

    #[test]
    fn long_text_is_cut_on_a_character() {
        let (_, excerpt) = summarize(&"ä".repeat(500));
        assert_eq!(excerpt.chars().count(), MAX_EXCERPT);
    }

    #[test]
    fn a_missing_file_is_reported_as_missing() {
        assert!(preview(&std::env::temp_dir().join("deltos-no-such-file.md")).missing);
    }
}
