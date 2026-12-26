//! OpenDocument text, presentations and spreadsheets (.odt, .odp, .ods).

use super::model::{
    self, Block, Content, Document, Loss, MAX_IMAGE_BYTES, Marker, Span, Spans, Style, is_blank,
    link_target,
};
use super::package::Package;
use super::sheets::{Grid, GridCell, Workbook};
use super::slides::push_slide;
use super::word::{is_code, is_mono, push_table, task_marker};
use super::xml::{Element, Node};
use super::{ConvertError, Result};
use std::collections::HashMap;

/// Empty rows and cells are written once with a count; this bounds what a count
/// may turn into.
const MAX_REPEAT: usize = 1000;

#[derive(Clone, Default)]
struct StyleInfo {
    parent: Option<String>,
    display: String,
    bold: Option<bool>,
    italic: Option<bool>,
    strike: Option<bool>,
    mono: Option<bool>,
    raised: Option<bool>,
}

#[derive(Default)]
struct Styles {
    text: HashMap<String, StyleInfo>,
    /// List style and level to whether it is numbered, and from where.
    lists: HashMap<String, HashMap<usize, (bool, u32)>>,
}

struct Reader<'p, 'a> {
    package: &'p mut Package<'a>,
    styles: Styles,
    document: Document,
    has_title: bool,
}

fn open(package: &mut Package<'_>) -> Result<(Element, Styles)> {
    if package
        .xml("META-INF/manifest.xml")?
        .is_some_and(|manifest| manifest.find("encryption-data").is_some())
    {
        return Err(ConvertError::protected());
    }
    let content = package.required_xml("content.xml")?;
    let mut styles = Styles::default();
    if let Some(shared) = package.xml("styles.xml")? {
        for part in ["font-face-decls", "styles"] {
            if let Some(part) = shared.child(part) {
                styles.read(part);
            }
        }
    }
    if let Some(own) = content.child("automatic-styles") {
        styles.read(own);
    }
    Ok((content, styles))
}

impl Styles {
    fn read(&mut self, part: &Element) {
        for style in part.all() {
            let Some(name) = style.attr("style:name") else {
                continue;
            };
            match &*style.name {
                "style" => {
                    let text = style.child("text-properties");
                    let get = |key: &str| text.and_then(|text| text.attr(key));
                    self.text.insert(
                        name.to_owned(),
                        StyleInfo {
                            parent: style.attr("parent-style-name").map(str::to_owned),
                            display: style
                                .attr("display-name")
                                .unwrap_or(name)
                                .replace("_20_", " ")
                                .to_lowercase(),
                            bold: get("fo:font-weight").map(|weight| {
                                weight == "bold"
                                    || weight.parse::<u32>().is_ok_and(|weight| weight >= 600)
                            }),
                            italic: get("fo:font-style")
                                .map(|style| matches!(style, "italic" | "oblique")),
                            strike: get("text-line-through-style").map(|line| line != "none"),
                            mono: get("style:font-name")
                                .or_else(|| get("fo:font-family"))
                                .map(is_mono),
                            raised: get("text-position").and_then(|position| {
                                match position.split_whitespace().next()? {
                                    "super" => Some(true),
                                    "sub" => Some(false),
                                    offset => {
                                        let offset: f64 =
                                            offset.trim_end_matches('%').parse().ok()?;
                                        (offset != 0.0).then_some(offset > 0.0)
                                    }
                                }
                            }),
                        },
                    );
                }
                "list-style" => {
                    let levels = style
                        .all()
                        .filter_map(|level| {
                            Some((
                                level.number("level")?,
                                (
                                    &*level.name == "list-level-style-number"
                                        && level.attr("num-format") != Some(""),
                                    level.number("start-value").unwrap_or(1) as u32,
                                ),
                            ))
                        })
                        .collect();
                    self.lists.insert(name.to_owned(), levels);
                }
                _ => {}
            }
        }
    }

    fn inherited<T>(&self, name: &str, get: impl Fn(&StyleInfo) -> Option<T>) -> Option<T> {
        let mut name = Some(name);
        for _ in 0..12 {
            let style = self.text.get(name?)?;
            if let Some(found) = get(style) {
                return Some(found);
            }
            name = style.parent.as_deref();
        }
        None
    }

