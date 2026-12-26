//! ./src-tauri/src/places/webdav.rs
//! WebDAV: Nextcloud, ownCloud, Synology, QNAP and most other NAS devices.
//!
//! Only the class 1 methods are used. Redirects are not followed, because the
//! password goes with every request. Folders are listed one level at a time:
//! many servers refuse to list a whole tree.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload, pump};
use super::path::{RelPath, check_server_folder};
use super::vault::Secret;
use super::{Connection, PlaceError, Result, tls};
use quick_xml::events::Event;
use reqwest::blocking::{Body, Client, RequestBuilder, Response};
use reqwest::header::{CONTENT_TYPE, HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};
use std::io::{BufReader, Read, Write};
use std::sync::Arc;
use std::time::Duration;
use url::Url;

const CONNECT: Duration = Duration::from_secs(20);
const ANSWER: Duration = Duration::from_secs(90);
const MAX_LISTING_BYTES: u64 = 128 * 1024 * 1024;
const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>"#;

pub(crate) struct WebdavBackend {
    client: Client,
    refused: tls::Refused,
    base: Url,
    root: String,
    user: String,
    secret: Arc<Secret>,
    trusted: Option<String>,
}

/// The address as typed: `https://` may be left out; user names, passwords and
/// parameters do not belong in it.
pub(crate) fn parse_address(raw: &str) -> Result<Url> {
    let raw = raw.trim();
    let wrong = || {
        PlaceError::Invalid(
            "Enter the web address of the storage, for example https://cloud.example.com.".into(),
        )
    };
    let text = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("https://{raw}")
    };
    let mut url = Url::parse(&text).map_err(|_| wrong())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none_or(str::is_empty)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(wrong());
    }
    url.path_segments_mut()
        .map_err(|()| wrong())?
        .pop_if_empty();
    Ok(url)
}

/// Enough for a slow line, but not forever.
fn transfer_time(bytes: u64) -> Duration {
    ANSWER + Duration::from_secs(bytes / (16 * 1024))
}

impl WebdavBackend {
    pub(crate) fn connect(
        connection: &Connection,
        secret: &Arc<Secret>,
        root: &str,
    ) -> Result<Self> {
        let base = parse_address(&connection.address)?;
        if base.scheme() == "http" && !connection.allow_insecure {
            return Err(PlaceError::Insecure);
        }
        let (config, refused) = tls::client_config(connection.trusted.as_ref())?;
        let client = Client::builder()
            .tls_backend_preconfigured(config)
            .redirect(reqwest::redirect::Policy::none())
            .referer(false)
            .connect_timeout(CONNECT)
            .timeout(ANSWER)
            .user_agent("DeltosSlate")
            .build()
            .map_err(|_| PlaceError::Local("Web connections are not available.".into()))?;
        let mut backend = Self {
            client,
            refused,
            base,
            root: check_server_folder(root)?,
            user: connection.user.clone(),
            secret: Arc::clone(secret),
            trusted: connection.trusted.clone(),
        };
        backend.find_service()?;
        Ok(backend)
    }

    /// People enter the address they see in the browser. Nextcloud and ownCloud
    /// keep the files below another one, so try that before giving up.
    fn find_service(&mut self) -> Result<()> {
        let first = match self.probe() {
            Ok(()) => return Ok(()),
            Err(error @ (PlaceError::NotFound(_) | PlaceError::Unsupported(_))) => error,
            Err(error) => return Err(error),
        };
        if self.base.path().contains("remote.php") || self.user.is_empty() {
            return Err(first);
        }
        let entered = self.base.clone();
        self.extend_base(&["remote.php", "dav", "files", &self.user.clone()]);
        let found = self.probe();
        if found.is_err() {
            self.base = entered;
        }
        found.map_err(|error| match error {
            PlaceError::NotFound(_) | PlaceError::Unsupported(_) => first,
            other => other,
        })
    }

