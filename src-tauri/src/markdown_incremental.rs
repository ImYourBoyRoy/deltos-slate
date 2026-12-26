use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use comrak::Options;
use comrak::html::Anchorizer;
use comrak::nodes::{AstNode, NodeValue};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use url::Url;

use crate::markdown_source_map::{line_starts, node_range};

/// Match the frontend fast-render threshold so large-document typing benefits
/// from block-scoped HTML formatting after the first render.
pub(crate) const INCREMENTAL_RENDER_MIN_BYTES: usize = 48_000;

#[derive(Debug, Clone)]
pub struct BlockRenderCache {
    pub profile: String,
    pub compatibility_target: String,
    pub fragments: Vec<CachedBlockFragment>,
}

#[derive(Debug, Clone)]
pub struct CachedBlockFragment {
    pub content_hash: String,
    pub source_byte_start: usize,
    pub source_byte_end: usize,
    pub html: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderStrategy {
    Full,
    BlockCold,
    Incremental,
}

impl RenderStrategy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::BlockCold => "block-cold",
            Self::Incremental => "incremental",
        }
    }
}

struct TopLevelBlock<'a> {
    node: &'a AstNode<'a>,
    start: usize,
    end: usize,
}

pub(crate) fn markdown_sanitizer() -> ammonia::Builder<'static> {
    let mut sanitizer = ammonia::Builder::default();
    sanitizer.add_tags([
        "details", "summary", "ins", "sub", "sup", "video", "source", "iframe", "picture",
    ]);
    sanitizer.add_tag_attributes("details", ["open"]);
    sanitizer.add_tag_attributes("img", ["width", "height", "align"]);
    sanitizer.add_tag_attributes(
        "video",
        [
            "controls",
            "preload",
            "playsinline",
            "poster",
            "width",
            "height",
            "src",
        ],
    );
    // `<picture>` is how READMEs offer a dark and a light image. The preview
    // picks one source and loads it through the native asset policy.
    sanitizer.add_tag_attributes("source", ["src", "type", "srcset", "media"]);
    sanitizer.add_tag_attributes("code", ["class"]);
    // Task-list checkboxes, and nothing else an <input> can be: the filter
    // below keeps only `type="checkbox"`, `sanitize_fragment` drops the rest,
    // and `disabled` is always written so a document cannot ship a live control.
    sanitizer.add_tags(["input"]);
    sanitizer.add_tag_attributes("input", ["type", "checked"]);
    sanitizer.set_tag_attribute_value("input", "disabled", "");
    // Provider embeds are enforced by Ammonia itself while it walks the parsed
    // DOM, not by scanning the raw markup. Every iframe attribute is judged on
    // its parsed name and value, so tricks such as `data-src=`, duplicate
    // attributes, odd quoting, or `>` inside a value cannot sneak a frame
    // through.
    sanitizer.attribute_filter(|element, attribute, value| {
        if element == "code" && attribute == "class" {
            return code_language_class(value).map(Cow::Borrowed);
        }
        if element == "input" {
            return match attribute {
                "type" => value
                    .eq_ignore_ascii_case("checkbox")
                    .then_some(Cow::Borrowed("checkbox")),
                "checked" | "disabled" => Some(Cow::Borrowed("")),
                _ => None,
            };
        }
        if element != "iframe" {
            return Some(Cow::Borrowed(value));
        }
        match attribute {
            "src" => approved_embed_url(value).map(Cow::Owned),
            "allow" => constrained_iframe_allow(value).map(Cow::Owned),
            _ => Some(Cow::Borrowed(value)),
        }
    });
    sanitizer.set_tag_attribute_value("iframe", "sandbox", IFRAME_SANDBOX);
    sanitizer.add_tag_attributes(
        "iframe",
        [
            "src",
            "title",
            "width",
            "height",
            "loading",
            "allow",
            "allowfullscreen",
            "referrerpolicy",
        ],
    );
    // GitHub README badge rows rely on <p align="center">. Ammonia allows
    // align on several tags by default but not on p; restore it explicitly.
    sanitizer.add_tag_attributes("p", ["align"]);
    sanitizer
        .add_generic_attributes(["data-sourcepos", "data-math-style"])
        .add_allowed_classes(
            "div",
            [
                "markdown-alert",
                "markdown-alert-note",
                "markdown-alert-tip",
                "markdown-alert-important",
                "markdown-alert-warning",
                "markdown-alert-caution",
            ],
        )
        .add_allowed_classes("p", ["markdown-alert-title"]);
    sanitizer
}

