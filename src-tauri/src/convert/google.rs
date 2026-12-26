//! Google Docs, Sheets and Slides that are shared by link.
//!
//! Nothing here runs without the user asking for it. Only the export address of
//! Google's own editors is ever requested, built from a checked document ID, and
//! every redirect is held to the same hosts. There is no sign-in: a document
//! that is not shared by link ends in a plain explanation.

use super::{ConvertError, Result};
use serde::Deserialize;
use url::Url;

const HOST: &str = "docs.google.com";
/// Exports are served from here after a redirect.
const DOWNLOAD_SUFFIX: &str = ".googleusercontent.com";
const MAX_REDIRECTS: usize = 5;
pub const MAX_BYTES: u64 = 30 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GoogleKind {
    Document,
    Sheet,
    Slides,
}

impl GoogleKind {
    fn path(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Sheet => "spreadsheets",
            Self::Slides => "presentation",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Document => "docx",
            Self::Sheet => "xlsx",
            Self::Slides => "pptx",
        }
    }

    fn word(self) -> &'static str {
        match self {
            Self::Document => "Word",
            Self::Sheet => "Excel",
            Self::Slides => "PowerPoint",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GoogleFile {
    pub kind: GoogleKind,
    id: String,
    resource_key: Option<String>,
}

fn is_token(value: &str, length: std::ops::RangeInclusive<usize>) -> bool {
    length.contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl GoogleFile {
    fn new(kind: GoogleKind, id: &str, resource_key: Option<&str>) -> Option<Self> {
        is_token(id, 20..=128).then(|| Self {
            kind,
            id: id.to_owned(),
            resource_key: resource_key
                .filter(|key| is_token(key, 1..=128))
                .map(str::to_owned),
        })
    }

    /// The document a pasted link points at.
    pub fn from_link(link: &str) -> Result<Self> {
        let unknown = || {
            ConvertError::new(
                "This is not a link to a Google Doc, Sheet or Slides file. Copy the whole address from Google Docs; it starts with https://docs.google.com/.",
            )
        };
        let link = link.trim();
        if link.len() > 2048 {
            return Err(unknown());
        }
        let url = if link.starts_with("docs.google.com/") {
            Url::parse(&format!("https://{link}"))
        } else {
            Url::parse(link)
        }
        .map_err(|_| unknown())?;
        if url.scheme() != "https"
            || url.host_str() != Some(HOST)
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(unknown());
        }
        let mut parts: Vec<&str> = url
            .path()
            .split('/')
            .filter(|part| !part.is_empty())
            .collect();
        // Links copied while signed in to several accounts carry `/u/1`.
        if parts.get(1) == Some(&"u") && parts.len() > 3 {
            parts.drain(1..3);
        }
        let (Some(kind), Some(&"d"), Some(id)) = (parts.first(), parts.get(1), parts.get(2)) else {
            return Err(unknown());
        };
        let kind = match *kind {
            "document" => GoogleKind::Document,
            "spreadsheets" => GoogleKind::Sheet,
            "presentation" => GoogleKind::Slides,
            _ => return Err(unknown()),
        };
        if *id == "e" {
            return Err(ConvertError::new(
                "This link opens a published web page, not the document itself. Ask for the normal link, the one under Share.",
            ));
        }
        let key = url
            .query_pairs()
            .find(|(name, _)| name == "resourcekey")
            .map(|(_, key)| key.into_owned());
        Self::new(kind, id, key.as_deref()).ok_or_else(unknown)
    }

    /// The document a `.gdoc`, `.gsheet` or `.gslides` file from a Google Drive
    /// folder stands for. Such a file holds an ID, not the document.
    pub fn from_stub(name: &str, bytes: &[u8]) -> Result<Self> {
        #[derive(Deserialize)]
        struct Stub {
            doc_id: Option<String>,
            url: Option<String>,
            resource_key: Option<String>,
        }
        let unknown = || {
            ConvertError::new(
                "This file only points to a document in Google Drive, and the document could not be recognised. Open it in Google Drive and use File > Download.",
            )
        };
        let kind = match super::text::extension(name).as_str() {
            "gdoc" => GoogleKind::Document,
            "gsheet" => GoogleKind::Sheet,
            "gslides" => GoogleKind::Slides,
            _ => return Err(unknown()),
        };
        if bytes.len() > 64 * 1024 {
            return Err(unknown());
        }
        let stub: Stub =
            serde_json::from_str(&super::text::decode(bytes)).map_err(|_| unknown())?;
        if let Some(id) = stub.doc_id {
            return Self::new(kind, &id, stub.resource_key.as_deref()).ok_or_else(unknown);
        }
        let url = stub.url.ok_or_else(unknown)?;
        Self::from_link(&url).or_else(|_| {
            // Older files use `https://docs.google.com/open?id=...`.
            let id = Url::parse(&url)
                .ok()
                .and_then(|url| {
                    url.query_pairs()
                        .find(|(name, _)| name == "id")
                        .map(|(_, id)| id.into_owned())
                })
                .ok_or_else(unknown)?;
            Self::new(kind, &id, None).ok_or_else(unknown)
        })
    }

    pub fn link(&self) -> String {
        let mut link = format!("https://{HOST}/{}/d/{}/edit", self.kind.path(), self.id);
        if let Some(key) = &self.resource_key {
            link.push_str(&format!("?resourcekey={key}"));
        }
        link
    }

    fn export_url(&self) -> String {
        let extension = self.kind.extension();
        // Slides alone take the format as part of the path.
        let mut url = format!("https://{HOST}/{}/d/{}/export", self.kind.path(), self.id);
        url.push_str(&match self.kind {
            GoogleKind::Slides => format!("/{extension}?"),
            _ => format!("?format={extension}"),
        });
        if let Some(key) = &self.resource_key {
            url.push_str(&format!("&resourcekey={key}"));
        }
        url.trim_end_matches('?').replace("?&", "?")
    }
}

pub enum Problem {
    NotShared,
    Missing,
    Busy,
    TooLarge,
    Unreachable,
    Unexpected,
}

impl Problem {
    pub fn explain(&self, kind: GoogleKind) -> ConvertError {
        let word = kind.word();
        ConvertError::new(match self {
            Self::NotShared => format!(
                "Google asks for a sign-in, so this document is not shared by link. You can: share it in Google with “Anyone with the link” and try again; or use File > Download > {word} in Google and open that file here; or, on an Android phone, choose Open file here and pick it from Drive."
            ),
            Self::Missing => "Google has no document at this link. It may have been deleted, or part of the link is missing.".into(),
            Self::Busy => "Google is refusing requests for a moment. Wait a few minutes and try again.".into(),
            Self::TooLarge => format!(
                "This document is larger than 30 MB. Use File > Download > {word} in Google, and make it smaller if you can."
            ),
            Self::Unreachable => "Google could not be reached. Check the internet connection and try again.".into(),
            Self::Unexpected => format!(
                "Google sent something other than the document. Use File > Download > {word} in Google and open that file here."
            ),
        })
    }
}

/// One answer from the network, before its body is read.
pub struct Answer {
    pub status: u16,
    pub location: Option<String>,
    pub content_type: String,
    pub disposition: String,
    pub body: Box<dyn std::io::Read>,
}

/// Whether a request may go to `url`.
fn is_allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            host == HOST || (host.ends_with(DOWNLOAD_SUFFIX) && host.len() > DOWNLOAD_SUFFIX.len())
        })
}

