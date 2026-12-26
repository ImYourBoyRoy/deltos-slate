//! PowerPoint presentations (.pptx): one section per slide.

use super::model::{
    Block, Content, Document, Loss, MAX_IMAGE_BYTES, Marker, Span, Spans, Style, is_blank,
    link_target,
};
use super::package::{Package, Relationship};
use super::word::{is_mono, push_table};
use super::xml::Element;
use super::{ConvertError, Result};
use std::collections::HashMap;

const MAX_SLIDES: usize = 2000;

struct Deck<'p, 'a> {
    package: &'p mut Package<'a>,
    document: Document,
}

/// What one slide holds, in reading order.
#[derive(Default)]
struct Slide {
    title: Spans,
    blocks: Vec<Block>,
}

pub fn read(package: &mut Package<'_>, title: &str) -> Result<Document> {
    let main = package
        .relationships("")?
        .into_values()
        .find(|relationship| relationship.kind == "officeDocument")
        .map(|relationship| relationship.target)
        .ok_or_else(ConvertError::damaged)?;
    let root = package.required_xml(&main)?;
    let relationships = package.relationships(&main)?;
    let mut deck = Deck {
        package,
        document: Document::new(title),
    };
    deck.document
        .blocks
        .push(Block::Heading(1, vec![Span::plain(title)]));
    let slides: Vec<&str> = root
        .child("sldIdLst")
        .into_iter()
        .flat_map(|list| list.elements("sldId"))
        .filter_map(|slide| relationships.get(slide.attr("r:id")?))
        .map(|relationship| relationship.target.as_str())
        .take(MAX_SLIDES)
        .collect();
    for (index, part) in slides.iter().enumerate() {
        let Some(root) = deck.package.xml(part)? else {
            deck.document.losses.add(Loss::Damaged);
            continue;
        };
        if matches!(root.attr("show"), Some("0" | "false")) {
            deck.document.losses.add(Loss::HiddenSlide);
            continue;
        }
        deck.slide(&root, part, index + 1)?;
    }
    Ok(deck.document)
}

/// Add one slide to `document`; shared with OpenDocument presentations.
pub fn push_slide(
    document: &mut Document,
    number: usize,
    title: Spans,
    blocks: Vec<Block>,
    speaker: Vec<Block>,
) {
    let title = if is_blank(&title) {
        vec![Span::plain(format!("Slide {number}"))]
    } else {
        title
            .into_iter()
            .map(|mut span| {
                if span.content == Content::Break {
                    span = Span::plain(" ");
                }
                span
            })
            .collect()
    };
    document.blocks.push(Block::Heading(2, title));
    document.blocks.extend(blocks);
    let mut notes: Spans = Vec::new();
    for block in speaker {
        let (Block::Paragraph(spans) | Block::Item { spans, .. }) = block else {
            continue;
        };
        if is_blank(&spans) {
            continue;
        }
        if notes.is_empty() {
            let bold = Style {
                bold: true,
                ..Style::default()
            };
            notes.push(Span::text("Notes:", &bold));
            notes.push(Span::plain(" "));
        } else {
            notes.push(Span::line_break());
        }
        notes.extend(spans);
    }
    if !notes.is_empty() {
        document.blocks.push(Block::Quote(notes));
    }
}