/// The fence language is the only class a code element may carry.
fn code_language_class(value: &str) -> Option<&str> {
    value.split_ascii_whitespace().find(|class| {
        class.strip_prefix("language-").is_some_and(|language| {
            (1..=40).contains(&language.len())
                && language.chars().all(|ch| {
                    ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '+' | '#' | '.')
                })
        })
    })
}

/// A top-level `key: value` line of YAML front matter.
pub(crate) fn front_matter_entry(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let key = key.trim_matches(['"', '\'']);
    (!key.is_empty()
        && !key.starts_with([' ', '\t', '-', '{', '['])
        && key
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-' | '.' | ' ' | '@' | '$'))
        && (value.is_empty() || value.starts_with([' ', '\t'])))
    .then(|| (key, value.trim()))
}

/// Front matter the way GitHub shows it: one column per top-level key. Nested
/// values are joined as text; this is a view, the YAML itself stays in Source.
fn front_matter_table(raw: &str, position: comrak::nodes::Sourcepos) -> String {
    let mut entries: Vec<(&str, Vec<&str>)> = Vec::new();
    for line in raw.lines().map(str::trim_end) {
        if line == "---" || line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = front_matter_entry(line) {
            let value = value.trim_matches(['"', '\'']);
            let block = matches!(value, "" | "|" | ">" | "|-" | ">-");
            entries.push((key, if block { vec![] } else { vec![value] }));
        } else if let Some((_, values)) = entries.last_mut() {
            let item = line.trim_start();
            values.push(
                item.strip_prefix("- ")
                    .unwrap_or(item)
                    .trim_matches(['"', '\'']),
            );
        }
    }
    if entries.is_empty() {
        return String::new();
    }
    let mut head = String::new();
    let mut body = String::new();
    for (key, values) in &entries {
        head.push_str(&format!(
            "<th scope=\"col\">{}</th>",
            escaped_html_text(key)
        ));
        body.push_str(&format!(
            "<td>{}</td>",
            escaped_html_text(&values.join(", "))
        ));
    }
    format!(
        "<table class=\"front-matter\" data-sourcepos=\"{position}\" aria-label=\"Front matter\"><thead><tr>{head}</tr></thead><tbody><tr>{body}</tr></tbody></table>\n"
    )
}

/// Sandbox applied to every surviving iframe. Provider players need script
/// execution and their own origin; they get no top-navigation, form, modal,
/// or pointer-lock rights.
const IFRAME_SANDBOX: &str = "allow-scripts allow-same-origin allow-presentation allow-popups";

/// Permissions-policy features a provider embed may request.
const ALLOWED_IFRAME_FEATURES: &[&str] = &[
    "accelerometer",
    "autoplay",
    "clipboard-write",
    "encrypted-media",
    "fullscreen",
    "gyroscope",
    "picture-in-picture",
    "web-share",
];