    fn extend_base(&mut self, parts: &[&str]) {
        if let Ok(mut segments) = self.base.path_segments_mut() {
            segments.pop_if_empty().extend(parts);
        }
    }

    fn probe(&self) -> Result<()> {
        let response = self.propfind(
            &self.url_below(&self.base, "/", &RelPath::root(), true),
            "0",
        );
        response.map(|_| ())
    }

    fn url_below(&self, base: &Url, root: &str, path: &RelPath, folder: bool) -> Url {
        let mut url = base.clone();
        if let Ok(mut segments) = url.path_segments_mut() {
            segments
                .pop_if_empty()
                .extend(root.split('/').filter(|part| !part.is_empty()))
                .extend(path.parts());
            if folder {
                segments.push("");
            }
        }
        url
    }

    fn url(&self, path: &RelPath, folder: bool) -> Url {
        self.url_below(&self.base, &self.root, path, folder)
    }

    fn request(&self, method: &str, url: &Url) -> Result<RequestBuilder> {
        let method = Method::from_bytes(method.as_bytes())
            .map_err(|_| PlaceError::Unsupported("method".into()))?;
        let request = self.client.request(method, url.clone());
        Ok(if self.user.is_empty() {
            request
        } else {
            request.basic_auth(&self.user, Some(self.secret.password()))
        })
    }

    fn send(&self, request: RequestBuilder) -> Result<Response> {
        let response = request.send().map_err(|error| {
            let reason = if error.is_timeout() {
                "it did not answer in time"
            } else if error.is_connect() {
                "no connection to this address"
            } else {
                "the connection was interrupted"
            };
            self.refused
                .explain(self.trusted.as_ref(), PlaceError::unreachable(reason))
        })?;
        check_status(response)
    }

    fn propfind(&self, url: &Url, depth: &'static str) -> Result<Response> {
        let response = self.send(
            self.request("PROPFIND", url)?
                .header("Depth", depth)
                .header(CONTENT_TYPE, "application/xml; charset=utf-8")
                .body(PROPFIND_BODY),
        )?;
        if response.status() == StatusCode::MULTI_STATUS {
            Ok(response)
        } else {
            // A web page, most likely.
            Err(PlaceError::Unsupported(
                "there is no WebDAV storage at this address".into(),
            ))
        }
    }
}

fn check_status(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    Err(match status.as_u16() {
        401 => PlaceError::SignIn,
        403 => PlaceError::Denied,
        404 | 409 | 410 => PlaceError::NotFound("The server has nothing at this address.".into()),
        405 | 501 => PlaceError::Unsupported("there is no WebDAV storage at this address".into()),
        412 => PlaceError::ChangedMeanwhile,
        413 => PlaceError::TooLarge,
        423 => PlaceError::Invalid("The file is in use at the place.".into()),
        507 => PlaceError::Full,
        300..=399 => PlaceError::Invalid(
            "The server sends visitors to another address. Enter that address instead.".into(),
        ),
        code => PlaceError::Unreachable(format!("The server had a problem (error {code}).")),
    })
}

fn broken_listing() -> PlaceError {
    PlaceError::Unreachable("The server's answer could not be read.".into())
}

#[derive(Default)]
struct Found {
    href: String,
    folder: bool,
    size: Option<u64>,
    etag: String,
    modified: String,
}

impl Found {
    fn meta(&self) -> Meta {
        let size = self.size.unwrap_or_default();
        let token = if self.etag.is_empty() {
            format!("{size}|{}", self.modified)
        } else {
            self.etag.clone()
        };
        Meta { size, token }
    }

    /// The path the server means, decoded and without a trailing slash.
    fn path(&self, base: &Url) -> Option<String> {
        let url = base.join(self.href.trim()).ok()?;
        let decoded = percent_decode(url.path())?;
        Some(decoded.trim_end_matches('/').to_owned())
    }
}

