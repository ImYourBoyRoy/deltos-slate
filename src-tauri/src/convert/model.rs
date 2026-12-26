//! What every reader produces, and the one place that writes it as Markdown.

use super::text;
use std::collections::{BTreeMap, HashMap};

/// Formatting of a piece of text. Everything Markdown cannot say is not here.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Style {
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub code: bool,
    pub sup: bool,
    pub sub: bool,
    pub link: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    Text(String),
    Break,
    /// Index into [`Images`].
    Image {
        index: usize,
        alt: String,
    },
    /// Index into [`Document::footnotes`].
    Footnote(usize),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Span {
    pub content: Content,
    pub style: Style,
}

impl Span {
    pub fn text(text: impl Into<String>, style: &Style) -> Self {
        Self {
            content: Content::Text(text.into()),
            style: style.clone(),
        }
    }

    pub fn plain(text: impl Into<String>) -> Self {
        Self::text(text, &Style::default())
    }

    pub fn line_break() -> Self {
        Self {
            content: Content::Break,
            style: Style::default(),
        }
    }
}

pub type Spans = Vec<Span>;
/// The lines of one table cell.
pub type Cell = Vec<Spans>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Marker {
    Bullet,
    Number(u32),
    Task(bool),
}

#[derive(Clone, Debug)]
pub enum Block {
    Heading(u8, Spans),
    Paragraph(Spans),
    Item {
        level: u8,
        marker: Marker,
        spans: Spans,
    },
    Quote(Spans),
    Code(String),
    Table(Vec<Vec<Cell>>),
}

pub struct Asset {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Pictures found so far. The same picture used twice is stored once.
pub struct Images {
    pub items: Vec<Asset>,
    known: HashMap<String, Option<usize>>,
    prefix: String,
}

pub const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_IMAGES: usize = 2000;

impl Images {
    pub fn new(title: &str) -> Self {
        Self {
            items: Vec::new(),
            known: HashMap::new(),
            prefix: text::slug(title),
        }
    }

    /// The picture stored under `source`, read by `load` the first time.
    pub fn add(
        &mut self,
        source: &str,
        losses: &mut Losses,
        load: impl FnOnce() -> Option<Vec<u8>>,
    ) -> Option<usize> {
        if let Some(known) = self.known.get(source) {
            return *known;
        }
        let index = load()
            .and_then(|bytes| Some((image_extension(&bytes)?, bytes)))
            .filter(|_| self.items.len() < MAX_IMAGES)
            .map(|(extension, bytes)| {
                self.items.push(Asset {
                    name: format!("{}-{}.{extension}", self.prefix, self.items.len() + 1),
                    bytes,
                });
                self.items.len() - 1
            });
        if index.is_none() {
            losses.add(Loss::Picture);
        }
        self.known.insert(source.to_owned(), index);
        index
    }
}

/// File extension of a picture, from its content. Formats a web page cannot show, and
/// SVG, which can hold more than a picture, are not accepted.
pub fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else if bytes.starts_with(b"BM") {
        Some("bmp")
    } else {
        None
    }
}

/// Something the Markdown does not have. Each kind is reported once.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Loss {
    Picture,
    Drawing,
    Video,
    Embedded,
    Equation,
    MergedCells,
    NestedTable,
    Comments,
    Changes,
    HeaderFooter,
    Contents,
    InternalLink,
    HiddenSlide,
    HiddenSheet,
    SheetPictures,
    OldFormats,
    Damaged,
}

#[derive(Default)]
pub struct Losses {
    counts: BTreeMap<Loss, usize>,
    pub other: Vec<String>,
}

impl Losses {
    pub fn add(&mut self, loss: Loss) {
        *self.counts.entry(loss).or_default() += 1;
    }