/// Returns the normalised URL when it is an approved provider embed. The
/// normalised form is what gets emitted, so the value that was checked is the
/// value the browser sees.
fn approved_embed_url(value: &str) -> Option<String> {
    let url = Url::parse(value.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let path = url.path();
    let approved = (matches!(
        host.as_str(),
        "www.youtube-nocookie.com" | "www.youtube.com"
    ) && path.starts_with("/embed/"))
        || (host == "player.vimeo.com" && path.starts_with("/video/"))
        || (matches!(host.as_str(), "drive.google.com" | "www.drive.google.com")
            && path.starts_with("/file/")
            && path.ends_with("/preview"));
    approved.then(|| url.to_string())
}

/// Keep only plain, allow-listed feature names from an iframe `allow`
/// attribute; origins and unknown features are dropped.
fn constrained_iframe_allow(value: &str) -> Option<String> {
    let kept = value
        .split(';')
        .map(|directive| directive.trim().to_ascii_lowercase())
        .filter(|directive| ALLOWED_IFRAME_FEATURES.contains(&directive.as_str()))
        .collect::<Vec<_>>();
    (!kept.is_empty()).then(|| kept.join("; "))
}

/// Sanitize, then drop every iframe that lost its `src` to the filter and
/// every input that is not a checkbox.
fn sanitize_fragment(sanitizer: &ammonia::Builder<'static>, raw: &str) -> String {
    drop_other_inputs(drop_srcless_iframes(&sanitizer.clean(raw).to_string()))
}

/// The filter leaves an `<input>` only constant attribute values, so the first
/// `>` always ends the tag.
fn drop_other_inputs(clean: String) -> String {
    if !clean.contains("<input") {
        return clean;
    }
    let mut output = String::with_capacity(clean.len());
    let mut rest = clean.as_str();
    while let Some(start) = rest.find("<input") {
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end) = rest.find('>') else {
            return output;
        };
        let tag = &rest[..=end];
        if tag.contains(" type=\"checkbox\"") {
            output.push_str(tag);
        }
        rest = &rest[end + 1..];
    }
    output.push_str(rest);
    output
}

/// Post-process Ammonia's canonical serialisation: every attribute is written
/// as ` name="value"` with `"` escaped, text is escaped, and tag names are
/// lowercase. That makes a literal `<iframe` in the output always a real tag,
/// so a small exact scan is safe here (unlike on untrusted raw input). Frames
/// without an approved `src` are removed with their content; approved frames
/// are re-emitted with empty content.
fn drop_srcless_iframes(clean: &str) -> String {
    let mut output = String::with_capacity(clean.len());
    let mut cursor = 0;
    while let Some(relative) = clean[cursor..].find("<iframe") {
        let start = cursor + relative;
        let after_name = start + "<iframe".len();
        output.push_str(&clean[cursor..start]);
        if !matches!(clean.as_bytes().get(after_name), Some(b' ' | b'>')) {
            output.push_str("<iframe");
            cursor = after_name;
            continue;
        }
        let Some((tag_end, has_src)) = scan_canonical_tag(clean, after_name) else {
            // Malformed: drop the rest rather than guess where the tag ends.
            return output;
        };
        let content_start = tag_end + 1;
        let close = clean[content_start..]
            .find("</iframe>")
            .map(|index| content_start + index + "</iframe>".len());
        if has_src {
            output.push_str(&clean[start..=tag_end]);
            output.push_str("</iframe>");
        }
        match close {
            Some(end) => cursor = end,
            None => return output,
        }
    }
    output.push_str(&clean[cursor..]);
    output
}

/// Walk ` name="value"` pairs from `position` (just after the tag name) and
/// return the index of the closing `>` plus whether a `src` attribute exists.
fn scan_canonical_tag(markup: &str, mut position: usize) -> Option<(usize, bool)> {
    let bytes = markup.as_bytes();
    let mut has_src = false;
    loop {
        match bytes.get(position)? {
            b'>' => return Some((position, has_src)),
            b' ' => position += 1,
            _ => {
                let name_start = position;
                while !matches!(bytes.get(position)?, b'=' | b' ' | b'>') {
                    position += 1;
                }
                if &markup[name_start..position] == "src" {
                    has_src = true;
                }
                if bytes[position] == b'=' {
                    position += 1;
                    if *bytes.get(position)? != b'"' {
                        return None;
                    }
                    position += 1;
                    while *bytes.get(position)? != b'"' {
                        position += 1;
                    }
                    position += 1;
                }
            }
        }
    }
}