    /// Whether the style, or one it builds on, has one of these names.
    fn is_named(&self, name: &str, wanted: &[&str]) -> bool {
        self.inherited(name, |style| {
            wanted.contains(&style.display.as_str()).then_some(())
        })
        .is_some()
    }

    fn apply(&self, name: &str, outer: &Style) -> Style {
        let mut style = outer.clone();
        let find = |get: fn(&StyleInfo) -> Option<bool>| self.inherited(name, get);
        style.bold = find(|style| style.bold).unwrap_or(outer.bold);
        style.italic = find(|style| style.italic).unwrap_or(outer.italic);
        style.strike = find(|style| style.strike).unwrap_or(outer.strike);
        style.code = find(|style| style.mono).unwrap_or(outer.code);
        if let Some(raised) = find(|style| style.raised) {
            style.sup = raised;
            style.sub = !raised;
        }
        style
    }
}

pub fn read_text(package: &mut Package<'_>, title: &str) -> Result<Document> {
    let (content, styles) = open(package)?;
    let body = content
        .at(&["body", "text"])
        .ok_or_else(ConvertError::damaged)?;
    let mut paragraphs = Vec::new();
    body.collect("p", &mut paragraphs);
    let has_title = paragraphs.iter().any(|paragraph| {
        styles.is_named(style_name(paragraph), &["title"]) && !paragraph.text().trim().is_empty()
    });
    let mut reader = Reader {
        package,
        styles,
        document: Document::new(title),
        has_title,
    };
    let mut blocks = Vec::new();
    reader.blocks(body, &mut blocks);
    reader.document.blocks = join_code(blocks);
    Ok(reader.document)
}

pub fn read_slides(package: &mut Package<'_>, title: &str) -> Result<Document> {
    let (content, styles) = open(package)?;
    let body = content
        .at(&["body", "presentation"])
        .ok_or_else(ConvertError::damaged)?;
    let mut reader = Reader {
        package,
        styles,
        document: Document::new(title),
        has_title: false,
    };
    reader
        .document
        .blocks
        .push(Block::Heading(1, vec![Span::plain(title)]));
    for (index, page) in body.elements("page").enumerate() {
        let mut heading = Vec::new();
        let mut blocks = Vec::new();
        let mut speaker = Vec::new();
        reader.page(page, &mut heading, &mut blocks);
        if let Some(notes) = page.child("notes") {
            for frame in notes.elements("frame") {
                if frame.attr("presentation:class") == Some("notes") {
                    reader.blocks(frame, &mut speaker);
                }
            }
        }
        push_slide(&mut reader.document, index + 1, heading, blocks, speaker);
    }
    Ok(reader.document)
}

fn style_name(element: &Element) -> &str {
    element.attr("style-name").unwrap_or_default()
}

fn join_code(blocks: Vec<Block>) -> Vec<Block> {
    let mut joined: Vec<Block> = Vec::with_capacity(blocks.len());
    for block in blocks {
        if let (Some(Block::Code(last)), Block::Code(next)) = (joined.last_mut(), &block) {
            last.push('\n');
            last.push_str(next);
        } else {
            joined.push(block);
        }
    }
    joined
}

impl Reader<'_, '_> {
    fn page(&mut self, page: &Element, heading: &mut Spans, blocks: &mut Vec<Block>) {
        for shape in page.all() {
            match &*shape.name {
                "notes" | "forms" | "animations" => {}
                "g" => self.page(shape, heading, blocks),
                "frame" if shape.attr("presentation:class") == Some("title") => {
                    let mut title = Vec::new();
                    self.blocks(shape, &mut title);
                    for block in title {
                        if let Block::Paragraph(spans)
                        | Block::Heading(_, spans)
                        | Block::Item { spans, .. } = block
                        {
                            if !heading.is_empty() {
                                heading.push(Span::plain(" "));
                            }
                            heading.extend(spans);
                        }
                    }
                }
                "frame" => self.frame(shape, blocks),
                "custom-shape" | "rect" | "ellipse" => self.blocks(shape, blocks),
                _ => {}
            }
        }
    }

