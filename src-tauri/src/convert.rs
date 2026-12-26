//! Turn Office, OpenDocument and separated-value files into Markdown.
//!
//! Everything here is pure: bytes in, Markdown and pictures out. Files are
//! untrusted, so every reader works within fixed limits, asks for nothing on the
//! network, and runs nothing. The commands that use it are in
//! `convert_commands`.

pub mod google;
mod model;
mod numfmt;
mod odf;
mod package;
mod sheets;
mod slides;
pub mod text;
mod word;
mod xml;

pub use model::{MAX_IMAGE_BYTES, image_extension};

/// Why a file could not be converted, in words for the person who opened it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertError(String);

pub type Result<T> = std::result::Result<T, ConvertError>;

impl ConvertError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    fn damaged() -> Self {
        Self::new("This file is damaged, or it is not the kind of file its name says.")
    }

    fn too_large() -> Self {
        Self::new("This file is too large or too complex to convert.")
    }

    fn protected() -> Self {
        Self::new(
            "This file is protected with a password. Open it in the app it was made with, save a copy without a password, and open that.",
        )
    }
}

impl std::fmt::Display for ConvertError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConvertError {}

#[derive(Debug)]
pub struct Image {
    /// Its extension is the type the content was checked to be.
    pub name: String,
    pub bytes: Vec<u8>,
}

/// A file that goes with the document but is not a picture.
#[derive(Debug)]
pub struct ExtraFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Pictures and files are referred to as `assets/<name>`.
#[derive(Debug)]
pub struct Converted {
    pub title: String,
    pub markdown: String,
    pub images: Vec<Image>,
    pub files: Vec<ExtraFile>,
    /// What could not be carried over.
    pub notes: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Word,
    Excel,
    OldExcel,
    PowerPoint,
    OdfText,
    OdfSheet,
    OdfSlides,
    Separated,
    /// Converted by the webview, which has the sanitizer and the HTML reader.
    Html,
    /// A pointer to a document in Google Drive.
    GoogleStub,
}

impl Kind {
    pub fn of_name(name: &str) -> Option<Self> {
        Some(match text::extension(name).as_str() {
            "docx" | "docm" => Self::Word,
            "xlsx" | "xlsm" => Self::Excel,
            "xls" => Self::OldExcel,
            "pptx" | "pptm" | "ppsx" => Self::PowerPoint,
            "odt" => Self::OdfText,
            "ods" => Self::OdfSheet,
            "odp" => Self::OdfSlides,
            "csv" | "tsv" => Self::Separated,
            "html" | "htm" => Self::Html,
            "gdoc" | "gsheet" | "gslides" => Self::GoogleStub,
            _ => return None,
        })
    }

    /// The kind by name, corrected by what the file starts with: reports named
    /// `.xls` are often web pages, text, or files in the current format.
    pub fn of_file(name: &str, bytes: &[u8]) -> Option<Self> {
        let kind = Self::of_name(name)?;
        if !matches!(kind, Self::OldExcel | Self::Excel) {
            return Some(kind);
        }
        let start = text::decode(&bytes[..bytes.len().min(1024)]);
        let start = start.trim_start().to_ascii_lowercase();
        Some(if bytes.starts_with(b"PK") {
            Self::Excel
        } else if kind == Self::OldExcel && bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            Self::OldExcel
        } else if start.starts_with("<html") || start.starts_with("<!doctype html") {
            Self::Html
        } else if kind == Self::OldExcel && !bytes[..bytes.len().min(1024)].contains(&0) {
            Self::Separated
        } else {
            kind
        })
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Word => "Word document",
            Self::Excel | Self::OldExcel => "Excel spreadsheet",
            Self::PowerPoint => "PowerPoint presentation",
            Self::OdfText => "OpenDocument text",
            Self::OdfSheet => "OpenDocument spreadsheet",
            Self::OdfSlides => "OpenDocument presentation",
            Self::Separated => "Table (CSV)",
            Self::Html => "Web page",
            Self::GoogleStub => "Google document",
        }
    }
}

/// File name without folders and extension.
pub fn title_of(name: &str) -> String {
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    let title: String = stem
        .chars()
        .filter(|character| !character.is_control())
        .take(120)
        .collect();
    let title = title.trim();
    if title.is_empty() {
        "Document".into()
    } else {
        title.into()
    }
}

/// Convert one file. `name` gives its kind and title.
pub fn convert_document(name: &str, bytes: &[u8]) -> Result<Converted> {
    // The readers return errors; this is for a mistake in one of them.
    std::panic::catch_unwind(|| convert(name, bytes))
        .unwrap_or_else(|_| Err(ConvertError::damaged()))
}

fn convert(name: &str, bytes: &[u8]) -> Result<Converted> {
    let title = title_of(name);
    let kind = Kind::of_file(name, bytes)
        .ok_or_else(|| ConvertError::new("This kind of file cannot be converted."))?;
    if bytes.is_empty() {
        return Err(ConvertError::new("This file is empty."));
    }
    let mut document = match kind {
        Kind::Excel => return Ok(sheets::write(&title, sheets::read_xlsx(bytes)?)),
        Kind::OldExcel => return Ok(sheets::write(&title, sheets::read_xls(bytes)?)),
        Kind::Separated => return Ok(sheets::write(&title, sheets::read_separated(name, bytes))),
        Kind::OdfSheet => {
            let workbook = odf::read_sheets(&mut package::Package::open(bytes)?)?;
            return Ok(sheets::write(&title, workbook));
        }
        Kind::Word => word::read(&mut package::Package::open(bytes)?, &title)?,
        Kind::PowerPoint => slides::read(&mut package::Package::open(bytes)?, &title)?,
        Kind::OdfText => odf::read_text(&mut package::Package::open(bytes)?, &title)?,
        Kind::OdfSlides => odf::read_slides(&mut package::Package::open(bytes)?, &title)?,
        Kind::Html | Kind::GoogleStub => {
            return Err(ConvertError::new("This kind of file cannot be converted."));
        }
    };
    let markdown = document.markdown();
    if markdown.trim().is_empty() {
        document
            .losses
            .other
            .push("No text was found in this file.".into());
    }
    Ok(Converted {
        title,
        markdown,
        images: document
            .images
            .items
            .into_iter()
            .map(|image| Image {
                name: image.name,
                bytes: image.bytes,
            })
            .collect(),
        files: Vec::new(),
        notes: document.losses.into_notes(),
    })
}

#[cfg(test)]
#[path = "convert/tests.rs"]
mod tests;