pub(crate) fn block_content_hash(
    profile: &str,
    compatibility_target: &str,
    source_slice: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(profile.as_bytes());
    hasher.update(b"\0");
    hasher.update(compatibility_target.as_bytes());
    hasher.update(b"\0");
    hasher.update(source_slice.as_bytes());
    format!("sha256:{}", BASE64.encode(hasher.finalize()))
}

fn collect_top_level_blocks<'a>(
    source: &str,
    root: &'a AstNode<'a>,
    line_starts: &[usize],
) -> Vec<TopLevelBlock<'a>> {
    let mut blocks = Vec::new();
    for child in root.children() {
        let (value, sourcepos) = {
            let ast = child.data.borrow();
            (ast.value.clone(), ast.sourcepos)
        };
        if matches!(value, NodeValue::Document) {
            continue;
        }
        let Some((start, end)) = node_range(source, line_starts, child, &value, sourcepos) else {
            continue;
        };
        blocks.push(TopLevelBlock {
            node: child,
            start,
            end,
        });
    }
    blocks
}

const HTML_VOID_TAGS: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track",
];

fn html_tag_end(value: &str, start: usize) -> Option<usize> {
    let mut quote = None;
    for (offset, character) in value[start + 1..].char_indices() {
        match quote {
            Some(delimiter) if character == delimiter => quote = None,
            Some(_) => {}
            None if character == '\'' || character == '"' => quote = Some(character),
            None if character == '>' => return Some(start + 1 + offset),
            None => {}
        }
    }
    None
}

/// Return whether a raw HTML block is self-contained in its AST literal.
///
/// Comrak can represent an opening container such as `<details>` and its
/// closing tag as separate HTML blocks around Markdown children. Formatting
/// those nodes independently would move the children outside the container,
/// so only blocks whose tag stack closes inside the same literal may use the
/// incremental renderer. Malformed HTML conservatively falls back to the full
/// document renderer.
fn html_block_is_self_contained(literal: &str) -> bool {
    let mut stack = Vec::new();
    let mut cursor = 0;
    while let Some(relative_start) = literal[cursor..].find('<') {
        let start = cursor + relative_start;
        let Some(end) = html_tag_end(literal, start) else {
            return false;
        };
        let markup = &literal[start..=end];
        cursor = end + 1;
        if markup.starts_with("<!--") {
            if !markup.ends_with("-->") {
                return false;
            }
            continue;
        }
        if markup.starts_with("<!") || markup.starts_with("<?") {
            continue;
        }
        let bytes = markup.as_bytes();
        let mut index = 1;
        let closing = bytes.get(index) == Some(&b'/');
        if closing {
            index += 1;
        }
        while bytes.get(index).is_some_and(u8::is_ascii_whitespace) {
            index += 1;
        }
        let name_start = index;
        while bytes
            .get(index)
            .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b':' || *byte == b'-')
        {
            index += 1;
        }
        if index == name_start {
            return false;
        }
        let name = markup[name_start..index].to_ascii_lowercase();
        if closing {
            if stack.pop().as_deref() != Some(name.as_str()) {
                return false;
            }
            continue;
        }
        let self_closing = markup[..markup.len() - 1].trim_end().ends_with('/');
        if !self_closing && !HTML_VOID_TAGS.contains(&name.as_str()) {
            stack.push(name);
        }
    }
    stack.is_empty()
}

