//! Bounded access to the zip packages Office and OpenDocument files are.
//!
//! A package is untrusted. Before any part is parsed every entry is inflated
//! once into a counter, so the limits hold for the bytes that really come out
//! and not for what the headers claim. Entry names are only ever compared, never
//! used as paths on disk.

use super::xml::{self, Element};
use super::{ConvertError, Result};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

const MAX_ENTRIES: usize = 10_000;
/// Everything in one package, inflated.
const MAX_INFLATED: u64 = 320 * 1024 * 1024;
/// One XML part, which is held in memory as a tree.
const MAX_XML_PART: u64 = 64 * 1024 * 1024;
/// Repetitive sheets compress well, but not beyond this.
const MAX_RATIO: u64 = 250;
/// Below this size a high ratio is harmless.
const RATIO_FLOOR: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy)]
pub struct Limits {
    pub entries: usize,
    pub inflated: u64,
    pub ratio: u64,
    pub ratio_floor: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            entries: MAX_ENTRIES,
            inflated: MAX_INFLATED,
            ratio: MAX_RATIO,
            ratio_floor: RATIO_FLOOR,
        }
    }
}

pub struct Package<'a> {
    archive: ZipArchive<Cursor<&'a [u8]>>,
}

pub struct Relationship {
    pub target: String,
    pub external: bool,
    pub kind: String,
}

impl<'a> Package<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Self> {
        Self::open_within(bytes, Limits::default())
    }

    pub fn open_within(bytes: &'a [u8], limits: Limits) -> Result<Self> {
        // Office puts password-protected documents in an old-style container.
        if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            return Err(ConvertError::new(
                "This file is protected with a password or saved in an older format. Open it in the app it was made with, save it without a password in the current format, and try again.",
            ));
        }
        let mut archive =
            ZipArchive::new(Cursor::new(bytes)).map_err(|_| ConvertError::damaged())?;
        if archive.len() > limits.entries {
            return Err(ConvertError::too_large());
        }
        let ceiling = limits
            .inflated
            .min((bytes.len() as u64).saturating_mul(limits.ratio))
            .max(limits.ratio_floor.min(limits.inflated));
        let mut total = 0;
        for index in 0..archive.len() {
            let entry = archive.by_index(index).map_err(|error| match error {
                zip::result::ZipError::UnsupportedArchive(_) => ConvertError::protected(),
                _ => ConvertError::damaged(),
            })?;
            total += std::io::copy(&mut entry.take(ceiling - total + 1), &mut std::io::sink())
                .map_err(|_| ConvertError::damaged())?;
            if total > ceiling {
                return Err(ConvertError::too_large());
            }
        }
        Ok(Self { archive })
    }

    pub fn names(&self) -> Vec<String> {
        self.archive
            .file_names()
            .filter_map(|name| name.ok().map(|name| name.into_owned()))
            .collect()
    }

    pub fn has(&self, name: &str) -> bool {
        self.archive.index_for_name(name).is_some()
    }

    /// The bytes of a part, or `None` when it does not exist or exceeds `limit`.
    pub fn read(&mut self, name: &str, limit: u64) -> Option<Vec<u8>> {
        let entry = self.archive.by_name(name).ok()?;
        let mut bytes = Vec::new();
        entry.take(limit + 1).read_to_end(&mut bytes).ok()?;
        (bytes.len() as u64 <= limit).then_some(bytes)
    }

    /// An optional XML part.
    pub fn xml(&mut self, name: &str) -> Result<Option<Element>> {
        if !self.has(name) {
            return Ok(None);
        }
        let bytes = self
            .read(name, MAX_XML_PART)
            .ok_or_else(ConvertError::too_large)?;
        xml::parse(&bytes).map(Some)
    }

    pub fn required_xml(&mut self, name: &str) -> Result<Element> {
        self.xml(name)?.ok_or_else(ConvertError::damaged)
    }

    /// Relationships of `part`, with internal targets resolved to entry names.
    pub fn relationships(&mut self, part: &str) -> Result<HashMap<String, Relationship>> {
        let (folder, file) = part.rsplit_once('/').unwrap_or(("", part));
        let name = if folder.is_empty() {
            format!("_rels/{file}.rels")
        } else {
            format!("{folder}/_rels/{file}.rels")
        };
        let mut found = HashMap::new();
        let Some(root) = self.xml(&name)? else {
            return Ok(found);
        };
        for item in root.elements("Relationship") {
            let (Some(id), Some(target)) = (item.attr("Id"), item.attr("Target")) else {
                continue;
            };
            let external = item.attr("TargetMode") == Some("External");
            found.insert(
                id.to_owned(),
                Relationship {
                    target: if external {
                        target.to_owned()
                    } else {
                        resolve(folder, target)
                    },
                    external,
                    kind: item
                        .attr("Type")
                        .and_then(|kind| kind.rsplit('/').next())
                        .unwrap_or_default()
                        .to_owned(),
                },
            );
        }
        Ok(found)
    }
}

/// Resolve a relationship target against the folder of its part. The result is
/// only looked up among entry names, so leaving the package finds nothing.
fn resolve(folder: &str, target: &str) -> String {
    let mut parts: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        folder.split('/').filter(|part| !part.is_empty()).collect()
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

#[cfg(test)]
mod tests {
    use super::super::tests::zip_of;
    use super::*;

    #[test]
    fn targets_resolve_inside_the_package_only() {
        assert_eq!(resolve("ppt/slides", "../media/a.png"), "ppt/media/a.png");
        assert_eq!(resolve("word", "/word/media/a.png"), "word/media/a.png");
        assert_eq!(resolve("word", "../../../etc/passwd"), "etc/passwd");
    }

    #[test]
    fn bombs_and_crowded_or_broken_packages_are_refused() {
        let zeros = vec![b' '; 4 * 1024 * 1024];
        let bomb = zip_of(&[("word/document.xml", &zeros)]);
        let limits = Limits {
            entries: 3,
            inflated: 1024 * 1024 * 1024,
            ratio: 100,
            ratio_floor: 1024 * 1024,
        };
        assert!(bomb.len() < 20_000);
        assert!(Package::open_within(&bomb, limits).is_err());
        assert!(
            Package::open(&bomb).is_ok(),
            "small files may compress well"
        );
        let crowded = zip_of(&[("a", b"1"), ("b", b"1"), ("c", b"1"), ("d", b"1")]);
        assert!(Package::open_within(&crowded, limits).is_err());
        assert!(Package::open(b"PK\x03\x04 broken").is_err());
        let locked = Package::open(&[0xD0, 0xCF, 0x11, 0xE0, 0, 0])
            .err()
            .unwrap();
        assert!(locked.to_string().contains("password"));
    }
}
