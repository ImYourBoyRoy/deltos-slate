//! Word documents (.docx), including the ones Google Docs exports.

use super::model::{
    self, Block, Content, Document, Loss, MAX_IMAGE_BYTES, Marker, Span, Spans, Style, link_target,
};
use super::package::{Package, Relationship};
use super::xml::{Element, Node};
use super::{ConvertError, Result};
use std::collections::HashMap;

type Relationships = HashMap<String, Relationship>;

/// What a paragraph or character style means for Markdown.
#[derive(Clone, Default)]
struct StyleInfo {
    name: String,
    based_on: Option<String>,
    outline: Option<u8>,
    list: Option<(String, Option<u8>)>,
    run: RunMarks,
}

#[derive(Clone, Default)]
struct RunMarks {
    bold: Option<bool>,
    italic: Option<bool>,
    strike: Option<bool>,
    mono: Option<bool>,
    hidden: Option<bool>,
}

#[derive(Clone)]
struct ListLevel {
    bullet: bool,
    glyph: String,
    start: u32,
}

#[derive(Default)]
struct Lists {
    /// Number id to its abstract list and its own start values.
    numbers: HashMap<String, (String, HashMap<u8, u32>)>,
    levels: HashMap<String, HashMap<u8, ListLevel>>,
    counters: HashMap<String, [u32; 9]>,
}

struct Word<'p, 'a> {
    package: &'p mut Package<'a>,
    styles: HashMap<String, StyleInfo>,
    lists: Lists,
    document: Document,
    /// Note ids to their place in [`Document::footnotes`].
    notes: HashMap<(bool, String), usize>,
    /// A title is the first level, so headings move down one.
    has_title: bool,
}

const BOXES: [(char, bool); 6] = [
    ('☐', false),
    ('❏', false),
    ('□', false),
    ('☑', true),
    ('☒', true),
    ('✅', true),
];

pub fn read(package: &mut Package<'_>, title: &str) -> Result<Document> {
    let main = main_part(package)?;
    let root = package.required_xml(&main)?;
    let relationships = package.relationships(&main)?;
    let part = |kind: &str| {
        relationships
            .values()
            .find(|relationship| !relationship.external && relationship.kind == kind)
            .map(|relationship| relationship.target.clone())
    };
    let styles = match part("styles") {
        Some(name) => package.xml(&name)?.map(|root| read_styles(&root)),
        None => None,
    }
    .unwrap_or_default();
    let lists = match part("numbering") {
        Some(name) => package.xml(&name)?.map(|root| read_lists(&root)),
        None => None,
    }
    .unwrap_or_default();
    let notes: Vec<(bool, String)> = [(false, "footnotes"), (true, "endnotes")]
        .into_iter()
        .filter_map(|(end, kind)| Some((end, part(kind)?)))
        .collect();
    let has_comments = part("comments").is_some();
    let margins: Vec<String> = relationships
        .values()
        .filter(|relationship| matches!(relationship.kind.as_str(), "header" | "footer"))
        .map(|relationship| relationship.target.clone())
        .collect();

    let body = root.child("body").ok_or_else(ConvertError::damaged)?;
    let mut word = Word {
        package,
        styles,
        lists,
        document: Document::new(title),
        notes: HashMap::new(),
        has_title: false,
    };
    let mut paragraphs = Vec::new();
    body.collect("p", &mut paragraphs);
    word.has_title = paragraphs.iter().any(|paragraph| {
        word.style_name(paragraph) == "title" && !paragraph.text().trim().is_empty()
    });
    let mut blocks = Vec::new();
    word.blocks(body, &relationships, &mut blocks)?;
    word.document.blocks = join_code(blocks);

    // Notes are read last: only those the text refers to, in that order.
    let mut wanted: Vec<_> = word
        .notes
        .iter()
        .map(|(key, index)| (*index, key.clone()))
        .collect();
    wanted.sort_unstable();
    word.document.footnotes = wanted.iter().map(|_| Vec::new()).collect();
    for (end, name) in notes {
        let Some(root) = word.package.xml(&name)? else {
            continue;
        };
        let relationships = word.package.relationships(&name)?;
        for note in root.all() {
            let Some(index) = note
                .attr("id")
                .and_then(|id| word.notes.get(&(end, id.to_owned())))
                .copied()
            else {
                continue;
            };
            let mut blocks = Vec::new();
            word.blocks(note, &relationships, &mut blocks)?;
            if let Some(slot) = word.document.footnotes.get_mut(index) {
                *slot = blocks;
            }
        }
    }
    if has_comments {
        word.document.losses.add(Loss::Comments);
    }
    for name in margins {
        if word.package.xml(&name)?.is_some_and(|root| has_text(&root)) {
            word.document.losses.add(Loss::HeaderFooter);
        }
    }
    Ok(word.document)
}