fn document_supports_block_rendering<'a>(root: &'a AstNode<'a>) -> bool {
    // A top-level raw HTML block is an opaque, self-contained fragment: Comrak
    // emits it without consulting sibling Markdown nodes, so formatting and
    // sanitizing that block independently preserves the full-document output.
    // Inline raw HTML remains document-scoped because it can change the
    // surrounding paragraph's structure. Footnotes also retain their global
    // numbering/definition context and must use the full renderer.
    for node in root.descendants() {
        let value = node.data.borrow().value.clone();
        match value {
            NodeValue::FootnoteReference(_)
            | NodeValue::FootnoteDefinition(_)
            | NodeValue::HtmlInline(_) => return false,
            NodeValue::HtmlBlock(block) if !html_block_is_self_contained(&block.literal) => {
                return false;
            }
            _ => {}
        }
    }
    true
}

fn format_and_sanitize_block<'a>(
    node: &'a AstNode<'a>,
    options: &Options,
    sanitizer: &mut ammonia::Builder<'static>,
) -> String {
    let data = node.data.borrow();
    if let NodeValue::FrontMatter(raw) = &data.value {
        return front_matter_table(raw, data.sourcepos);
    }
    drop(data);
    let mut raw = String::new();
    comrak::format_html(node, options, &mut raw).expect("writing to String cannot fail");
    sanitize_fragment(sanitizer, &raw)
}

fn escaped_html_text(value: &str) -> String {
    let mut escaped = String::new();
    comrak::html::escape(&mut escaped, value).expect("writing to String cannot fail");
    escaped
}

/// Format one heading with the document-wide anchorizer while keeping the
/// existing block cache boundary. Comrak's normal formatter owns an
/// anchorizer inside its document context, so formatting each top-level block
/// independently would otherwise reset duplicate-heading suffixes. Rendering
/// the fragment without IDs and adding the exact Comrak anchor markup here
/// preserves full-document output while allowing non-heading blocks to reuse
/// their cached HTML.
fn format_and_sanitize_heading_block<'a>(
    node: &'a AstNode<'a>,
    options: &Options,
    sanitizer: &mut ammonia::Builder<'static>,
    anchorizer: &mut Anchorizer,
) -> String {
    let heading_text = node.collect_text();
    let id = anchorizer.anchorize(&heading_text);
    let prefix = options
        .extension
        .header_id_prefix
        .as_deref()
        .unwrap_or_default();
    let href_prefix = if options.extension.header_id_prefix_in_href {
        prefix
    } else {
        ""
    };

    let mut fragment_options = options.clone();
    fragment_options.extension.header_id_prefix = None;
    let mut raw = String::new();
    comrak::format_html(node, &fragment_options, &mut raw).expect("writing to String cannot fail");
    let Some(tag_start) = raw.find("<h") else {
        return sanitize_fragment(sanitizer, &raw);
    };
    let Some(level) = raw.as_bytes().get(tag_start + 2).copied() else {
        return sanitize_fragment(sanitizer, &raw);
    };
    if !(b'1'..=b'6').contains(&level) {
        return sanitize_fragment(sanitizer, &raw);
    }
    let opening_attributes = format!(" id=\"{}{}\"", prefix, id,);
    raw.insert_str(tag_start + 3, &opening_attributes);

    let level = level as char;
    let closing = format!("</h{level}>");
    let Some(closing_start) = raw.rfind(&closing) else {
        return sanitize_fragment(sanitizer, &raw);
    };
    let escaped_text = escaped_html_text(&heading_text);
    let anchor = format!(
        "<a href=\"#{href_prefix}{id}\" aria-label=\"Link to heading '{escaped_text}'\" data-heading-content=\"{escaped_text}\" class=\"anchor\"></a>",
    );
    raw.insert_str(closing_start, &anchor);
    sanitize_fragment(sanitizer, &raw)
}