/// Download the document as an Office file. `get` makes one request without
/// following redirects. Returns the document's name, if known, and its bytes.
pub fn fetch(
    file: &GoogleFile,
    mut get: impl FnMut(&Url) -> std::result::Result<Answer, Problem>,
) -> std::result::Result<(Option<String>, Vec<u8>), Problem> {
    let mut url = Url::parse(&file.export_url()).map_err(|_| Problem::Unexpected)?;
    for _ in 0..=MAX_REDIRECTS {
        if !is_allowed(&url) {
            // The usual way out is the sign-in page.
            return Err(if url.host_str() == Some("accounts.google.com") {
                Problem::NotShared
            } else {
                Problem::Unexpected
            });
        }
        let answer = get(&url)?;
        match answer.status {
            200 => {
                if answer
                    .content_type
                    .to_ascii_lowercase()
                    .starts_with("text/html")
                {
                    return Err(Problem::NotShared);
                }
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(
                    &mut std::io::Read::take(answer.body, MAX_BYTES + 1),
                    &mut bytes,
                )
                .map_err(|_| Problem::Unreachable)?;
                if bytes.len() as u64 > MAX_BYTES {
                    return Err(Problem::TooLarge);
                }
                if !bytes.starts_with(b"PK") {
                    return Err(Problem::Unexpected);
                }
                return Ok((file_name(&answer.disposition), bytes));
            }
            301..=303 | 307 | 308 => {
                url = answer
                    .location
                    .and_then(|location| url.join(&location).ok())
                    .ok_or(Problem::Unexpected)?;
            }
            401 | 403 => return Err(Problem::NotShared),
            404 | 410 => return Err(Problem::Missing),
            413 => return Err(Problem::TooLarge),
            429 | 500..=599 => return Err(Problem::Busy),
            _ => return Err(Problem::Unexpected),
        }
    }
    Err(Problem::Unexpected)
}