    fn blocks(&mut self, parent: &Element, blocks: &mut Vec<Block>) {
        for element in parent.all() {
            match &*element.name {
                "p" | "h" => self.paragraph(element, None, blocks),
                "list" => self.list(element, "", 0, blocks),
                "table" => self.table(element, blocks),
                "frame" => self.frame(element, blocks),
                "table-of-content" => self.document.losses.add(Loss::Contents),
                "tracked-changes" => self.document.losses.add(Loss::Changes),
                "annotation" => self.document.losses.add(Loss::Comments),
                "sequence-decls" | "variable-decls" | "forms" | "enhanced-geometry" => {}
                _ => self.blocks(element, blocks),
            }
        }
    }

    fn paragraph(
        &mut self,
        paragraph: &Element,
        item: Option<(u8, Marker)>,
        blocks: &mut Vec<Block>,
    ) {
        let name = style_name(paragraph);
        let is_title = self.styles.is_named(name, &["title"]);
        let is_quote = self.styles.is_named(name, &["quotations", "quote"]);
        // A paragraph style's own weight is how the page looks, not emphasis.
        let base = Style {
            code: self
                .styles
                .inherited(name, |style| style.mono)
                .unwrap_or(false),
            ..Style::default()
        };
        let mut spans = Vec::new();
        let mut after = Vec::new();
        self.inline(paragraph, &base, &mut spans, &mut after);
        if !is_blank(&spans) {
            let task = task_marker(&mut spans);
            let level = item.map_or(0, |(level, _)| level);
            blocks.push(if &*paragraph.name == "h" {
                let level = paragraph.number("outline-level").unwrap_or(1).clamp(1, 6) as u8;
                Block::Heading(level + u8::from(self.has_title), spans)
            } else if is_title {
                Block::Heading(1, spans)
            } else if let Some(marker) = task.or(item.map(|(_, marker)| marker)) {
                Block::Item {
                    level,
                    marker,
                    spans,
                }
            } else if is_code(&spans) {
                Block::Code(
                    spans
                        .iter()
                        .map(|span| match &span.content {
                            Content::Text(text) => text.as_str(),
                            _ => "\n",
                        })
                        .collect(),
                )
            } else if is_quote {
                Block::Quote(spans)
            } else {
                Block::Paragraph(spans)
            });
        }
        blocks.append(&mut after);
    }

    fn inline(
        &mut self,
        parent: &Element,
        style: &Style,
        spans: &mut Spans,
        after: &mut Vec<Block>,
    ) {
        for node in &parent.children {
            let element = match node {
                Node::Text(text) => {
                    spans.push(Span::text(text.replace(['\n', '\r', '\t'], " "), style));
                    continue;
                }
                Node::Element(element) => element,
            };
            match &*element.name {
                "span" => {
                    let style = self.styles.apply(style_name(element), style);
                    self.inline(element, &style, spans, after);
                }
                "a" => {
                    let target = element.attr("href").unwrap_or_default();
                    let link = link_target(target);
                    if link.is_none() && target.starts_with('#') {
                        self.document.losses.add(Loss::InternalLink);
                    }
                    let style = Style {
                        link,
                        ..style.clone()
                    };
                    self.inline(element, &style, spans, after);
                }
                "s" => {
                    let count = element.number("text:c").unwrap_or(1).min(MAX_REPEAT);
                    spans.push(Span::text(" ".repeat(count), style));
                }
                "tab" => spans.push(Span::text(if style.code { "\t" } else { " " }, style)),
                "line-break" => spans.push(Span::line_break()),
                "note" => {
                    let index = self.document.footnotes.len();
                    self.document.footnotes.push(Vec::new());
                    let mut blocks = Vec::new();
                    if let Some(body) = element.child("note-body") {
                        self.blocks(body, &mut blocks);
                    }
                    self.document.footnotes[index] = blocks;
                    spans.push(Span {
                        content: Content::Footnote(index),
                        style: Style::default(),
                    });
                }
                "annotation" => self.document.losses.add(Loss::Comments),
                "annotation-end" | "title" | "desc" => {}
                "frame" => {
                    if let Some(image) = self.image(element) {
                        spans.push(image);
                    } else {
                        self.frame(element, after);
                    }
                }
                "custom-shape" | "rect" | "ellipse" => self.blocks(element, after),
                _ => self.inline(element, style, spans, after),
            }
        }
    }