fn full_document_html<'a>(
    root: &'a AstNode<'a>,
    options: &Options,
    profile: &str,
    compatibility_target: &str,
) -> (String, BlockRenderCache, RenderStrategy) {
    let mut raw_html = String::new();
    comrak::format_html(root, options, &mut raw_html).expect("writing to String cannot fail");
    let sanitizer = markdown_sanitizer();
    let mut html = sanitize_fragment(&sanitizer, &raw_html);
    if let Some(node) = root.first_child() {
        let data = node.data.borrow();
        if let NodeValue::FrontMatter(raw) = &data.value {
            html.insert_str(0, &front_matter_table(raw, data.sourcepos));
        }
    }
    (
        html,
        BlockRenderCache {
            profile: profile.to_owned(),
            compatibility_target: compatibility_target.to_owned(),
            fragments: Vec::new(),
        },
        RenderStrategy::Full,
    )
}

pub(crate) fn assemble_html<'a>(
    source: &str,
    root: &'a AstNode<'a>,
    options: &Options,
    cache: Option<&BlockRenderCache>,
    profile: &str,
    compatibility_target: &str,
) -> (String, BlockRenderCache, RenderStrategy) {
    // The first open is on the critical path. A single full-document format
    // and sanitize is materially cheaper than formatting and sanitizing every
    // top-level block just to populate a cache that has no prior fragments.
    // Once a render cache exists, the block path is used for edits and can
    // reuse unchanged fragments. This preserves correctness while moving the
    // cache warm-up cost out of startup/open.
    if source.len() < INCREMENTAL_RENDER_MIN_BYTES
        || !document_supports_block_rendering(root)
        || cache.is_none()
    {
        return full_document_html(root, options, profile, compatibility_target);
    }

    let source_line_starts = line_starts(source);
    let blocks = collect_top_level_blocks(source, root, &source_line_starts);
    if blocks.is_empty() {
        return full_document_html(root, options, profile, compatibility_target);
    }

    let hashes: Vec<String> = blocks
        .iter()
        .map(|block| {
            // Include resolved AST values (notably reference-link destinations)
            // and every node's coordinates, including same-byte-length edits
            // that move line boundaries. Source text alone is not a render key.
            let mut signature = source[block.start..block.end].to_owned();
            for node in block.node.descendants() {
                use std::fmt::Write;
                let ast = node.data.borrow();
                write!(&mut signature, "\0{:?}:{:?}", ast.sourcepos, ast.value)
                    .expect("writing to String cannot fail");
            }
            block_content_hash(profile, compatibility_target, &signature)
        })
        .collect();

    let prior = cache.filter(|cached| {
        cached.profile == profile
            && cached.compatibility_target == compatibility_target
            && cached.fragments.len() == hashes.len()
    });

    let mut sanitizer = markdown_sanitizer();
    let mut anchorizer = Anchorizer::new();
    let mut html = String::new();
    let mut fragments = Vec::with_capacity(blocks.len());
    let mut reused_any = false;

    for (index, block) in blocks.iter().enumerate() {
        let hash = &hashes[index];
        let is_heading = options.extension.header_id_prefix.is_some()
            && matches!(block.node.data.borrow().value, NodeValue::Heading(_));
        let fragment_html = if is_heading {
            // Heading IDs and duplicate suffixes depend on all prior headings,
            // so regenerate only this small fragment against the shared
            // document anchorizer instead of reusing stale cached IDs.
            format_and_sanitize_heading_block(block.node, options, &mut sanitizer, &mut anchorizer)
        } else if let Some(cached_store) = prior {
            let cached = &cached_store.fragments[index];
            if cached.content_hash == *hash {
                reused_any = true;
                cached.html.clone()
            } else {
                format_and_sanitize_block(block.node, options, &mut sanitizer)
            }
        } else {
            format_and_sanitize_block(block.node, options, &mut sanitizer)
        };
        fragments.push(CachedBlockFragment {
            content_hash: hash.clone(),
            source_byte_start: block.start,
            source_byte_end: block.end,
            html: fragment_html.clone(),
        });
        html.push_str(&fragment_html);
    }

    let strategy = if prior.is_some() && reused_any {
        RenderStrategy::Incremental
    } else {
        RenderStrategy::BlockCold
    };

    (
        html,
        BlockRenderCache {
            profile: profile.to_owned(),
            compatibility_target: compatibility_target.to_owned(),
            fragments,
        },
        strategy,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use comrak::{Arena, parse_document};

    fn large_fixture_source() -> String {
        let mut source = String::from("# Incremental render fixture\n\n");
        while source.len() < INCREMENTAL_RENDER_MIN_BYTES + 512 {
            source.push_str("Paragraph block with **bold** and `code` for cache coverage.\n\n");
            source.push_str("- list item one\n- list item two\n\n");
            source.push_str("> blockquote line\n\n");
        }
        source
    }

    macro_rules! github_options {
        () => {{
            let mut options = Options::default();
            options.extension.table = true;
            options.extension.strikethrough = true;
            options.extension.tasklist = true;
            options.extension.autolink = true;
            options.extension.math_dollars = true;
            options.extension.math_code = true;
            options.extension.footnotes = true;
            options.extension.alerts = true;
            options.render.r#unsafe = true;
            options.render.sourcepos = true;
            options
        }};
    }

    #[test]
    fn block_assembly_matches_full_document_html() {
        let source = large_fixture_source();
        let arena = Arena::new();
        let options = github_options!();
        let root = parse_document(&arena, &source, &options);
        let (_, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (block_html, _, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::BlockCold);
        let (full_html, _, _) = full_document_html(root, &options, "github", "githubReadme");
        assert_eq!(block_html, full_html);
    }

    #[test]
    fn warmed_edits_match_full_render() {
        let original = format!(
            "First paragraph.\n\n[Reference][target]\n\n{}\n[target]: https://example.com/old\n",
            large_fixture_source()
        );
        let options = github_options!();
        let arena = Arena::new();
        let root = parse_document(&arena, &original, &options);
        let (_, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (_, cache, _) = assemble_html(
            &original,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        for edited in [
            original.replacen("First paragraph.", "First\nparagraph.", 1),
            original.replacen("First paragraph.", "First longer paragraph.\n", 1),
            original.replace("https://example.com/old", "https://example.com/new"),
        ] {
            let arena = Arena::new();
            let root = parse_document(&arena, &edited, &options);
            let (actual, _, _) = assemble_html(
                &edited,
                root,
                &options,
                Some(&cache),
                "github",
                "githubReadme",
            );
            let (expected, _, _) = full_document_html(root, &options, "github", "githubReadme");
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn document_scoped_html_still_uses_full_render() {
        let mut options = github_options!();
        options.extension.header_id_prefix = Some(String::new());
        let source = format!("<details>\n\n{}\n</details>\n", large_fixture_source());
        let arena = Arena::new();
        let root = parse_document(&arena, &source, &options);
        let (expected, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (actual, _, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::Full);
        assert_eq!(actual, expected);
    }

    #[test]
    fn inline_html_still_uses_full_document_render() {
        let source = format!(
            "Paragraph with <span>inline HTML</span>.\n\n{}",
            large_fixture_source()
        );
        let arena = Arena::new();
        let options = github_options!();
        let root = parse_document(&arena, &source, &options);
        let (_, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (actual, _, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::Full);
        let (expected, _, _) = full_document_html(root, &options, "github", "githubReadme");
        assert_eq!(actual, expected);
    }

    #[test]
    fn self_contained_html_block_uses_incremental_rendering() {
        let mut options = github_options!();
        options.extension.header_id_prefix = Some(String::new());
        let source = format!(
            "<p align=\"center\"><a href=\"https://example.com\"><img src=\"badge.png\" alt=\"Badge\" /></a></p>\n\n{}",
            large_fixture_source()
        );
        let arena = Arena::new();
        let root = parse_document(&arena, &source, &options);
        let (expected, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (actual, _, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::BlockCold);
        assert_eq!(actual, expected);
    }

    #[test]
    fn incremental_heading_fragments_preserve_document_anchor_ids() {
        let mut options = github_options!();
        options.extension.header_id_prefix = Some(String::new());
        let source = format!("# Duplicate\n\n# Duplicate\n\n{}", large_fixture_source());
        let arena = Arena::new();
        let root = parse_document(&arena, &source, &options);
        let (expected, seed, _) = full_document_html(root, &options, "github", "githubReadme");
        let (actual, cache, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&seed),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::BlockCold);
        assert_eq!(actual, expected);

        let edited = source.replace("Paragraph block", "Edited paragraph block");
        let arena = Arena::new();
        let root = parse_document(&arena, &edited, &options);
        let (actual, _, strategy) = assemble_html(
            &edited,
            root,
            &options,
            Some(&cache),
            "github",
            "githubReadme",
        );
        let (expected, _, _) = full_document_html(root, &options, "github", "githubReadme");
        assert_eq!(strategy, RenderStrategy::Incremental);
        assert_eq!(actual, expected);
    }

    #[test]
    fn single_block_edit_reuses_cached_fragments() {
        let mut source = large_fixture_source();
        let arena = Arena::new();
        let options = github_options!();

        let root = parse_document(&arena, &source, &options);
        let empty_cache = BlockRenderCache {
            profile: "github".to_owned(),
            compatibility_target: "githubReadme".to_owned(),
            fragments: Vec::new(),
        };
        let (_, cache, strategy) = assemble_html(
            &source,
            root,
            &options,
            Some(&empty_cache),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy, RenderStrategy::BlockCold);

        source.replace_range(0..1, "X");
        let arena2 = Arena::new();
        let root2 = parse_document(&arena2, &source, &options);
        let (_, cache2, strategy2) = assemble_html(
            &source,
            root2,
            &options,
            Some(&cache),
            "github",
            "githubReadme",
        );
        assert_eq!(strategy2, RenderStrategy::Incremental);
        assert_eq!(cache.fragments.len(), cache2.fragments.len());
        let changed = cache
            .fragments
            .iter()
            .zip(cache2.fragments.iter())
            .filter(|(left, right)| left.content_hash != right.content_hash)
            .count();
        assert_eq!(changed, 1, "expected exactly one reformatted block");
    }

    #[test]
    fn footnotes_force_full_document_render() {
        let mut source = large_fixture_source();
        source.push_str("\nFootnote reference [^1].\n\n[^1]: footnote body\n");
        let arena = Arena::new();
        let options = github_options!();
        let root = parse_document(&arena, &source, &options);
        let (_, cache, strategy) =
            assemble_html(&source, root, &options, None, "github", "githubReadme");
        assert_eq!(strategy, RenderStrategy::Full);
        assert!(cache.fragments.is_empty());
    }

    #[test]
    fn task_checkboxes_survive_and_no_other_input_does() {
        let html = crate::markdown::render("- [ ] Open\n- [x] Done\n", "github").html;
        assert_eq!(
            html.matches("<input type=\"checkbox\"").count(),
            2,
            "{html}"
        );
        assert_eq!(html.matches("checked=\"\"").count(), 1, "{html}");
        assert_eq!(html.matches("disabled=\"\"").count(), 2, "{html}");

        let hostile = crate::markdown::render(
            "<input type=\"text\" name=\"card\">\n\n<input>\n\n<input type=\"CHECKBOX\" title=\"a>b\" onclick=\"x()\" autofocus formaction=\"https://e.test\">\n\n![<input type=text>](a.png)\n",
            "github",
        )
        .html;
        assert_eq!(hostile.matches("<input").count(), 1, "{hostile}");
        assert!(hostile.contains("type=\"checkbox\""), "{hostile}");
        for banned in [
            "type=\"text\"",
            "card",
            "onclick",
            "autofocus",
            "formaction",
            "title=",
        ] {
            assert!(!hostile.contains(banned), "{banned}: {hostile}");
        }
        assert!(hostile.contains("<img"), "{hostile}");
    }
}