impl Deck<'_, '_> {
    fn slide(&mut self, root: &Element, part: &str, number: usize) -> Result<()> {
        let relationships = self.package.relationships(part)?;
        let mut slide = Slide::default();
        if let Some(tree) = root.at(&["cSld", "spTree"]) {
            self.shapes(tree, &relationships, &mut slide);
        }
        if relationships
            .values()
            .any(|relationship| relationship.kind == "comments")
        {
            self.document.losses.add(Loss::Comments);
        }
        let notes = relationships
            .values()
            .find(|relationship| relationship.kind == "notesSlide")
            .map(|relationship| relationship.target.clone());
        let mut speaker = Vec::new();
        if let Some(name) = notes
            && let Some(root) = self.package.xml(&name)?
            && let Some(tree) = root.at(&["cSld", "spTree"])
        {
            let relationships = self.package.relationships(&name)?;
            for shape in tree.elements("sp") {
                if placeholder(shape).is_some_and(|(kind, _)| kind == "body")
                    && let Some(text) = shape.child("txBody")
                {
                    paragraphs(
                        text,
                        false,
                        &relationships,
                        &mut self.document,
                        &mut speaker,
                    );
                }
            }
        }
        push_slide(
            &mut self.document,
            number,
            slide.title,
            slide.blocks,
            speaker,
        );
        Ok(())
    }

    fn shapes(
        &mut self,
        tree: &Element,
        relationships: &HashMap<String, Relationship>,
        slide: &mut Slide,
    ) {
        for shape in tree.all() {
            match &*shape.name {
                "sp" => {
                    let place = placeholder(shape);
                    let kind = place.map_or("", |(kind, _)| kind);
                    let Some(text) = shape.child("txBody") else {
                        continue;
                    };
                    match kind {
                        "sldNum" | "dt" | "ftr" | "hdr" => {}
                        "title" | "ctrTitle" if is_blank(&slide.title) => {
                            let mut blocks = Vec::new();
                            paragraphs(text, false, relationships, &mut self.document, &mut blocks);
                            for block in blocks {
                                let (Block::Paragraph(spans) | Block::Item { spans, .. }) = block
                                else {
                                    continue;
                                };
                                if !slide.title.is_empty() {
                                    slide.title.push(Span::plain(" "));
                                }
                                slide.title.extend(spans);
                            }
                        }
                        _ => {
                            // Content placeholders have bullets unless they say
                            // otherwise; free text boxes only when they say so.
                            let bullets = place.is_some() && matches!(kind, "body" | "obj" | "");
                            paragraphs(
                                text,
                                bullets,
                                relationships,
                                &mut self.document,
                                &mut slide.blocks,
                            );
                        }
                    }
                }
                "grpSp" => self.shapes(shape, relationships, slide),
                "pic" => self.picture(shape, relationships, slide),
                "graphicFrame" => {
                    if let Some(table) = shape.find("tbl") {
                        self.table(table, relationships, slide);
                    } else {
                        let kind = if shape.find("oleObj").is_some() {
                            Loss::Embedded
                        } else {
                            Loss::Drawing
                        };
                        self.document.losses.add(kind);
                    }
                }
                "AlternateContent" => {
                    if let Some(choice) = shape.child("Choice") {
                        self.shapes(choice, relationships, slide);
                    }
                }
                _ => {}
            }
        }
    }

    fn picture(
        &mut self,
        picture: &Element,
        relationships: &HashMap<String, Relationship>,
        slide: &mut Slide,
    ) {
        if picture.find("videoFile").is_some() || picture.find("audioFile").is_some() {
            self.document.losses.add(Loss::Video);
        }
        let Some(target) = picture
            .find("blip")
            .and_then(|blip| blip.attr("r:embed"))
            .and_then(|id| relationships.get(id))
            .filter(|relationship| !relationship.external)
            .map(|relationship| relationship.target.clone())
        else {
            self.document.losses.add(Loss::Picture);
            return;
        };
        let package = &mut *self.package;
        let losses = &mut self.document.losses;
        let index = self
            .document
            .images
            .add(&target, losses, || package.read(&target, MAX_IMAGE_BYTES));
        let alt = picture
            .find("cNvPr")
            .and_then(|properties| properties.attr("descr"))
            .unwrap_or_default();
        if let Some(index) = index {
            slide.blocks.push(Block::Paragraph(vec![Span {
                content: Content::Image {
                    index,
                    alt: alt.to_owned(),
                },
                style: Style::default(),
            }]));
        }
    }