fn percent_decode(raw: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(raw.len());
    let mut rest = raw.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'%' && tail.len() >= 2 {
            let hex = std::str::from_utf8(&tail[..2]).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(first);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

/// Read a multistatus answer one entry at a time. Prefixes are ignored, since
/// every server picks its own; entities other than the built-in ones are errors.
fn read_multistatus(source: impl Read, visit: &mut dyn FnMut(Found) -> Result<()>) -> Result<()> {
    let mut reader = quick_xml::Reader::from_reader(BufReader::new(source.take(MAX_LISTING_BYTES)));
    let mut buffer = Vec::new();
    let mut current: Option<Found> = None;
    let mut field = String::new();
    let mut text = String::new();
    let mut complete = false;
    loop {
        buffer.clear();
        let event = reader
            .read_event_into(&mut buffer)
            .map_err(|_| broken_listing())?;
        match event {
            Event::Start(tag) => {
                field = tag.local_name().as_ref().to_ascii_lowercase();
                text.clear();
                match field.as_str() {
                    "response" => current = Some(Found::default()),
                    "collection" => {
                        if let Some(found) = &mut current {
                            found.folder = true;
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(tag) => {
                if tag.local_name().as_ref().eq_ignore_ascii_case("collection")
                    && let Some(found) = &mut current
                {
                    found.folder = true;
                }
            }
            Event::Text(part) => {
                text.push_str(&part);
            }
            Event::CData(part) => {
                text.push_str(&part);
            }
            Event::GeneralRef(entity) => {
                let known = match entity.resolve_char_ref().map_err(|_| broken_listing())? {
                    Some(ch) => ch,
                    None => match entity.as_ref() {
                        "amp" => '&',
                        "lt" => '<',
                        "gt" => '>',
                        "quot" => '"',
                        "apos" => '\'',
                        _ => return Err(broken_listing()),
                    },
                };
                text.push(known);
            }
            Event::End(tag) => {
                let name = tag.local_name().as_ref().to_ascii_lowercase();
                if name == "response" {
                    if let Some(found) = current.take() {
                        visit(found)?;
                    }
                } else if name == "multistatus" {
                    complete = true;
                } else if name == field
                    && let Some(found) = &mut current
                {
                    let value = text.trim();
                    match name.as_str() {
                        "href" if found.href.is_empty() => value.clone_into(&mut found.href),
                        "getcontentlength" => found.size = value.parse().ok(),
                        "getetag" => value.clone_into(&mut found.etag),
                        "getlastmodified" => value.clone_into(&mut found.modified),
                        _ => {}
                    }
                }
                text.clear();
                field.clear();
            }
            Event::Eof => break,
            _ => {}
        }
    }
    // Half a listing must not pass for a folder with fewer files.
    if complete {
        Ok(())
    } else {
        Err(broken_listing())
    }
}

impl Backend for WebdavBackend {
    fn home(&mut self) -> Result<String> {
        Ok("/".into())
    }

    fn set_root(&mut self, root: &str) {
        root.clone_into(&mut self.root);
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        let url = self.url(folder, true);
        let response = self.propfind(&url, "1")?;
        let own = percent_decode(url.path())
            .ok_or_else(broken_listing)?
            .trim_end_matches('/')
            .to_owned();
        let mut saw_itself = false;
        read_multistatus(response, &mut |found| {
            let path = found.path(&url).ok_or_else(broken_listing)?;
            if path == own {
                saw_itself = true;
                return Ok(());
            }
            // Only direct children count, whatever the server sends.
            let Some(name) = path
                .strip_prefix(&own)
                .and_then(|rest| rest.strip_prefix('/'))
                .filter(|name| !name.contains('/'))
            else {
                return Ok(());
            };
            visit(Entry {
                name: name.to_owned(),
                kind: if found.folder {
                    EntryKind::Folder
                } else {
                    EntryKind::File
                },
                meta: found.meta(),
            })
        })?;
        if saw_itself {
            Ok(())
        } else {
            Err(broken_listing())
        }
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        let url = self.url(path, false);
        let response = match self.propfind(&url, "0") {
            Ok(response) => response,
            Err(PlaceError::NotFound(_)) => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut meta = None;
        read_multistatus(response, &mut |found| {
            meta.get_or_insert(found.meta());
            Ok(())
        })?;
        meta.map(Some).ok_or_else(broken_listing)
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let url = self.url(path, false);
        // The client's time limit applies to each read, so a slow line is fine
        // and a dead one is noticed.
        let mut response = self.send(self.request("GET", &url)?)?;
        pump(
            &mut response,
            out,
            |_| PlaceError::unreachable("the connection was interrupted"),
            super::local,
        )
        .map(|_| ())
    }

    fn write(&mut self, path: &RelPath, bytes: Upload, len: u64) -> Result<()> {
        let url = self.url(path, false);
        let request = self
            .request("PUT", &url)?
            .header(CONTENT_TYPE, "application/octet-stream")
            .timeout(transfer_time(len))
            .body(Body::sized(bytes, len));
        self.send(request).map(|_| ())
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        let url = self.url(path, true);
        match self.send(self.request("MKCOL", &url)?) {
            // "Not allowed" is how servers say that it already exists.
            Ok(_) | Err(PlaceError::Unsupported(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        let target = HeaderValue::from_str(self.url(to, false).as_str())
            .map_err(|_| PlaceError::Invalid("The name can't be used there.".into()))?;
        let url = self.url(from, false);
        self.send(
            self.request("MOVE", &url)?
                .header(HeaderName::from_static("destination"), target)
                .header("Overwrite", "F"),
        )
        .map(|_| ())
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        let url = self.url(path, false);
        self.send(self.request("DELETE", &url)?).map(|_| ())
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        let url = self.url(path, true);
        self.send(self.request("DELETE", &url)?).map(|_| ())
    }

    fn reconnect(&mut self) -> Result<()> {
        // Every request stands alone; only find out whether the server is back.
        self.probe()
    }

    fn token_survives_rename(&self) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(xml: &str) -> Result<Vec<(String, bool, Meta)>> {
        let mut out = Vec::new();
        read_multistatus(xml.as_bytes(), &mut |found| {
            out.push((found.href.clone(), found.folder, found.meta()));
            Ok(())
        })?;
        Ok(out)
    }

    #[test]
    fn answers_are_read_whatever_the_prefix() {
        let listing = entries(
            r#"<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response><D:response><D:href>/dav/a%20&amp;%20b.md</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>12</D:getcontentlength><D:getetag>"x&quot;1"</D:getetag></D:prop></D:propstat></D:response></D:multistatus>"#,
        )
        .unwrap();
        assert!(listing[0].1);
        assert_eq!(listing[1].0, "/dav/a%20&%20b.md");
        assert_eq!(listing[1].2.size, 12);
        assert_eq!(listing[1].2.token, "\"x\"1\"");
    }

    #[test]
    fn a_cut_off_or_hostile_answer_is_an_error_not_a_short_listing() {
        for bad in [
            "",
            "<html><body>Sign in</body></html>",
            r#"<d:multistatus xmlns:d="DAV:"><d:response><d:href>/a.md</d:href></d:response>"#,
            r#"<!DOCTYPE x [<!ENTITY e "boom">]><d:multistatus xmlns:d="DAV:"><d:response><d:href>&e;</d:href></d:response></d:multistatus>"#,
        ] {
            assert!(entries(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn addresses_are_completed_and_never_hold_a_password() {
        assert_eq!(
            parse_address(" cloud.example.com/dav/ ").unwrap().as_str(),
            "https://cloud.example.com/dav"
        );
        for bad in [
            "",
            "ftp://x",
            "https://me:secret@x",
            "https://x/?a=b",
            "https://x/#y",
            "https://",
        ] {
            let error = parse_address(bad).unwrap_err().to_string();
            assert!(!error.contains("secret"));
        }
    }
}