    /// The picture in a frame. A frame may offer the same one in several formats.
    fn image(&mut self, frame: &Element) -> Option<Span> {
        let sources: Vec<String> = frame
            .elements("image")
            .filter_map(|image| image.attr("href"))
            .map(|name| name.trim_start_matches("./").to_owned())
            .collect();
        let source = sources
            .iter()
            .find(|name| {
                self.package
                    .read(name, MAX_IMAGE_BYTES)
                    .is_some_and(|bytes| model::image_extension(&bytes).is_some())
            })
            .or(sources.first())?;
        // A chart or embedded file carries a picture of itself.
        let package = &mut *self.package;
        let index = self
            .document
            .images
            .add(source, &mut self.document.losses, || {
                package.read(source, MAX_IMAGE_BYTES)
            })?;
        let alt = ["desc", "title"]
            .iter()
            .find_map(|name| frame.child(name))
            .map(Element::text)
            .unwrap_or_default();
        Some(Span {
            content: Content::Image { index, alt },
            style: Style::default(),
        })
    }

    fn frame(&mut self, frame: &Element, blocks: &mut Vec<Block>) {
        if let Some(text) = frame.child("text-box") {
            self.blocks(text, blocks);
        } else if let Some(table) = frame.child("table") {
            self.table(table, blocks);
        } else if frame.child("plugin").is_some() {
            self.document.losses.add(Loss::Video);
        } else if let Some(image) = self.image(frame) {
            blocks.push(Block::Paragraph(vec![image]));
        } else if frame.child("object").is_some() {
            self.document.losses.add(Loss::Drawing);
        }
    }

    fn list(&mut self, list: &Element, outer: &str, level: usize, blocks: &mut Vec<Block>) {
        let name = list.attr("style-name").unwrap_or(outer);
        let (numbered, start) = self
            .styles
            .lists
            .get(name)
            .and_then(|levels| levels.get(&(level + 1)))
            .copied()
            .unwrap_or((false, 1));
        let mut number = start;
        for item in list.all() {
            if let Some(start) = item.number("start-value") {
                number = u32::try_from(start).unwrap_or(1);
            }
            let mut marker = Some(if numbered {
                Marker::Number(number)
            } else {
                Marker::Bullet
            });
            if &*item.name == "list-header" {
                marker = None;
            }
            let depth = level.min(8) as u8;
            for part in item.all() {
                match &*part.name {
                    "p" | "h" => {
                        let before = blocks.len();
                        self.paragraph(part, marker.map(|marker| (depth, marker)), blocks);
                        if blocks.len() > before && marker.take().is_some() {
                            number = number.saturating_add(1);
                        }
                    }
                    "list" => self.list(part, name, level + 1, blocks),
                    _ => {}
                }
            }
        }
    }

    fn table(&mut self, table: &Element, blocks: &mut Vec<Block>) {
        let mut rows = Vec::new();
        let mut elements = Vec::new();
        table_rows(table, &mut elements);
        for row in elements {
            let mut cells = Vec::new();
            for cell in row.all() {
                let mut inner = Vec::new();
                match &*cell.name {
                    "table-cell" => self.blocks(cell, &mut inner),
                    "covered-table-cell" => self.document.losses.add(Loss::MergedCells),
                    _ => continue,
                }
                let repeat = cell
                    .number("number-columns-repeated")
                    .unwrap_or(1)
                    .clamp(1, 64);
                for _ in 1..repeat {
                    cells.push(inner.clone());
                }
                cells.push(inner);
            }
            rows.push(cells);
        }
        push_table(rows, &mut self.document.losses, blocks);
    }
}