fn main_part(package: &mut Package<'_>) -> Result<String> {
    package
        .relationships("")?
        .into_values()
        .find(|relationship| relationship.kind == "officeDocument")
        .map(|relationship| relationship.target)
        .ok_or_else(ConvertError::damaged)
}

/// A property that is on when present, unless it says otherwise.
fn toggle(properties: &Element, name: &str) -> Option<bool> {
    properties
        .child(name)
        .map(|element| !matches!(element.attr("val"), Some("0" | "false" | "off" | "none")))
}

pub fn is_mono(font: &str) -> bool {
    let font = font.to_ascii_lowercase();
    font.contains("mono")
        || [
            "courier",
            "consolas",
            "menlo",
            "monaco",
            "lucida console",
            "source code",
        ]
        .iter()
        .any(|name| font.contains(name))
}

fn run_marks(properties: Option<&Element>) -> RunMarks {
    let Some(properties) = properties else {
        return RunMarks::default();
    };
    RunMarks {
        bold: toggle(properties, "b"),
        italic: toggle(properties, "i"),
        strike: toggle(properties, "strike").or_else(|| toggle(properties, "dstrike")),
        mono: properties
            .child("rFonts")
            .and_then(|fonts| fonts.attr("ascii").or_else(|| fonts.attr("hAnsi")))
            .map(is_mono),
        hidden: toggle(properties, "vanish"),
    }
}

fn read_styles(root: &Element) -> HashMap<String, StyleInfo> {
    root.elements("style")
        .filter_map(|style| {
            let paragraph = style.child("pPr");
            let info = StyleInfo {
                name: style
                    .child("name")
                    .and_then(|name| name.attr("val"))
                    .unwrap_or_default()
                    .to_lowercase(),
                based_on: style
                    .child("basedOn")
                    .and_then(|base| base.attr("val"))
                    .map(str::to_owned),
                outline: paragraph
                    .and_then(|properties| properties.child("outlineLvl"))
                    .and_then(|level| level.number("val"))
                    .and_then(|level| u8::try_from(level).ok())
                    .filter(|level| *level < 9),
                list: paragraph.and_then(list_of),
                run: run_marks(style.child("rPr")),
            };
            Some((style.attr("styleId")?.to_owned(), info))
        })
        .collect()
}

fn list_of(properties: &Element) -> Option<(String, Option<u8>)> {
    let list = properties.child("numPr")?;
    Some((
        list.child("numId")?.attr("val")?.to_owned(),
        list.child("ilvl")
            .and_then(|level| level.number("val"))
            .map(|level| level.min(8) as u8),
    ))
}

fn read_lists(root: &Element) -> Lists {
    let mut lists = Lists::default();
    let value = |element: &Element, name: &str| {
        element
            .child(name)
            .and_then(|child| child.attr("val"))
            .map(str::to_owned)
    };
    for list in root.elements("abstractNum") {
        let Some(id) = list.attr("abstractNumId") else {
            continue;
        };
        let levels = list
            .elements("lvl")
            .filter_map(|level| {
                let number = level.number("ilvl")?.min(8) as u8;
                let format = value(level, "numFmt").unwrap_or_default();
                Some((
                    number,
                    ListLevel {
                        bullet: matches!(format.as_str(), "bullet" | "none"),
                        glyph: value(level, "lvlText").unwrap_or_default(),
                        start: value(level, "start")
                            .and_then(|start| start.parse().ok())
                            .unwrap_or(1),
                    },
                ))
            })
            .collect();
        lists.levels.insert(id.to_owned(), levels);
    }
    for number in root.elements("num") {
        let (Some(id), Some(list)) = (number.attr("numId"), value(number, "abstractNumId")) else {
            continue;
        };
        let starts = number
            .elements("lvlOverride")
            .filter_map(|level| {
                Some((
                    level.number("ilvl")?.min(8) as u8,
                    value(level, "startOverride")?.parse().ok()?,
                ))
            })
            .collect();
        lists.numbers.insert(id.to_owned(), (list, starts));
    }
    lists
}