    fn table(
        &mut self,
        table: &Element,
        relationships: &HashMap<String, Relationship>,
        slide: &mut Slide,
    ) {
        let mut rows = Vec::new();
        for row in table.elements("tr") {
            let mut cells = Vec::new();
            for cell in row.elements("tc") {
                let mut blocks = Vec::new();
                let covered = ["hMerge", "vMerge"]
                    .iter()
                    .any(|name| matches!(cell.attr(name), Some("1" | "true")));
                if covered {
                    self.document.losses.add(Loss::MergedCells);
                } else if let Some(text) = cell.child("txBody") {
                    paragraphs(text, false, relationships, &mut self.document, &mut blocks);
                }
                cells.push(blocks);
            }
            rows.push(cells);
        }
        push_table(rows, &mut self.document.losses, &mut slide.blocks);
    }
}

/// Kind and index of the placeholder a shape fills.
fn placeholder(shape: &Element) -> Option<(&str, Option<&str>)> {
    let place = shape.at(&["nvSpPr", "nvPr", "ph"])?;
    Some((place.attr("type").unwrap_or_default(), place.attr("idx")))
}

fn paragraphs(
    text: &Element,
    bullets: bool,
    relationships: &HashMap<String, Relationship>,
    document: &mut Document,
    blocks: &mut Vec<Block>,
) {
    let mut counters = [0_u32; 9];
    for paragraph in text.elements("p") {
        let properties = paragraph.child("pPr");
        let level = properties
            .and_then(|properties| properties.number("lvl"))
            .unwrap_or(0)
            .min(8);
        let mut spans = Vec::new();
        for element in paragraph.all() {
            match &*element.name {
                "r" | "fld" => spans.push(run(element, relationships)),
                "br" => spans.push(Span::line_break()),
                "m" | "oMathPara" | "oMath" => {
                    document.losses.add(Loss::Equation);
                    spans.push(Span::plain(element.text()));
                }
                _ => {}
            }
        }
        if is_blank(&spans) {
            continue;
        }
        let has = |name: &str| properties.and_then(|properties| properties.child(name));
        let marker = if let Some(numbered) = has("buAutoNum") {
            let start = numbered.number("startAt").unwrap_or(1) as u32;
            counters[level] = if counters[level] == 0 {
                start
            } else {
                counters[level].saturating_add(1)
            };
            Some(Marker::Number(counters[level]))
        } else {
            counters[level] = 0;
            let bullet = has("buChar").is_some() || has("buBlip").is_some();
            (bullet || (bullets && has("buNone").is_none())).then_some(Marker::Bullet)
        };
        counters[level + 1..].fill(0);
        blocks.push(match marker {
            Some(marker) => Block::Item {
                level: level as u8,
                marker,
                spans,
            },
            None => Block::Paragraph(spans),
        });
    }
}

fn run(run: &Element, relationships: &HashMap<String, Relationship>) -> Span {
    let text = run.child("t").map(Element::text).unwrap_or_default();
    let Some(properties) = run.child("rPr") else {
        return Span::plain(text);
    };
    let on = |name: &str| matches!(properties.attr(name), Some("1" | "true"));
    let offset = properties
        .attr("baseline")
        .and_then(|offset| offset.trim_end_matches('%').parse::<f64>().ok())
        .unwrap_or(0.0);
    Span::text(
        text,
        &Style {
            bold: on("b"),
            italic: on("i"),
            strike: matches!(properties.attr("strike"), Some("sngStrike" | "dblStrike")),
            code: properties
                .child("latin")
                .and_then(|font| font.attr("typeface"))
                .is_some_and(is_mono),
            sup: offset > 0.0,
            sub: offset < 0.0,
            link: properties
                .child("hlinkClick")
                .and_then(|link| relationships.get(link.attr("r:id")?))
                .filter(|relationship| relationship.external)
                .and_then(|relationship| link_target(&relationship.target)),
        },
    )
}
