//! The tags of a document: `tags:` in its front matter and `#words` in its text.

const MAX_TAGS: usize = 64;
const MAX_LENGTH: usize = 60;

/// Sorted, without repeats (the first spelling wins).
pub(crate) fn tags(source: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |raw: &str| {
        let tag = raw
            .trim()
            .trim_matches(['"', '\''])
            .trim_start_matches('#')
            .trim();
        if !tag.is_empty()
            && tag.chars().count() <= MAX_LENGTH
            && found.len() < MAX_TAGS
            && !found
                .iter()
                .any(|known| known.to_lowercase() == tag.to_lowercase())
        {
            found.push(tag.to_owned());
        }
    };
    let source = source.trim_start_matches('\u{feff}');
    let body = front_matter(source, &mut add);
    let mut fence: Option<char> = None;
    for line in body.lines() {
        let start = line.trim_start();
        let mark = start.chars().next().filter(|c| matches!(c, '`' | '~'));
        if mark.is_some_and(|c| start.chars().take_while(|other| *other == c).count() >= 3) {
            if fence.is_none() {
                fence = mark;
            } else if fence == mark {
                fence = None;
            }
            continue;
        }
        if fence.is_none() && line.contains('#') && !line.starts_with("    ") {
            words(line, &mut add);
        }
    }
    found.sort_by_key(|tag| tag.to_lowercase());
    found
}

/// Reads `tags: a, b`, `tags: [a, b]` and a `- a` list; returns what follows.
fn front_matter<'a>(source: &'a str, add: &mut impl FnMut(&str)) -> &'a str {
    let Some(rest) = source
        .strip_prefix("---\n")
        .or_else(|| source.strip_prefix("---\r\n"))
    else {
        return source;
    };
    let mut offset = 0;
    let mut in_list = false;
    let mut pending: Vec<&str> = Vec::new();
    for line in rest.split_inclusive('\n') {
        offset += line.len();
        let text = line.trim_end();
        if matches!(text, "---" | "...") {
            pending.into_iter().for_each(add);
            return &rest[offset..];
        }
        if in_list && let Some(item) = text.trim_start().strip_prefix("- ") {
            pending.push(item);
            continue;
        }
        in_list = false;
        let Some((key, value)) = text.split_once(':') else {
            continue;
        };
        if !matches!(key.to_lowercase().as_str(), "tags" | "tag" | "keywords") {
            continue;
        }
        let value = value.trim();
        in_list = value.is_empty();
        pending.extend(value.trim_matches(['[', ']']).split(','));
    }
    // Never closed: it is not front matter.
    source
}

/// `#travel` or `#work/plans` after a space; not `# Heading`, `#12`, `#fff` or `page#part`.
fn words(line: &str, add: &mut impl FnMut(&str)) {
    let (mut before, mut previous) = (' ', ' ');
    let mut in_code = false;
    for (at, character) in line.char_indices() {
        if character == '`' {
            in_code = !in_code;
        }
        if character == '#'
            && !in_code
            && (previous.is_whitespace() || (previous == '(' && before != ']'))
        {
            let rest = &line[at + 1..];
            let end = rest
                .find(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '_' | '/')))
                .unwrap_or(rest.len());
            let word = rest[..end].trim_end_matches(['/', '-']);
            let colour = matches!(word.len(), 3 | 4 | 6 | 8)
                && word.chars().all(|c| c.is_ascii_hexdigit())
                && word
                    .chars()
                    .any(|c| c.is_ascii_digit() || word.len() == 3 && c == 'f');
            if word.chars().next().is_some_and(char::is_alphabetic) && !colour {
                add(word);
            }
        }
        (before, previous) = (previous, character);
    }
}

#[cfg(test)]
mod tests {
    use super::tags;

    #[test]
    fn reads_every_way_people_write_tags() {
        assert_eq!(
            tags("---\ntags: [One, \"two words\"]\n---\n"),
            ["One", "two words"]
        );
        assert_eq!(
            tags("---\r\ntitle: x\r\ntags:\r\n  - b\r\n  - '#a'\r\nother: z\r\n---\r\n"),
            ["a", "b"]
        );
        assert_eq!(
            tags("---\ntags: a, A, b\n---\nand #b (#c) #work/plans."),
            ["a", "b", "c", "work/plans"]
        );
    }

    #[test]
    fn leaves_headings_numbers_colours_links_and_code_alone() {
        let source = "# Title\n## Two\nIssue #12, #fff, #1a2b3c, a#b, [x](#part) `#code`\n\n```\n#nope\n```\n    #indented\n";
        assert_eq!(tags(source), Vec::<String>::new());
        assert!(tags("---\ntags: a\nnever closed").is_empty());
        assert!(tags("").is_empty());
    }
}