impl Lists {
    fn marker(&mut self, id: &str, level: u8) -> Option<Marker> {
        let (list, starts) = self.numbers.get(id)?;
        let fallback = ListLevel {
            bullet: true,
            glyph: String::new(),
            start: 1,
        };
        let levels = self.levels.get(list);
        let info = levels
            .and_then(|levels| levels.get(&level))
            .unwrap_or(&fallback);
        if let Some((_, checked)) = info
            .glyph
            .chars()
            .next()
            .and_then(|glyph| BOXES.iter().find(|(known, _)| *known == glyph))
        {
            return Some(Marker::Task(*checked));
        }
        if info.bullet {
            return Some(Marker::Bullet);
        }
        // Lists made from one template count on, unless one starts over.
        let key = if starts.is_empty() {
            format!("list {list}")
        } else {
            format!("number {id}")
        };
        let start = starts.get(&level).copied().unwrap_or(info.start);
        let counters = self.counters.entry(key).or_default();
        let counter = &mut counters[usize::from(level)];
        // Zero means that nothing was counted yet; the value is one too high.
        *counter = if *counter == 0 {
            start.saturating_add(1)
        } else {
            counter.saturating_add(1)
        };
        let number = *counter - 1;
        counters[usize::from(level) + 1..].fill(0);
        Some(Marker::Number(number))
    }
}

/// Lines of code that follow each other are one block.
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

/// A field such as HYPERLINK, spread over several runs.
#[derive(Default)]
struct Fields {
    /// One entry per open field: its instruction, and whether its result began.
    open: Vec<(String, bool)>,
}

impl Fields {
    fn link(&self) -> Option<String> {
        self.open.iter().rev().find_map(|(instruction, shown)| {
            if !*shown {
                return None;
            }
            let rest = instruction.trim().strip_prefix("HYPERLINK")?.trim_start();
            if rest.starts_with('\\') {
                return None;
            }
            let target = match rest.strip_prefix('"') {
                Some(quoted) => quoted.split('"').next()?,
                None => rest.split_whitespace().next()?,
            };
            link_target(target)
        })
    }

    fn in_instruction(&self) -> bool {
        self.open.iter().any(|(_, shown)| !shown)
    }
}

impl Word<'_, '_> {
    fn style_name(&self, paragraph: &Element) -> &str {
        paragraph
            .at(&["pPr", "pStyle"])
            .and_then(|style| style.attr("val"))
            .and_then(|id| self.styles.get(id))
            .map_or("", |style| style.name.as_str())
    }

    /// Look something up in a style and the ones it builds on.
    fn inherited<T>(&self, id: &str, get: impl Fn(&StyleInfo) -> Option<T>) -> Option<T> {
        let mut id = Some(id);
        for _ in 0..12 {
            let style = self.styles.get(id?)?;
            if let Some(found) = get(style) {
                return Some(found);
            }
            id = style.based_on.as_deref();
        }
        None
    }

    fn blocks(
        &mut self,
        parent: &Element,
        relationships: &Relationships,
        blocks: &mut Vec<Block>,
    ) -> Result<()> {
        for element in parent.all() {
            match &*element.name {
                "p" => self.paragraph(element, relationships, blocks)?,
                "tbl" => self.table(element, relationships, blocks)?,
                "sdt" => {
                    let contents = element
                        .at(&["sdtPr", "docPartObj", "docPartGallery"])
                        .and_then(|gallery| gallery.attr("val"))
                        == Some("Table of Contents");
                    if contents {
                        self.document.losses.add(Loss::Contents);
                    } else if let Some(content) = element.child("sdtContent") {
                        self.blocks(content, relationships, blocks)?;
                    }
                }
                "del" | "moveFrom" => self.document.losses.add(Loss::Changes),
                "ins" | "moveTo" => {
                    self.document.losses.add(Loss::Changes);
                    self.blocks(element, relationships, blocks)?;
                }
                "sectPr" | "pPr" | "tcPr" | "sdtPr" => {}
                "altChunk" => self.document.losses.add(Loss::Embedded),
                _ => self.blocks(element, relationships, blocks)?,
            }
        }
        Ok(())
    }