/// The name in a `Content-Disposition` header, without its extension.
fn file_name(header: &str) -> Option<String> {
    let value = |key: &str| {
        header.split(';').find_map(|part| {
            let (name, value) = part.split_once('=')?;
            name.trim()
                .eq_ignore_ascii_case(key)
                .then(|| value.trim().trim_matches('"').to_owned())
        })
    };
    let name = value("filename*")
        .and_then(|value| {
            let encoded = value.split("''").nth(1)?.to_owned();
            Some(
                url::form_urlencoded::parse(encoded.replace('+', "%2B").as_bytes())
                    .next()?
                    .0
                    .into_owned(),
            )
        })
        .or_else(|| value("filename"))?;
    let name = name
        .rsplit_once('.')
        .map_or(name.as_str(), |(stem, _)| stem);
    let name: String = name
        .chars()
        .filter(|character| !character.is_control())
        .take(120)
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "1AbCdEfGhIjKlMnOpQrStUvWxYz_-0123456789";

    #[test]
    fn links_to_the_three_editors_are_understood() {
        for (link, kind) in [
            (
                format!("https://docs.google.com/document/d/{ID}/edit?tab=t.0#heading=h.x"),
                GoogleKind::Document,
            ),
            (
                format!(" docs.google.com/spreadsheets/u/1/d/{ID} "),
                GoogleKind::Sheet,
            ),
            (
                format!("https://docs.google.com/presentation/d/{ID}/view"),
                GoogleKind::Slides,
            ),
        ] {
            let file = GoogleFile::from_link(&link).unwrap();
            assert_eq!((file.kind, file.id.as_str()), (kind, ID));
        }
        let file = GoogleFile::from_link(&format!(
            "https://docs.google.com/document/d/{ID}/edit?resourcekey=0-ab_C"
        ))
        .unwrap();
        assert_eq!(
            file.export_url(),
            format!(
                "https://docs.google.com/document/d/{ID}/export?format=docx&resourcekey=0-ab_C"
            )
        );
        let slides = GoogleFile::new(GoogleKind::Slides, ID, Some("k")).unwrap();
        assert_eq!(
            slides.export_url(),
            format!("https://docs.google.com/presentation/d/{ID}/export/pptx?resourcekey=k")
        );
    }

    #[test]
    fn everything_else_is_refused() {
        for link in [
            format!("http://docs.google.com/document/d/{ID}"),
            format!("https://docs.google.com.evil.org/document/d/{ID}"),
            format!("https://evil.org/document/d/{ID}"),
            format!("https://user@docs.google.com/document/d/{ID}"),
            format!("https://docs.google.com:8443/document/d/{ID}"),
            format!("https://docs.google.com/forms/d/{ID}"),
            "https://docs.google.com/document/d/short".into(),
            format!("https://docs.google.com/document/d/{ID}%2F..%2Fx"),
            "https://docs.google.com/document/d/e/2PACX-abc/pub".into(),
            "file:///etc/passwd".into(),
            String::new(),
        ] {
            assert!(GoogleFile::from_link(&link).is_err(), "{link}");
        }
    }

    #[test]
    fn drive_stubs_name_their_document() {
        let new = format!(r#"{{"":"WARNING","doc_id":"{ID}","resource_key":"","email":"a@b.c"}}"#);
        let file = GoogleFile::from_stub("Plan.gsheet", new.as_bytes()).unwrap();
        assert_eq!((file.kind, file.id.as_str()), (GoogleKind::Sheet, ID));
        let old = format!(r#"{{"url":"https://docs.google.com/open?id={ID}"}}"#);
        assert!(GoogleFile::from_stub("a.gdoc", old.as_bytes()).is_ok());
        assert!(GoogleFile::from_stub("a.gdoc", b"{\"doc_id\":\"../../x\"}").is_err());
        assert!(GoogleFile::from_stub("a.gdoc", b"not json").is_err());
    }

    fn answer(status: u16, kind: &str, location: Option<&str>, body: &[u8]) -> Answer {
        Answer {
            status,
            location: location.map(str::to_owned),
            content_type: kind.into(),
            disposition: "attachment; filename=\"x.docx\"; filename*=UTF-8''My%20Pl%C3%A4n.docx"
                .into(),
            body: Box::new(std::io::Cursor::new(body.to_vec())),
        }
    }

    #[test]
    fn exports_follow_only_google_redirects() {
        let file = GoogleFile::new(GoogleKind::Document, ID, None).unwrap();
        let download = "https://doc-0s-docs.googleusercontent.com/export/abc";
        let mut seen = Vec::new();
        let fetched = fetch(&file, |url| {
            seen.push(url.to_string());
            Ok(if seen.len() == 1 {
                answer(307, "", Some(download), b"")
            } else {
                answer(200, "application/zip", None, b"PK..")
            })
        });
        let (name, bytes) = fetched.ok().unwrap();
        assert_eq!(
            (name.as_deref(), &bytes[..]),
            (Some("My Plän"), &b"PK.."[..])
        );
        assert_eq!(seen[1], download);

        for (target, private) in [
            ("https://accounts.google.com/ServiceLogin?x", true),
            ("https://evil.org/", false),
            ("https://evilgoogleusercontent.com/", false),
            ("http://docs.google.com/", false),
            ("https://127.0.0.1/", false),
        ] {
            let mut requests = 0;
            let problem = fetch(&file, |_| {
                requests += 1;
                Ok(answer(302, "", Some(target), b""))
            });
            assert_eq!(requests, 1, "{target} must not be requested");
            assert_eq!(matches!(problem, Err(Problem::NotShared)), private);
        }
        assert!(matches!(
            fetch(&file, |_| Ok(answer(
                302,
                "",
                Some(&file.export_url()),
                b""
            ))),
            Err(Problem::Unexpected)
        ));
    }

    #[test]
    fn refusals_are_told_apart() {
        let file = GoogleFile::new(GoogleKind::Document, ID, None).unwrap();
        let with = |status, kind: &'static str, body: &'static [u8]| {
            fetch(&file, move |_| Ok(answer(status, kind, None, body))).err()
        };
        assert!(matches!(
            with(200, "text/html; charset=utf-8", b"<html>"),
            Some(Problem::NotShared)
        ));
        assert!(matches!(with(401, "", b""), Some(Problem::NotShared)));
        assert!(matches!(with(404, "", b""), Some(Problem::Missing)));
        assert!(matches!(with(429, "", b""), Some(Problem::Busy)));
        assert!(matches!(
            with(200, "application/zip", b"%PDF"),
            Some(Problem::Unexpected)
        ));
        let text = Problem::NotShared.explain(GoogleKind::Sheet).to_string();
        assert!(text.contains("Anyone with the link") && text.contains("Download > Excel"));
    }

    #[test]
    fn oversized_answers_stop_early() {
        let file = GoogleFile::new(GoogleKind::Document, ID, None).unwrap();
        let problem = fetch(&file, |_| {
            Ok(Answer {
                body: Box::new(std::io::repeat(b'P')),
                ..answer(200, "application/zip", None, b"")
            })
        });
        assert!(matches!(problem, Err(Problem::TooLarge)));
    }
}
