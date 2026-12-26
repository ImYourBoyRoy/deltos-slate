//! ./src-tauri/src/places/references.rs
//! Which pictures and other media a document uses.
//!
//! Only media that belongs to a document is copied: a folder with documents may
//! hold thousands of unrelated photos. This looks for names with a known ending
//! wherever a Markdown or HTML destination can be. Finding too much is harmless,
//! because a candidate only counts when such a file exists.

use super::path::{MEDIA, RelPath};
use std::collections::BTreeSet;

/// Keys (see [`RelPath::key`]) of the media `source` may refer to.
pub(crate) fn media_of(document: &RelPath, source: &str) -> Vec<String> {
    let mut found = BTreeSet::new();
    let folder = document.parent();
    for (dot, _) in source.match_indices('.') {
        let tail = &source.as_bytes()[dot + 1..];
        let length = tail
            .iter()
            .take(5)
            .take_while(|byte| byte.is_ascii_alphanumeric())
            .count();
        let extension = String::from_utf8_lossy(&tail[..length]).to_ascii_lowercase();
        if !MEDIA.contains(&extension.as_str()) {
            continue;
        }
        let end = dot + 1 + length;
        let before = &source[..end];
        let start = before
            .rfind(['(', '<', '"', '\'', '[', '\n', '|', '`'])
            .map_or(0, |at| at + 1);
        // A destination without quotes ends at a space, one in <> may have some.
        let whole = &before[start..];
        let last = whole.rsplit(char::is_whitespace).next().unwrap_or(whole);
        for candidate in [whole, last] {
            for text in [
                candidate.to_owned(),
                crate::store::percent_decode(candidate),
            ] {
                if let Some(path) = resolve(&folder, text.trim()) {
                    found.insert(path.key());
                }
            }
        }
        // Names with parentheses: `![](a (1).png)`.
        if let Some(open) = before.rfind("](") {
            let text = crate::store::percent_decode(&before[open + 2..]);
            if let Some(path) = resolve(&folder, text.trim().trim_start_matches('<')) {
                found.insert(path.key());
            }
        }
    }
    found.into_iter().collect()
}

/// A destination relative to the document's folder, or to the root with `/`.
fn resolve(folder: &RelPath, destination: &str) -> Option<RelPath> {
    if destination.is_empty() || destination.contains("://") || destination.len() > 1000 {
        return None;
    }
    let destination = destination.replace('\\', "/");
    let (mut current, rest) = match destination.strip_prefix('/') {
        Some(rest) => (RelPath::root(), rest),
        None => (folder.clone(), destination.as_str()),
    };
    for part in rest.split('/') {
        current = match part {
            "" | "." => current,
            ".." if current.is_root() => return None,
            ".." => current.parent(),
            name => current.join(name).ok()?,
        };
    }
    (!current.is_root()).then_some(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_is_found_in_every_way_to_write_it() {
        let document = RelPath::parse("Notes/Trip/day.md").unwrap();
        let source = r#"
![a](one.png) ![b](<two words.jpg> "title") ![c](../shared/three%20x.WEBP)
<img src="assets/four.svg" width=10> ![[five.gif]] ![d](/top/six.png)
![e](seven (1).png)

[ref]: eight.mp4
![far](https://example.com/nine.png) ![out](../../../ten.png) ends. A word.pngx
"#;
        let found = media_of(&document, source);
        for expected in [
            "notes/trip/one.png",
            "notes/trip/two words.jpg",
            "notes/shared/three x.webp",
            "notes/trip/assets/four.svg",
            "notes/trip/five.gif",
            "top/six.png",
            "notes/trip/seven (1).png",
            "notes/trip/eight.mp4",
        ] {
            assert!(
                found.iter().any(|key| key == expected),
                "{expected}: {found:?}"
            );
        }
        assert!(
            !found
                .iter()
                .any(|key| key.contains("nine") || key.contains("ten."))
        );
        assert!(!found.iter().any(|key| key.contains("pngx")));
    }

    #[test]
    fn odd_text_does_not_trip_it() {
        for source in [
            ".png",
            "ü.png",
            "((((.png",
            "日本語.png",
            &".png".repeat(50),
        ] {
            media_of(&RelPath::parse("a.md").unwrap(), source);
        }
    }
}