    fn paragraph(
        &mut self,
        paragraph: &Element,
        relationships: &Relationships,
        blocks: &mut Vec<Block>,
    ) -> Result<()> {
        let properties = paragraph.child("pPr");
        let style_id = properties
            .and_then(|properties| properties.child("pStyle"))
            .and_then(|style| style.attr("val"))
            .unwrap_or_default()
            .to_owned();
        let name = self.style_name(paragraph).to_owned();
        if name
            .strip_prefix("toc ")
            .is_some_and(|level| level.parse::<u8>().is_ok())
        {
            self.document.losses.add(Loss::Contents);
            return Ok(());
        }
        let mut spans = Vec::new();
        let mut boxes = Vec::new();
        let base = Style {
            code: self
                .inherited(&style_id, |style| style.run.mono)
                .unwrap_or(false),
            ..Style::default()
        };
        self.runs(
            paragraph,
            relationships,
            &base,
            &mut Fields::default(),
            &mut spans,
            &mut boxes,
        )?;

        let outline = properties
            .and_then(|properties| properties.child("outlineLvl"))
            .and_then(|level| level.number("val"))
            .and_then(|level| u8::try_from(level).ok())
            .or_else(|| self.inherited(&style_id, |style| style.outline))
            .filter(|level| *level < 9);
        let list = properties
            .and_then(list_of)
            .or_else(|| self.inherited(&style_id, |style| style.list.clone()));
        let block = if model::is_blank(&spans) {
            None
        } else if name == "title" {
            Some(Block::Heading(1, spans))
        } else if let Some(level) = outline {
            Some(Block::Heading(level + 1 + u8::from(self.has_title), spans))
        } else if let Some(marker) = task_marker(&mut spans) {
            let level = list.and_then(|(_, level)| level).unwrap_or(0);
            Some(Block::Item {
                level,
                marker,
                spans,
            })
        } else if let Some((id, level)) = list.filter(|(id, _)| id != "0") {
            // "List Bullet 3" is the third level even when the file only says so by name.
            let level = level.unwrap_or_else(|| {
                name.strip_prefix("list ")
                    .and_then(|name| name.rsplit(' ').next())
                    .and_then(|digit| digit.parse::<u8>().ok())
                    .map_or(0, |digit| digit.saturating_sub(1).min(8))
            });
            let marker = self.lists.marker(&id, level).unwrap_or(Marker::Bullet);
            Some(Block::Item {
                level,
                marker,
                spans,
            })
        } else if is_code(&spans) {
            Some(Block::Code(
                spans
                    .iter()
                    .map(|span| match &span.content {
                        Content::Text(text) => text.as_str(),
                        _ => "\n",
                    })
                    .collect(),
            ))
        } else if name.contains("quote") {
            Some(Block::Quote(spans))
        } else {
            Some(Block::Paragraph(spans))
        };
        blocks.extend(block);
        for inner in boxes {
            self.blocks(inner, relationships, blocks)?;
        }
        Ok(())
    }