fn table_rows<'e>(parent: &'e Element, rows: &mut Vec<&'e Element>) {
    for element in parent.all() {
        match &*element.name {
            "table-row" => rows.push(element),
            "table-rows" | "table-header-rows" | "table-row-group" => table_rows(element, rows),
            _ => {}
        }
    }
}

/// Spreadsheets store the text each cell shows, which is what is used here.
pub fn read_sheets(package: &mut Package<'_>) -> Result<Workbook> {
    let (content, _) = open(package)?;
    let body = content
        .at(&["body", "spreadsheet"])
        .ok_or_else(ConvertError::damaged)?;
    let hidden: Vec<&str> = content
        .child("automatic-styles")
        .into_iter()
        .flat_map(Element::all)
        .filter(|style| {
            style
                .child("table-properties")
                .and_then(|properties| properties.attr("table:display"))
                == Some("false")
        })
        .filter_map(|style| style.attr("style:name"))
        .collect();
    let mut workbook = Workbook::default();
    for table in body.elements("table") {
        if hidden.contains(&style_name(table)) {
            workbook.losses.add(Loss::HiddenSheet);
            continue;
        }
        let mut grid = Grid::new(table.attr("table:name").unwrap_or("Sheet"));
        let mut rows = Vec::new();
        table_rows(table, &mut rows);
        let mut at = 0_u32;
        for row in rows {
            let cells = sheet_row(row, &mut workbook);
            let repeat = row.number("number-rows-repeated").unwrap_or(1).max(1);
            if !cells.is_empty() {
                for offset in 0..repeat.min(MAX_REPEAT) as u32 {
                    for (column, cell) in &cells {
                        if !grid.put(at.saturating_add(offset), *column, cell.clone()) {
                            break;
                        }
                    }
                }
            }
            at = at.saturating_add(u32::try_from(repeat).unwrap_or(u32::MAX));
        }
        if table.find("frame").is_some() {
            workbook.losses.add(Loss::SheetPictures);
        }
        workbook.sheets.push(grid);
    }
    Ok(workbook)
}

fn sheet_row(row: &Element, workbook: &mut Workbook) -> Vec<(u32, GridCell)> {
    let mut cells = Vec::new();
    let mut column = 0_u32;
    for cell in row.all() {
        let repeat = cell.number("number-columns-repeated").unwrap_or(1).max(1);
        match &*cell.name {
            "table-cell" => {
                if cell.number("number-columns-spanned").unwrap_or(1) > 1
                    || cell.number("number-rows-spanned").unwrap_or(1) > 1
                {
                    workbook.losses.add(Loss::MergedCells);
                }
                let mut lines = Vec::new();
                for line in cell.elements("p") {
                    let mut text = String::new();
                    cell_text(line, &mut text);
                    lines.push(text);
                }
                if cell.child("annotation").is_some() {
                    workbook.losses.add(Loss::Comments);
                }
                let numeric = matches!(
                    cell.attr("value-type"),
                    Some("float" | "percentage" | "currency")
                );
                let link = cell
                    .find("a")
                    .and_then(|link| link.attr("href"))
                    .and_then(link_target);
                let text = lines.join("\n");
                if !text.is_empty() {
                    for offset in 0..repeat.min(MAX_REPEAT) as u32 {
                        cells.push((
                            column.saturating_add(offset),
                            GridCell {
                                text: text.clone(),
                                numeric,
                                link: link.clone(),
                            },
                        ));
                    }
                }
            }
            "covered-table-cell" => {}
            _ => continue,
        }
        column = column.saturating_add(u32::try_from(repeat).unwrap_or(u32::MAX));
    }
    cells
}

fn cell_text(element: &Element, into: &mut String) {
    for node in &element.children {
        match node {
            Node::Text(text) => into.push_str(text),
            Node::Element(element) => match &*element.name {
                "s" => {
                    let count = element.number("text:c").unwrap_or(1).min(MAX_REPEAT);
                    into.push_str(&" ".repeat(count));
                }
                "tab" => into.push(' '),
                "line-break" => into.push('\n'),
                "annotation" => {}
                _ => cell_text(element, into),
            },
        }
    }
}
