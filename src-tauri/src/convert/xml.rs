//! A small, bounded XML tree. Document type declarations are refused, so there
//! are no entities to expand; size, depth and element count are capped.

use super::{ConvertError, Result};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use std::collections::HashMap;
use std::rc::Rc;

const MAX_DEPTH: usize = 200;
const MAX_NODES: usize = 2_000_000;

pub enum Node {
    Element(Element),
    Text(String),
}

/// `name` has no namespace prefix; attributes keep theirs.
pub struct Element {
    pub name: Rc<str>,
    attributes: Vec<(Rc<str>, String)>,
    pub children: Vec<Node>,
}

impl Element {
    /// An attribute by its full name, or by its name without a prefix.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(key, _)| &**key == name)
            .or_else(|| {
                self.attributes
                    .iter()
                    .find(|(key, _)| key.rsplit_once(':').is_some_and(|(_, local)| local == name))
            })
            .map(|(_, value)| value.as_str())
    }

    pub fn number(&self, name: &str) -> Option<usize> {
        self.attr(name)?.trim().parse().ok()
    }

    pub fn all(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|node| match node {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        })
    }

    pub fn elements<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Element> {
        self.all().filter(move |element| &*element.name == name)
    }

    pub fn child(&self, name: &str) -> Option<&Element> {
        self.all().find(|element| &*element.name == name)
    }

    /// Follow child names downwards.
    pub fn at(&self, path: &[&str]) -> Option<&Element> {
        path.iter()
            .try_fold(self, |element, name| element.child(name))
    }

    /// The first element with this name anywhere below.
    pub fn find(&self, name: &str) -> Option<&Element> {
        self.all().find_map(|element| {
            if &*element.name == name {
                Some(element)
            } else {
                element.find(name)
            }
        })
    }

    pub fn collect<'a>(&'a self, name: &str, into: &mut Vec<&'a Element>) {
        for element in self.all() {
            if &*element.name == name {
                into.push(element);
            } else {
                element.collect(name, into);
            }
        }
    }

    /// All text below, as written.
    pub fn text(&self) -> String {
        let mut text = String::new();
        self.push_text(&mut text);
        text
    }

    fn push_text(&self, into: &mut String) {
        for node in &self.children {
            match node {
                Node::Text(text) => into.push_str(text),
                Node::Element(element) => element.push_text(into),
            }
        }
    }
}

#[derive(Default)]
struct Names(HashMap<String, Rc<str>>);

impl Names {
    fn get(&mut self, name: &str) -> Rc<str> {
        if let Some(known) = self.0.get(name) {
            return known.clone();
        }
        let shared: Rc<str> = name.into();
        self.0.insert(name.to_owned(), shared.clone());
        shared
    }
}

fn open(start: &BytesStart<'_>, names: &mut Names) -> Result<Element> {
    let mut attributes = Vec::new();
    for attribute in start.attributes() {
        let attribute = attribute.map_err(|_| ConvertError::damaged())?;
        let value = attribute
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|_| ConvertError::damaged())?;
        attributes.push((names.get(attribute.key.as_ref()), value.into_owned()));
    }
    Ok(Element {
        name: names.get(start.local_name().as_ref()),
        attributes,
        children: Vec::new(),
    })
}

fn push_text(stack: &mut [Element], text: &str) {
    let Some(parent) = stack.last_mut() else {
        return;
    };
    if let Some(Node::Text(existing)) = parent.children.last_mut() {
        existing.push_str(text);
    } else if !text.is_empty() {
        parent.children.push(Node::Text(text.to_owned()));
    }
}

pub fn parse(bytes: &[u8]) -> Result<Element> {
    let text = super::text::decode(bytes);
    let mut reader = Reader::from_str(&text);
    let mut names = Names::default();
    let mut stack: Vec<Element> = Vec::new();
    let mut count = 0;
    loop {
        let event = reader.read_event().map_err(|_| ConvertError::damaged())?;
        let closed = match event {
            Event::Start(start) => {
                count += 1;
                if stack.len() >= MAX_DEPTH || count > MAX_NODES {
                    return Err(ConvertError::too_large());
                }
                stack.push(open(&start, &mut names)?);
                None
            }
            Event::Empty(start) => {
                count += 1;
                if count > MAX_NODES {
                    return Err(ConvertError::too_large());
                }
                Some(open(&start, &mut names)?)
            }
            Event::End(_) => stack.pop(),
            Event::Text(text) => {
                push_text(&mut stack, &text.xml_content(XmlVersion::Implicit1_0));
                None
            }
            Event::CData(text) => {
                push_text(&mut stack, &text.xml_content(XmlVersion::Implicit1_0));
                None
            }
            Event::GeneralRef(reference) => {
                let character = match reference
                    .resolve_char_ref()
                    .map_err(|_| ConvertError::damaged())?
                {
                    Some(character) => Some(character),
                    None => match reference.xml_content(XmlVersion::Implicit1_0).as_ref() {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" => Some('\''),
                        _ => None,
                    },
                };
                let character = character.ok_or_else(ConvertError::damaged)?;
                push_text(&mut stack, character.encode_utf8(&mut [0; 4]));
                None
            }
            // Office never writes one; it is how entity expansion attacks start.
            Event::DocType(_) => return Err(ConvertError::damaged()),
            Event::Eof => return Err(ConvertError::damaged()),
            _ => None,
        };
        if let Some(element) = closed {
            match stack.last_mut() {
                // The compatibility copy of content that was already read.
                Some(_) if &*element.name == "Fallback" => {}
                Some(parent) => parent.children.push(Node::Element(element)),
                None => return Ok(element),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_text_references_and_prefixed_attributes() {
        let root = parse(
            "\u{feff}<a:r xmlns:a='u' id='1' r:id='2'>x &amp; <b>&#8364;</b><![CDATA[<y>]]></a:r>"
                .as_bytes(),
        )
        .unwrap();
        assert_eq!(&*root.name, "r");
        assert_eq!(root.text(), "x & €<y>");
        assert_eq!((root.attr("id"), root.attr("r:id")), (Some("1"), Some("2")));
    }

    #[test]
    fn entity_declarations_nesting_and_broken_markup_are_refused() {
        let laughs = "<!DOCTYPE a [<!ENTITY a \"aaaa\"><!ENTITY b \"&a;&a;\">]><a>&b;</a>";
        assert!(parse(laughs.as_bytes()).is_err());
        assert!(parse(b"<a>&unknown;</a>").is_err());
        assert!(parse(b"<a><b></a>").is_err());
        assert!(parse(b"<a>").is_err());
        assert!(parse(b"").is_err());
        let deep = "<a>".repeat(5000) + &"</a>".repeat(5000);
        assert!(parse(deep.as_bytes()).is_err());
    }
}