    /// Collect the text of `parent`. Text boxes found on the way go to `boxes`.
    fn runs<'e>(
        &mut self,
        parent: &'e Element,
        relationships: &Relationships,
        style: &Style,
        fields: &mut Fields,
        spans: &mut Spans,
        boxes: &mut Vec<&'e Element>,
    ) -> Result<()> {
        for element in parent.all() {
            match &*element.name {
                "pPr" | "rPr" | "sdtPr" => {}
                "r" => self.run(element, relationships, style, fields, spans, boxes)?,
                "hyperlink" => {
                    let link = element
                        .attr("r:id")
                        .and_then(|id| relationships.get(id))
                        .filter(|relationship| relationship.external)
                        .and_then(|relationship| link_target(&relationship.target));
                    if link.is_none() && element.attr("anchor").is_some() {
                        self.document.losses.add(Loss::InternalLink);
                    }
                    let style = Style {
                        link,
                        ..style.clone()
                    };
                    self.runs(element, relationships, &style, fields, spans, boxes)?;
                }
                "fldSimple" => {
                    fields
                        .open
                        .push((element.attr("instr").unwrap_or_default().to_owned(), true));
                    self.runs(element, relationships, style, fields, spans, boxes)?;
                    fields.open.pop();
                }
                "del" | "moveFrom" => self.document.losses.add(Loss::Changes),
                "ins" | "moveTo" => {
                    self.document.losses.add(Loss::Changes);
                    self.runs(element, relationships, style, fields, spans, boxes)?;
                }
                "oMath" => {
                    self.document.losses.add(Loss::Equation);
                    spans.push(Span::text(element.text(), style));
                }
                _ => self.runs(element, relationships, style, fields, spans, boxes)?,
            }
        }
        Ok(())
    }

    fn run<'e>(
        &mut self,
        run: &'e Element,
        relationships: &Relationships,
        outer: &Style,
        fields: &mut Fields,
        spans: &mut Spans,
        boxes: &mut Vec<&'e Element>,
    ) -> Result<()> {
        let properties = run.child("rPr");
        let own = run_marks(properties);
        let named = properties
            .and_then(|properties| properties.child("rStyle"))
            .and_then(|style| style.attr("val"))
            .unwrap_or_default();
        let mark = |own: Option<bool>, get: fn(&RunMarks) -> Option<bool>| {
            own.or_else(|| self.inherited(named, |style| get(&style.run)))
        };
        if mark(own.hidden, |marks| marks.hidden) == Some(true) {
            return Ok(());
        }
        let position = properties
            .and_then(|properties| properties.child("vertAlign"))
            .and_then(|position| position.attr("val"));
        let mut style = Style {
            bold: mark(own.bold, |marks| marks.bold).unwrap_or(outer.bold),
            italic: mark(own.italic, |marks| marks.italic).unwrap_or(outer.italic),
            strike: mark(own.strike, |marks| marks.strike).unwrap_or(outer.strike),
            code: mark(own.mono, |marks| marks.mono).unwrap_or(outer.code),
            sup: position == Some("superscript"),
            sub: position == Some("subscript"),
            link: outer.link.clone(),
        };
        for element in run.all() {
            match &*element.name {
                "fldChar" => match element.attr("fldCharType") {
                    Some("begin") => fields.open.push((String::new(), false)),
                    Some("separate") => {
                        if let Some(field) = fields.open.last_mut() {
                            field.1 = true;
                        }
                    }
                    _ => {
                        fields.open.pop();
                    }
                },
                "instrText" => {
                    if let Some(field) = fields.open.last_mut() {
                        field.0.push_str(&element.text());
                    }
                }
                _ if fields.in_instruction() => {}
                "t" => {
                    if style.link.is_none() {
                        style.link = fields.link();
                    }
                    spans.push(Span::text(element.text(), &style));
                }
                "tab" => spans.push(Span::text(if style.code { "\t" } else { " " }, &style)),
                "noBreakHyphen" => spans.push(Span::text("\u{2011}", &style)),
                "br" | "cr" => {
                    if !matches!(element.attr("type"), Some("page" | "column")) {
                        spans.push(Span::line_break());
                    }
                }
                "footnoteReference" | "endnoteReference" => {
                    if let Some(id) = element.attr("id") {
                        let count = self.notes.len();
                        let key = (&*element.name == "endnoteReference", id.to_owned());
                        let index = *self.notes.entry(key).or_insert(count);
                        spans.push(Span {
                            content: Content::Footnote(index),
                            style: Style::default(),
                        });
                    }
                }
                "drawing" | "pict" | "object" | "AlternateContent" => {
                    self.drawing(element, relationships, &style, spans, boxes);
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn drawing<'e>(
        &mut self,
        drawing: &'e Element,
        relationships: &Relationships,
        style: &Style,
        spans: &mut Spans,
        boxes: &mut Vec<&'e Element>,
    ) {
        let found = boxes.len();
        drawing.collect("txbxContent", boxes);
        let mut pictures = Vec::new();
        drawing.collect("blip", &mut pictures);
        drawing.collect("imagedata", &mut pictures);
        let alt = drawing
            .find("docPr")
            .and_then(|properties| properties.attr("descr"))
            .unwrap_or_default();
        if drawing.find("OLEObject").is_some() {
            self.document.losses.add(Loss::Embedded);
        }
        if pictures.is_empty() && boxes.len() == found {
            self.document.losses.add(Loss::Drawing);
        }
        for picture in pictures {
            let Some(relationship) = picture
                .attr("r:embed")
                .or_else(|| picture.attr("r:id"))
                .and_then(|id| relationships.get(id))
                .filter(|relationship| !relationship.external)
            else {
                self.document.losses.add(Loss::Picture);
                continue;
            };
            let target = &relationship.target;
            let package = &mut *self.package;
            if let Some(index) = self
                .document
                .images
                .add(target, &mut self.document.losses, || {
                    package.read(target, MAX_IMAGE_BYTES)
                })
            {
                spans.push(Span {
                    content: Content::Image {
                        index,
                        alt: alt.to_owned(),
                    },
                    style: Style {
                        link: style.link.clone(),
                        ..Style::default()
                    },
                });
            }
        }
    }

    fn table(
        &mut self,
        table: &Element,
        relationships: &Relationships,
        blocks: &mut Vec<Block>,
    ) -> Result<()> {
        let mut rows = Vec::new();
        let mut elements = Vec::new();
        collect_through(table, "tr", &mut elements);
        for row in elements {
            let mut cells = Vec::new();
            let mut found = Vec::new();
            collect_through(row, "tc", &mut found);
            for cell in found {
                let properties = cell.child("tcPr");
                let span = properties
                    .and_then(|properties| properties.child("gridSpan"))
                    .and_then(|span| span.number("val"))
                    .unwrap_or(1)
                    .clamp(1, 63);
                let continues = properties
                    .and_then(|properties| properties.child("vMerge"))
                    .is_some_and(|merge| merge.attr("val") != Some("restart"));
                let mut inner = Vec::new();
                if !continues {
                    self.blocks(cell, relationships, &mut inner)?;
                }
                if span > 1 || continues {
                    self.document.losses.add(Loss::MergedCells);
                }
                cells.push(join_code(inner));
                cells.extend((1..span).map(|_| Vec::new()));
            }
            rows.push(cells);
        }
        push_table(rows, &mut self.document.losses, blocks);
        Ok(())
    }
}

/// Children with this name, also inside content controls and custom XML.
fn collect_through<'e>(parent: &'e Element, name: &str, into: &mut Vec<&'e Element>) {
    for element in parent.all() {
        match &*element.name {
            found if found == name => into.push(element),
            "sdt" | "sdtContent" | "customXml" | "ins" => collect_through(element, name, into),
            _ => {}
        }
    }
}

/// Add a table. A single cell is a frame around text, not a table.
pub fn push_table(
    mut rows: Vec<Vec<Vec<Block>>>,
    losses: &mut super::model::Losses,
    blocks: &mut Vec<Block>,
) {
    if rows.len() == 1 && rows[0].len() == 1 {
        blocks.extend(rows.remove(0).remove(0));
        return;
    }
    let rows: Vec<Vec<model::Cell>> = rows
        .into_iter()
        .map(|row| {
            row.into_iter()
                .map(|cell| model::cell_of(cell, losses))
                .collect()
        })
        .collect();
    if rows.iter().flatten().any(|cell| !cell.is_empty()) {
        blocks.push(Block::Table(rows));
    }
}

/// A paragraph that starts with a check box, as Word's own check boxes do.
pub fn task_marker(spans: &mut Spans) -> Option<Marker> {
    let first = spans.iter_mut().find(|span| match &span.content {
        Content::Text(text) => !text.trim().is_empty(),
        _ => true,
    })?;
    let Content::Text(text) = &mut first.content else {
        return None;
    };
    let start = text.trim_start();
    let glyph = start.chars().next()?;
    let (_, checked) = BOXES.iter().find(|(known, _)| *known == glyph)?;
    *text = start[glyph.len_utf8()..].trim_start().to_owned();
    Some(Marker::Task(*checked))
}

/// Whether everything in the paragraph is in a typewriter font.
pub fn is_code(spans: &[Span]) -> bool {
    spans.iter().all(|span| match &span.content {
        Content::Text(text) => span.style.code || text.trim().is_empty(),
        Content::Break => true,
        _ => false,
    })
}

/// Whether a part has any text at all, for parts that are only reported.
pub fn has_text(element: &Element) -> bool {
    element.children.iter().any(|node| match node {
        Node::Text(text) => !text.trim().is_empty(),
        Node::Element(element) => has_text(element),
    })
}