    pub fn into_notes(self) -> Vec<String> {
        let mut notes: Vec<String> = self
            .counts
            .into_iter()
            .map(|(loss, count)| {
                let some = |one: &str, many: &str| {
                    if count == 1 {
                        format!("One {one}")
                    } else {
                        format!("{count} {many}")
                    }
                };
                match loss {
                    Loss::Picture => some("picture is in a format that cannot be shown here and was left out.", "pictures are in a format that cannot be shown here and were left out."),
                    Loss::Drawing => some("chart or drawing was left out.", "charts or drawings were left out."),
                    Loss::Video => some("video or sound was left out.", "videos or sounds were left out."),
                    Loss::Embedded => some("file embedded in the document was left out.", "files embedded in the document were left out."),
                    Loss::Equation => some("formula was kept as plain text.", "formulas were kept as plain text."),
                    Loss::MergedCells => "Merged table cells were split: the text is in the first one and the others are empty.".into(),
                    Loss::NestedTable => "A table inside a table was turned into lines of text.".into(),
                    Loss::Comments => "Comments were left out.".into(),
                    Loss::Changes => "The document has tracked changes. They are shown as if accepted.".into(),
                    Loss::HeaderFooter => "Page headers and footers were left out.".into(),
                    Loss::Contents => "The table of contents was left out. The outline shows the headings.".into(),
                    Loss::InternalLink => "Links to other places in the same document became plain text.".into(),
                    Loss::HiddenSlide => some("hidden slide was left out.", "hidden slides were left out."),
                    Loss::HiddenSheet => some("hidden sheet was left out.", "hidden sheets were left out."),
                    Loss::SheetPictures => "Pictures and charts in the spreadsheet were left out.".into(),
                    Loss::OldFormats => "Old .xls files do not say how numbers are shown, so percent and currency signs may be missing.".into(),
                    Loss::Damaged => "Part of the file is damaged and could not be read.".into(),
                }
            })
            .collect();
        notes.extend(self.other);
        notes
    }
}

pub struct Document {
    pub blocks: Vec<Block>,
    pub footnotes: Vec<Vec<Block>>,
    pub images: Images,
    pub losses: Losses,
}

impl Document {
    pub fn new(title: &str) -> Self {
        Self {
            blocks: Vec::new(),
            footnotes: Vec::new(),
            images: Images::new(title),
            losses: Losses::default(),
        }
    }

    pub fn markdown(&self) -> String {
        let writer = Writer {
            images: &self.images,
        };
        let mut out = writer.blocks(&self.blocks);
        for (index, blocks) in self.footnotes.iter().enumerate() {
            let body = writer.blocks(blocks);
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&format!(
                "[^{}]: {}",
                index + 1,
                indent(body.trim(), "    ")
            ));
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out
    }
}

/// A web address that may become a link, made safe for a Markdown destination.
pub fn link_target(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let lower = raw.to_ascii_lowercase();
    if !["https://", "http://", "mailto:", "tel:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme) && raw.len() > scheme.len())
    {
        return None;
    }
    let mut target = String::with_capacity(raw.len());
    for character in raw.chars() {
        match character {
            character if character.is_control() => {}
            ' ' | '(' | ')' | '<' | '>' | '|' | '\\' | '"' | '`' => {
                target.push_str(&format!("%{:02X}", u32::from(character)));
            }
            character => target.push(character),
        }
    }
    Some(target)
}

/// Whether nothing would be visible.
pub fn is_blank(spans: &[Span]) -> bool {
    spans.iter().all(|span| match &span.content {
        Content::Text(text) => text.trim().is_empty(),
        Content::Break => true,
        _ => false,
    })
}

/// The bare text of a paragraph.
pub fn plain(spans: &[Span]) -> String {
    spans
        .iter()
        .map(|span| match &span.content {
            Content::Text(text) => text.as_str(),
            Content::Break => " ",
            _ => "",
        })
        .collect()
}

/// Reduce blocks to the lines a table cell can hold.
pub fn cell_of(blocks: Vec<Block>, losses: &mut Losses) -> Cell {
    let mut lines = Vec::new();
    for block in blocks {
        match block {
            Block::Heading(_, spans) | Block::Paragraph(spans) | Block::Quote(spans) => {
                lines.push(spans);
            }
            Block::Item {
                level,
                marker,
                spans,
            } => {
                let marker = match marker {
                    Marker::Bullet => "• ".to_owned(),
                    Marker::Number(number) => format!("{number}. "),
                    Marker::Task(true) => "☑ ".to_owned(),
                    Marker::Task(false) => "☐ ".to_owned(),
                };
                let gap = "\u{a0}\u{a0}".repeat(usize::from(level));
                let mut line = vec![Span::plain(gap + &marker)];
                line.extend(spans);
                lines.push(line);
            }
            Block::Code(code) => {
                let style = Style {
                    code: true,
                    ..Style::default()
                };
                lines.extend(code.lines().map(|line| vec![Span::text(line, &style)]));
            }
            Block::Table(rows) => {
                losses.add(Loss::NestedTable);
                for row in rows {
                    let mut line = Vec::new();
                    for cell in row {
                        for spans in cell.into_iter().filter(|spans| !is_blank(spans)) {
                            if !line.is_empty() {
                                line.push(Span::plain(" – "));
                            }
                            line.extend(spans);
                        }
                    }
                    lines.push(line);
                }
            }
        }
    }
    lines.retain(|line| !is_blank(line));
    lines
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Place {
    Block,
    Heading,
    Cell,
}

/// A list that later items may continue or nest in.
struct OpenList {
    level: u8,
    /// Where the text of its last item starts.
    column: usize,
    /// The last number, in a numbered list.
    number: Option<u32>,
    /// The character after its numbers.
    mark: char,
}

struct Writer<'a> {
    images: &'a Images,
}

fn indent(text: &str, by: &str) -> String {
    text.split('\n')
        .enumerate()
        .map(|(index, line)| {
            if index == 0 || line.is_empty() {
                line.to_owned()
            } else {
                format!("{by}{line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl Writer<'_> {
    fn blocks(&self, blocks: &[Block]) -> String {
        let mut out = String::new();
        let mut open: Vec<OpenList> = Vec::new();
        for block in blocks {
            let mut tight = !open.is_empty() && matches!(block, Block::Item { .. });
            if !matches!(block, Block::Item { .. }) {
                open.clear();
            }
            let text = match block {
                Block::Heading(level, spans) => {
                    let spans: Spans = spans
                        .iter()
                        .cloned()
                        .map(|mut span| {
                            // A heading is bold already.
                            span.style.bold = false;
                            span
                        })
                        .collect();
                    let text = self.inline(&spans, Place::Heading);
                    if text.is_empty() {
                        continue;
                    }
                    format!("{} {text}", "#".repeat(usize::from((*level).clamp(1, 6))))
                }
                Block::Paragraph(spans) => self.inline(spans, Place::Block),
                Block::Quote(spans) => {
                    let text = self.inline(spans, Place::Block);
                    if text.is_empty() {
                        continue;
                    }
                    format!("> {}", text.replace('\n', "\n> "))
                }
                Block::Code(code) => {
                    let fence = "`".repeat(longest_run(code, '`').max(2) + 1);
                    format!("{fence}\n{}\n{fence}", code.trim_end_matches('\n'))
                }
                Block::Table(rows) => {
                    let rows: Vec<Vec<String>> = rows
                        .iter()
                        .map(|row| row.iter().map(|cell| self.cell(cell)).collect())
                        .collect();
                    table(&rows, &[])
                }
                Block::Item {
                    level,
                    marker,
                    spans,
                } => {
                    let mut sibling = None;
                    while open.last().is_some_and(|list| list.level >= *level) {
                        sibling = open.pop();
                    }
                    let column = open.last().map_or(0, |list| list.column);
                    let number = match marker {
                        Marker::Number(number) => Some(*number),
                        _ => None,
                    };
                    let mut mark = '.';
                    if let Some(sibling) = &sibling {
                        mark = sibling.mark;
                        tight &= sibling.number.is_some() == number.is_some();
                        // A list that counts anew right after another one needs
                        // a different mark, or the two would become one.
                        if let (Some(last), Some(number)) = (sibling.number, number)
                            && number <= last
                        {
                            mark = if mark == '.' { ')' } else { '.' };
                            tight = false;
                        }
                    }
                    // Only a list from 1 may follow a line of text directly.
                    tight &= sibling.is_some_and(|list| list.number.is_some())
                        || number.is_none_or(|number| number == 1);
                    let (marker, width) = match marker {
                        Marker::Bullet => ("- ".to_owned(), 2),
                        Marker::Task(true) => ("- [x] ".to_owned(), 2),
                        Marker::Task(false) => ("- [ ] ".to_owned(), 2),
                        Marker::Number(number) => {
                            let marker = format!("{number}{mark} ");
                            let width = marker.len();
                            (marker, width)
                        }
                    };
                    let start = column + width;
                    open.push(OpenList {
                        level: *level,
                        column: start,
                        number,
                        mark,
                    });
                    let text = self.inline(spans, Place::Block);
                    let line = format!(
                        "{}{marker}{}",
                        " ".repeat(column),
                        indent(&text, &" ".repeat(start))
                    );
                    line.trim_end().to_owned()
                }
            };
            if text.is_empty() {
                continue;
            }
            if !out.is_empty() {
                out.push_str(if tight { "\n" } else { "\n\n" });
            }
            out.push_str(&text);
        }
        out
    }

    fn cell(&self, cell: &Cell) -> String {
        cell.iter()
            .map(|line| self.inline(line, Place::Cell))
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("<br>")
    }

    fn inline(&self, spans: &[Span], place: Place) -> String {
        let spans = tidy(spans);
        let mut out = String::new();
        self.group(&spans, 0, &mut out, None, place);
        let mut out = out.trim().to_owned();
        // One dollar sign cannot start a formula.
        if out.matches("\\$").count() == 1 {
            out = out.replace("\\$", "$");
        }
        if place == Place::Block {
            out = out
                .split('\n')
                .map(guard_line_start)
                .collect::<Vec<_>>()
                .join("\n");
        }
        out
    }

    /// Write `spans`, wrapping the longest runs that share a style, one kind of
    /// style per level, so markers always nest.
    fn group(
        &self,
        spans: &[Span],
        level: u8,
        out: &mut String,
        after: Option<char>,
        place: Place,
    ) {
        let on = |style: &Style| match level {
            0 => style.link.is_some(),
            1 => style.strike,
            2 => style.bold,
            3 => style.italic,
            4 => style.sup,
            _ => style.sub,
        };
        if level > 5 {
            for span in spans {
                self.leaf(span, out, place);
            }
            return;
        }
        let mut start = 0;
        while start < spans.len() {
            let style = &spans[start].style;
            let end = spans[start..]
                .iter()
                .position(|span| {
                    on(&span.style) != on(style) || (level == 0 && span.style.link != style.link)
                })
                .map_or(spans.len(), |length| start + length);
            let next = spans.get(end).map_or(after, |span| match &span.content {
                Content::Text(text) => text.chars().next(),
                Content::Break => Some('\n'),
                Content::Image { .. } => Some('!'),
                Content::Footnote(_) => Some('['),
            });
            if on(style) {
                let mut inner = String::new();
                self.group(&spans[start..end], level + 1, &mut inner, None, place);
                let bare = plain(&spans[start..end]);
                match level {
                    0 => link(
                        style.link.as_deref().unwrap_or_default(),
                        &bare,
                        &inner,
                        out,
                    ),
                    1 => wrap(&inner, "~~", "del", out, next),
                    2 => wrap(&inner, "**", "strong", out, next),
                    3 => wrap(&inner, "*", "em", out, next),
                    4 => out.push_str(&format!("<sup>{inner}</sup>")),
                    _ => out.push_str(&format!("<sub>{inner}</sub>")),
                }
            } else {
                self.group(&spans[start..end], level + 1, out, next, place);
            }
            start = end;
        }
    }

    fn leaf(&self, span: &Span, out: &mut String, place: Place) {
        match &span.content {
            Content::Text(text) if span.style.code => code(text, out, place),
            Content::Text(text) => {
                escape(text, out, place == Place::Cell, span.style.link.is_some());
            }
            Content::Break => out.push_str(match place {
                Place::Block => "\\\n",
                Place::Heading => " ",
                Place::Cell => "<br>",
            }),
            Content::Image { index, alt } => {
                if let Some(image) = self.images.items.get(*index) {
                    let mut label = String::new();
                    escape(alt.trim(), &mut label, place == Place::Cell, true);
                    out.push_str(&format!("![{label}](assets/{})", image.name));
                }
            }
            Content::Footnote(index) => out.push_str(&format!("[^{}]", index + 1)),
        }
    }
}

/// Merge neighbours with one style, squeeze white space, and keep line breaks
/// out of formatting that ends or starts at them.
fn tidy(spans: &[Span]) -> Spans {
    let mut tidy: Spans = Vec::with_capacity(spans.len());
    for span in spans {
        let mut span = span.clone();
        if let Content::Text(text) = &mut span.content {
            if !span.style.code {
                let mut squeezed = String::with_capacity(text.len());
                for character in text.chars() {
                    let character = if matches!(character, '\t' | '\n' | '\r') {
                        ' '
                    } else {
                        character
                    };
                    if character.is_control() || (character == ' ' && squeezed.ends_with(' ')) {
                        continue;
                    }
                    squeezed.push(character);
                }
                *text = squeezed;
            }
            if text.is_empty() {
                continue;
            }
            if text.trim().is_empty() && !span.style.code {
                // Blank text looks the same in any style; keep the neighbour's.
                span.style = tidy.last().map_or_else(Style::default, |last| Style {
                    code: false,
                    ..last.style.clone()
                });
            }
            if let Some(Span {
                content: Content::Text(last),
                style,
            }) = tidy.last_mut()
                && *style == span.style
            {
                if last.ends_with(' ') && !style.code {
                    last.push_str(text.trim_start_matches(' '));
                } else {
                    last.push_str(text);
                }
                continue;
            }
        }
        tidy.push(span);
    }
    while tidy
        .last()
        .is_some_and(|span| is_blank(std::slice::from_ref(span)))
    {
        tidy.pop();
    }
    let lead = tidy
        .iter()
        .position(|span| !is_blank(std::slice::from_ref(span)))
        .unwrap_or(0);
    tidy.drain(..lead);
    for index in 1..tidy.len() {
        if tidy[index].content != Content::Break {
            continue;
        }
        let next = tidy[index..]
            .iter()
            .find(|span| span.content != Content::Break)
            .map(|span| span.style.clone())
            .unwrap_or_default();
        let last = tidy[index - 1].style.clone();
        tidy[index].style = Style {
            bold: last.bold && next.bold,
            italic: last.italic && next.italic,
            strike: last.strike && next.strike,
            ..Style::default()
        };
    }
    tidy
}

fn is_word(character: char) -> bool {
    !character.is_whitespace()
        && !character.is_ascii_punctuation()
        && (character.is_alphanumeric() || !character.is_ascii())
}

/// Put markers around `inner`, or HTML tags where Markdown would not recognise
/// the markers next to their neighbours.
fn wrap(inner: &str, marker: &str, tag: &str, out: &mut String, next: Option<char>) {
    let core = inner.trim();
    let Some((first, last)) = core.chars().next().zip(core.chars().last()) else {
        out.push_str(inner);
        return;
    };
    let lead = &inner[..inner.len() - inner.trim_start().len()];
    let trail = &inner[inner.trim_end().len()..];
    out.push_str(lead);
    let before = out.chars().last();
    let next = trail.chars().next().or(next);
    let symbol = marker.chars().next();
    let clash = before
        .is_some_and(|before| Some(before) == symbol || (is_word(before) && !is_word(first)))
        || next.is_some_and(|next| Some(next) == symbol || (is_word(next) && !is_word(last)));
    if clash {
        out.push_str(&format!("<{tag}>{core}</{tag}>"));
    } else {
        out.push_str(marker);
        out.push_str(core);
        out.push_str(marker);
    }
    out.push_str(trail);
}

fn link(target: &str, bare: &str, inner: &str, out: &mut String) {
    let core = inner.trim();
    if core.is_empty() {
        out.push_str(inner);
        return;
    }
    out.push_str(&inner[..inner.len() - inner.trim_start().len()]);
    if bare.trim() == target && core.starts_with("http") {
        out.push_str(&format!("<{target}>"));
    } else {
        out.push_str(&format!("[{core}]({target})"));
    }
    out.push_str(&inner[inner.trim_end().len()..]);
}

fn longest_run(text: &str, wanted: char) -> usize {
    let mut longest = 0;
    let mut run = 0;
    for character in text.chars() {
        run = if character == wanted { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    longest
}

fn code(text: &str, out: &mut String, place: Place) {
    let core = text.trim();
    if core.is_empty() {
        out.push_str(text);
        return;
    }
    out.push_str(&text[..text.len() - text.trim_start().len()]);
    let fence = "`".repeat(longest_run(core, '`') + 1);
    let pad = if core.starts_with('`') || core.ends_with('`') {
        " "
    } else {
        ""
    };
    let mut core = core.replace(['\n', '\t'], " ");
    if place == Place::Cell {
        core = core.replace('|', "\\|");
    }
    out.push_str(&format!("{fence}{pad}{core}{pad}{fence}"));
    out.push_str(&text[text.trim_end().len()..]);
}

/// Write text so that it reads as itself. Web addresses stay whole, because the
/// reader turns them into links.
pub fn escape(text: &str, out: &mut String, in_table: bool, in_label: bool) {
    let mut rest = text;
    let mut last: Option<char> = None;
    while let Some(character) = rest.chars().next() {
        let starts_word = last.is_none_or(|last| !is_word(last));
        if starts_word
            && !in_label
            && ["https://", "http://", "www."]
                .iter()
                .any(|start| rest.starts_with(start))
        {
            let end = rest
                .find(|character: char| character.is_whitespace() || character == '<')
                .unwrap_or(rest.len());
            let address = &rest[..end];
            if in_table {
                out.push_str(&address.replace('|', "%7C"));
            } else {
                out.push_str(address);
            }
            last = address.chars().last();
            rest = &rest[end..];
            continue;
        }
        let tail = &rest[character.len_utf8()..];
        let next = tail.chars().next();
        let escaped = match character {
            '\\' => next.is_none_or(|next| next.is_ascii_punctuation()),
            '`' | '*' | '[' | '$' => true,
            ']' => in_label,
            '|' => in_table,
            '~' => next.is_some_and(|next| !next.is_whitespace()) || last == Some('~'),
            '_' => !(last.is_some_and(is_word) && next.is_some_and(is_word)),
            '<' => next
                .is_some_and(|next| next.is_ascii_alphabetic() || matches!(next, '/' | '!' | '?')),
            '&' => {
                next.is_some_and(|next| next == '#' || next.is_ascii_alphabetic())
                    && tail
                        .find(|character: char| {
                            !(character.is_ascii_alphanumeric() || character == '#')
                        })
                        .is_some_and(|at| tail[at..].starts_with(';'))
            }
            // `:name:` would become an emoji.
            ':' => {
                starts_word
                    && next.is_some_and(|next| next.is_ascii_lowercase())
                    && tail
                        .find(|character: char| {
                            !(character.is_ascii_alphanumeric()
                                || matches!(character, '_' | '-' | '+'))
                        })
                        .is_some_and(|at| tail[at..].starts_with(':'))
            }
            _ => false,
        };
        if escaped {
            out.push('\\');
        }
        out.push(character);
        last = Some(character);
        rest = tail;
    }
}

/// Keep the first characters of a line from starting a list, heading, quote,
/// rule or underline.
fn guard_line_start(line: &str) -> String {
    let line = line.trim_start_matches([' ', '\t']);
    let ends = |rest: &str| rest.is_empty() || rest.starts_with([' ', '\t']);
    let mut characters = line.chars();
    let escaped = match characters.next() {
        Some('#') => ends(line.trim_start_matches('#')),
        Some('>') => true,
        Some('+') => ends(characters.as_str()),
        Some(first @ ('-' | '=')) => {
            ends(characters.as_str())
                || line
                    .trim_end()
                    .chars()
                    .all(|character| character == first || character == ' ')
        }
        _ => false,
    };
    if escaped {
        return format!("\\{line}");
    }
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if (1..=9).contains(&digits)
        && line[digits..].starts_with(['.', ')'])
        && ends(&line[digits + 1..])
    {
        return format!("{}\\{}", &line[..digits], &line[digits..]);
    }
    line.to_owned()
}

/// A GitHub table. The first row is the heading; `right` marks columns whose
/// text is aligned to the right.
pub fn table(rows: &[Vec<String>], right: &[bool]) -> String {
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    if width == 0 {
        return String::new();
    }
    let line = |row: &[String]| {
        let mut line = String::from("|");
        for column in 0..width {
            line.push(' ');
            line.push_str(row.get(column).map_or("", String::as_str));
            line.push_str(" |");
        }
        line
    };
    let mut lines = vec![line(&rows[0])];
    let mut rule = String::from("|");
    for column in 0..width {
        rule.push_str(if right.get(column).copied().unwrap_or(false) {
            " ---: |"
        } else {
            " --- |"
        });
    }
    lines.push(rule);
    lines.extend(rows[1..].iter().map(|row| line(row)));
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn styled(text: &str, marks: &str) -> Span {
        Span::text(
            text,
            &Style {
                bold: marks.contains('b'),
                italic: marks.contains('i'),
                strike: marks.contains('s'),
                code: marks.contains('c'),
                ..Style::default()
            },
        )
    }

    fn write(blocks: Vec<Block>) -> String {
        let mut document = Document::new("Test");
        document.blocks = blocks;
        document.markdown()
    }

    fn inline(spans: Spans) -> String {
        write(vec![Block::Paragraph(spans)]).trim_end().to_owned()
    }

    #[test]
    fn formatting_nests_and_keeps_spaces_outside_the_markers() {
        assert_eq!(
            inline(vec![
                styled("a ", ""),
                styled("bold ", "b"),
                styled("both", "bi"),
                styled(" end", ""),
            ]),
            "a **bold *both*** end"
        );
        assert_eq!(
            inline(vec![styled("Note:", "b"), styled("text", "")]),
            "<strong>Note:</strong>text"
        );
        assert_eq!(
            inline(vec![styled("a", "b"), styled("b", "i")]),
            "**a**<em>b</em>"
        );
        assert_eq!(inline(vec![styled("  ", "b"), styled("x", "")]), "x");
        assert_eq!(inline(vec![styled("a`b", "c")]), "``a`b``");
    }

    #[test]
    fn breaks_never_sit_against_a_closing_marker() {
        assert_eq!(
            inline(vec![
                styled("one", "b"),
                Span {
                    content: Content::Break,
                    style: styled("", "b").style
                },
                styled("two", ""),
            ]),
            "**one**\\\ntwo"
        );
    }

    #[test]
    fn ordinary_text_stays_ordinary() {
        for (text, expected) in [
            ("# not a heading", "\\# not a heading"),
            ("1. not a list", "1\\. not a list"),
            ("- no", "\\- no"),
            ("---", "\\---"),
            ("-5 degrees", "-5 degrees"),
            ("snake_case and _x_", "snake_case and \\_x\\_"),
            ("a * b [c] <b> x < y", "a \\* b \\[c] \\<b> x < y"),
            ("AT&T &amp; R&D;", "AT&T \\&amp; R\\&D;"),
            ("costs $5", "costs $5"),
            ("$5 or $6", "\\$5 or \\$6"),
            ("at 10:30:45 :smile:", "at 10:30:45 \\:smile:"),
            ("https://x.org/a_b_c*d", "https://x.org/a_b_c*d"),
            ("C:\\dir\\*", "C:\\dir\\\\\\*"),
        ] {
            assert_eq!(inline(vec![styled(text, "")]), expected, "{text}");
        }
    }

    #[test]
    fn lists_nest_by_the_width_of_their_parent_marker() {
        let item = |level, marker, text: &str| Block::Item {
            level,
            marker,
            spans: vec![styled(text, "")],
        };
        assert_eq!(
            write(vec![
                item(0, Marker::Number(10), "ten"),
                item(1, Marker::Bullet, "sub"),
                item(2, Marker::Task(true), "done"),
                item(0, Marker::Number(11), "eleven"),
                Block::Paragraph(vec![styled("p", "")]),
                item(3, Marker::Bullet, "first"),
            ]),
            "10. ten\n    - sub\n      - [x] done\n11. eleven\n\np\n\n- first\n"
        );
        assert_eq!(
            write(vec![
                item(0, Marker::Number(1), "a"),
                item(0, Marker::Number(1), "b"),
                item(0, Marker::Bullet, "c"),
                item(1, Marker::Number(4), "d"),
            ]),
            "1. a\n\n1) b\n\n- c\n\n  4. d\n"
        );
    }

    #[test]
    fn only_web_mail_and_phone_links_survive() {
        assert_eq!(
            link_target("https://a.org/x (1)|y").unwrap(),
            "https://a.org/x%20%281%29%7Cy"
        );
        for bad in [
            "javascript:alert(1)",
            "file:///c:/x",
            "data:text/html,x",
            "https://",
        ] {
            assert!(link_target(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn cells_escape_pipes_and_join_lines() {
        let cell = |lines: &[&str]| lines.iter().map(|line| vec![styled(line, "")]).collect();
        assert_eq!(
            write(vec![Block::Table(vec![
                vec![cell(&["a|b"]), cell(&["x", "y"])],
                vec![cell(&[]), vec![vec![styled("p|q", "c")]]],
            ])]),
            "| a\\|b | x<br>y |\n| --- | --- |\n|  | `p\\|q` |\n"
        );
    }
}
