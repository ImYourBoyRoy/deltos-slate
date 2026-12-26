//! ./src-tauri/src/places/gdrive.rs
//! Google Drive, through the Drive API (version 3).
//!
//! The app may only see files that it made itself (`drive.file`), so the
//! folders shown here are the app's own and nobody has to trust it with the
//! rest of a Drive. Signing in is in [`super::google`].
//!
//! Drive has ids instead of paths and allows two things of the same name in one
//! folder. Folders of the same name are treated as one, so nothing in the
//! second one looks deleted; of two files the newest counts.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload, pump};
use super::google::Access;
use super::path::{RelPath, check_server_folder, join_server};
use super::{PlaceError, Result};
use reqwest::blocking::{Body, Client, RequestBuilder, Response};
use reqwest::header::{CONTENT_LENGTH, CONTENT_TYPE, LOCATION};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::time::{Duration, Instant};
use url::Url;

const API: &str = "https://www.googleapis.com/";
const FOLDER: &str = "application/vnd.google-apps.folder";
/// Google's own documents have no bytes to copy.
const NATIVE: &str = "application/vnd.google-apps.";
const FIELDS: &str = "id,name,mimeType,size,md5Checksum,parents,trashed,modifiedTime";
const CONNECT: Duration = Duration::from_secs(20);
const ANSWER: Duration = Duration::from_secs(90);
/// Up to this size a file goes up in a single request.
const SMALL: u64 = 4 * 1024 * 1024;
/// The app's own folder at the top of a Drive.
const HOME: &str = "Deltos Slate";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    mime_type: String,
    size: Option<String>,
    md5_checksum: Option<String>,
    #[serde(default)]
    parents: Vec<String>,
    #[serde(default)]
    trashed: bool,
    #[serde(default)]
    modified_time: String,
}

impl Item {
    fn is_folder(&self) -> bool {
        self.mime_type == FOLDER
    }

    fn kind(&self) -> EntryKind {
        if self.is_folder() {
            EntryKind::Folder
        } else if self.mime_type.starts_with(NATIVE) {
            EntryKind::Other
        } else {
            EntryKind::File
        }
    }

    fn meta(&self) -> Meta {
        Meta {
            size: self
                .size
                .as_deref()
                .and_then(|size| size.parse().ok())
                .unwrap_or_default(),
            // The checksum: the same after a rename, and on every device.
            token: self
                .md5_checksum
                .clone()
                .unwrap_or_else(|| self.modified_time.clone()),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[serde(default)]
    files: Vec<Item>,
    next_page_token: Option<String>,
    #[serde(default)]
    incomplete_search: bool,
}

pub(crate) struct DriveBackend {
    client: Client,
    api: Url,
    access: Access,
    token: Option<(String, Instant)>,
    root: String,
    /// Ids of the folders at a path.
    folders: HashMap<String, Vec<String>>,
    /// Files seen or made at a path. Checked again before use.
    files: HashMap<String, String>,
    /// What Drive just said about a file that was sent.
    arrived: Option<(String, Meta)>,
}

pub(crate) fn http() -> Result<Client> {
    crate::remote_tls::apply_blocking(Client::builder())
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .connect_timeout(CONNECT)
        .timeout(ANSWER)
        .user_agent("DeltosSlate")
        .build()
        .map_err(|_| PlaceError::Local("Web connections are not available.".into()))
}

pub(crate) fn broken(error: &reqwest::Error) -> PlaceError {
    PlaceError::Unreachable(
        if error.is_timeout() {
            "Google did not answer in time."
        } else if error.is_connect() {
            "Google could not be reached. Is this device online?"
        } else {
            "The connection to Google was interrupted."
        }
        .into(),
    )
}

fn unreadable() -> PlaceError {
    PlaceError::Unreachable("Google's answer could not be read.".into())
}

/// `'it\'s'` for a search.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// The reason codes Google puts into an error.
fn reasons(body: &str) -> HashSet<String> {
    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    parsed["error"]["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|error| error["reason"].as_str().map(str::to_owned))
        .collect()
}

fn refused(status: u16, body: &str) -> PlaceError {
    let reasons = reasons(body);
    let has = |names: &[&str]| names.iter().any(|name| reasons.contains(*name));
    match status {
        401 => PlaceError::SignIn,
        404 => PlaceError::NotFound("Google Drive has nothing at this address.".into()),
        403 if has(&["storageQuotaExceeded", "activeItemCreationLimitExceeded"]) => {
            PlaceError::Full
        }
        // Google's word for "slow down".
        403 | 429
            if status == 429
                || has(&[
                    "rateLimitExceeded",
                    "userRateLimitExceeded",
                    "sharingRateLimitExceeded",
                ]) =>
        {
            PlaceError::Unreachable("Google Drive asks to go slower.".into())
        }
        403 if has(&["accessNotConfigured", "insufficientPermissions"]) => PlaceError::SignIn,
        403 => PlaceError::Denied,
        413 => PlaceError::TooLarge,
        500..=599 => {
            PlaceError::Unreachable(format!("Google Drive had a problem (error {status})."))
        }
        _ => PlaceError::Invalid(format!("Google Drive refused this (error {status}).")),
    }
}

impl DriveBackend {
    pub(crate) fn connect(access: Access, root: &str) -> Result<Self> {
        Self::at(API, access, root)
    }

    /// `api` is another address in the tests only.
    pub(crate) fn at(api: &str, access: Access, root: &str) -> Result<Self> {
        let mut backend = Self {
            client: http()?,
            api: Url::parse(api).map_err(|_| unreadable())?,
            access,
            token: None,
            root: check_server_folder(root)?,
            folders: HashMap::new(),
            files: HashMap::new(),
            arrived: None,
        };
        // Ask one real question, so that a refused token shows here.
        let root = backend.root.clone();
        match backend.folder_ids(&root) {
            // Listing it says so, in the words for a missing folder.
            Ok(_) | Err(PlaceError::NotFound(_)) => {}
            Err(error) => return Err(error),
        }
        if root == "/" {
            backend.account()?;
        }
        Ok(backend)
    }

    /// The address of the signed-in account, so that people see where it goes.
    pub(crate) fn account(&mut self) -> Result<String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct User {
            #[serde(default)]
            email_address: String,
        }
        #[derive(Deserialize)]
        struct About {
            user: User,
        }
        let url = self.url("drive/v3/about", &[("fields", "user(emailAddress)")])?;
        let about: About = self
            .send(|client| client.get(url.clone()))?
            .json()
            .map_err(|_| unreadable())?;
        Ok(about.user.email_address)
    }

    fn token(&mut self, fresh: bool) -> Result<String> {
        if !fresh
            && let Some((token, until)) = &self.token
            && Instant::now() < *until
        {
            return Ok(token.clone());
        }
        let (token, lasts) = self.access.token(&self.client, fresh)?;
        self.token = Some((token.clone(), Instant::now() + lasts));
        Ok(token)
    }

    fn url(&self, path: &str, query: &[(&str, &str)]) -> Result<Url> {
        let mut url = self.api.join(path).map_err(|_| unreadable())?;
        url.query_pairs_mut().extend_pairs(query);
        Ok(url)
    }

    /// Ask, and once more with a new token when Google no longer takes ours.
    fn send(&mut self, request: impl Fn(&Client) -> RequestBuilder) -> Result<Response> {
        for fresh in [false, true] {
            let token = self.token(fresh)?;
            let response = request(&self.client)
                .bearer_auth(token)
                .send()
                .map_err(|error| broken(&error))?;
            if response.status().as_u16() != 401 {
                return check(response);
            }
        }
        Err(PlaceError::SignIn)
    }

    fn search(&mut self, query: &str, visit: &mut dyn FnMut(Item) -> Result<()>) -> Result<()> {
        let fields = format!("nextPageToken,incompleteSearch,files({FIELDS})");
        let mut page = String::new();
        loop {
            let mut parameters = vec![
                ("q", query),
                ("spaces", "drive"),
                ("pageSize", "1000"),
                // The oldest folder is the one everybody writes to.
                ("orderBy", "createdTime"),
                ("fields", &fields),
            ];
            if !page.is_empty() {
                parameters.push(("pageToken", &page));
            }
            let url = self.url("drive/v3/files", &parameters)?;
            let found: Page = self
                .send(|client| client.get(url.clone()))?
                .json()
                .map_err(|_| unreadable())?;
            if found.incomplete_search {
                // Half a list must not pass for a folder with fewer files.
                return Err(unreadable());
            }
            for item in found.files {
                visit(item)?;
            }
            match found.next_page_token {
                Some(next) if !next.is_empty() && next != page => page = next,
                _ => return Ok(()),
            }
        }
    }

    fn inside(parents: &[String]) -> String {
        let any: Vec<String> = parents
            .iter()
            .map(|id| format!("{} in parents", quoted(id)))
            .collect();
        format!("({}) and trashed = false", any.join(" or "))
    }

    fn named(&mut self, parents: &[String], name: &str) -> Result<Vec<Item>> {
        let query = format!("name = {} and {}", quoted(name), Self::inside(parents));
        let mut found = Vec::new();
        self.search(&query, &mut |item| {
            // Drive ignores upper and lower case when it searches.
            if item.name == name {
                found.push(item);
            }
            Ok(())
        })?;
        Ok(found)
    }

    /// Every folder at a full path like `/Deltos Slate/Notes`.
    fn folder_ids(&mut self, path: &str) -> Result<Vec<String>> {
        let mut ids = vec!["root".to_owned()];
        let mut at = String::new();
        for part in path.split('/').filter(|part| !part.is_empty()) {
            at = format!("{at}/{part}");
            if let Some(known) = self.folders.get(&at) {
                ids.clone_from(known);
                continue;
            }
            ids = self
                .named(&ids, part)?
                .into_iter()
                .filter(Item::is_folder)
                .map(|item| item.id)
                .collect();
            if ids.is_empty() {
                return Err(PlaceError::NotFound(
                    "This folder is no longer in Google Drive.".into(),
                ));
            }
            self.folders.insert(at.clone(), ids.clone());
        }
        Ok(ids)
    }

    fn full(&self, path: &RelPath) -> String {
        join_server(&self.root, path)
    }

    /// The folder a file is in, and its name.
    fn place_of(&mut self, path: &RelPath) -> Result<(Vec<String>, String)> {
        let full = self.full(path);
        let (parent, name) = full.rsplit_once('/').unwrap_or(("", &full));
        Ok((self.folder_ids(parent)?, name.to_owned()))
    }

    fn get(&mut self, id: &str) -> Result<Option<Item>> {
        let url = self.url(&format!("drive/v3/files/{id}"), &[("fields", FIELDS)])?;
        match self.send(|client| client.get(url.clone())) {
            Ok(response) => response.json().map(Some).map_err(|_| unreadable()),
            Err(PlaceError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn file(&mut self, path: &RelPath) -> Result<Option<Item>> {
        let full = self.full(path);
        let (parents, name) = match self.place_of(path) {
            Ok(found) => found,
            Err(PlaceError::NotFound(_)) => return Ok(None),
            Err(error) => return Err(error),
        };
        if let Some(id) = self.files.get(&full).cloned() {
            if let Some(item) = self.get(&id)?
                && !item.trashed
                && item.name == name
                && item.parents.iter().any(|parent| {
                    parents.contains(parent) || parents.iter().any(|known| known == "root")
                })
            {
                return Ok(Some(item));
            }
            self.files.remove(&full);
        }
        let newest = self
            .named(&parents, &name)?
            .into_iter()
            .filter(|item| !item.is_folder())
            .max_by(|a, b| a.modified_time.cmp(&b.modified_time));
        if let Some(item) = &newest {
            self.files.insert(full, item.id.clone());
        }
        Ok(newest)
    }

    fn needed(&mut self, path: &RelPath) -> Result<Item> {
        self.file(path)?
            .ok_or_else(|| PlaceError::NotFound("The file is no longer in Google Drive.".into()))
    }

    /// Into Drive's bin, where it stays for 30 days.
    fn trash(&mut self, id: &str) -> Result<()> {
        let url = self.url(&format!("drive/v3/files/{id}"), &[("fields", "id")])?;
        self.send(|client| {
            client
                .patch(url.clone())
                .header(CONTENT_TYPE, "application/json")
                .body(r#"{"trashed":true}"#)
        })
        .map(|_| ())
    }

    fn send_small(&mut self, details: &str, bytes: Vec<u8>) -> Result<Item> {
        // Random, so it cannot be part of the document.
        let boundary = format!("deltos-{}", uuid::Uuid::new_v4().simple());
        let mut body = format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{details}\r\n\
             --{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .into_bytes();
        body.extend(bytes);
        body.extend(format!("\r\n--{boundary}--\r\n").into_bytes());
        let url = self.url(
            "upload/drive/v3/files",
            &[("uploadType", "multipart"), ("fields", FIELDS)],
        )?;
        self.send(|client| {
            client
                .post(url.clone())
                .header(
                    CONTENT_TYPE,
                    format!("multipart/related; boundary={boundary}"),
                )
                .body(body.clone())
        })?
        .json()
        .map_err(|_| unreadable())
    }

    fn send_large(&mut self, details: &str, bytes: Upload, len: u64) -> Result<Item> {
        let url = self.url(
            "upload/drive/v3/files",
            &[("uploadType", "resumable"), ("fields", FIELDS)],
        )?;
        let started = self.send(|client| {
            client
                .post(url.clone())
                .header(CONTENT_TYPE, "application/json; charset=UTF-8")
                .header("X-Upload-Content-Length", len)
                .body(details.to_owned())
        })?;
        let session = started
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| Url::parse(value).ok())
            // The document goes to Google and to nobody else.
            .filter(|url| url.scheme() == self.api.scheme() && same_site(url, &self.api))
            .ok_or_else(unreadable)?;
        let response = self
            .client
            .put(session)
            .timeout(ANSWER + Duration::from_secs(len / (16 * 1024)))
            .header(CONTENT_LENGTH, len)
            .body(Body::sized(bytes, len))
            .send()
            .map_err(|error| broken(&error))?;
        check(response)?.json().map_err(|_| unreadable())
    }
}

fn same_site(url: &Url, api: &Url) -> bool {
    let google = |host: &str| host == "googleapis.com" || host.ends_with(".googleapis.com");
    match (url.host_str(), api.host_str()) {
        (Some(one), Some(two)) => one == two || (google(one) && google(two)),
        _ => false,
    }
}

fn check(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let mut body = String::new();
    let _ = response.take(64 * 1024).read_to_string(&mut body);
    Err(refused(status.as_u16(), &body))
}

impl Backend for DriveBackend {
    /// A folder of our own, so that the top of the Drive stays tidy.
    fn home(&mut self) -> Result<String> {
        self.set_root("/");
        self.mkdir(&RelPath::root().join(HOME)?)?;
        Ok(format!("/{HOME}"))
    }

    fn set_root(&mut self, root: &str) {
        root.clone_into(&mut self.root);
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        let full = self.full(folder);
        let ids = self.folder_ids(&full)?;
        let base = full.trim_end_matches('/').to_owned();
        let mut folders: HashMap<String, Vec<String>> = HashMap::new();
        let mut files: HashMap<String, Item> = HashMap::new();
        self.search(&Self::inside(&ids), &mut |item| {
            if item.is_folder() {
                let known = folders.entry(item.name).or_default();
                known.push(item.id);
            } else if files
                .get(&item.name)
                .is_none_or(|other| other.modified_time < item.modified_time)
            {
                files.insert(item.name.clone(), item);
            }
            Ok(())
        })?;
        for (name, ids) in folders {
            // A name with a slash can't be a path; the engine skips it by name.
            if !name.contains('/') {
                self.folders.insert(format!("{base}/{name}"), ids);
            }
            visit(Entry {
                name,
                kind: EntryKind::Folder,
                meta: Meta::default(),
            })?;
        }
        for (name, item) in files {
            if !name.contains('/') {
                self.files.insert(format!("{base}/{name}"), item.id.clone());
            }
            visit(Entry {
                kind: item.kind(),
                meta: item.meta(),
                name,
            })?;
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        let full = self.full(path);
        if let Some((_, meta)) = self.arrived.take_if(|(at, _)| *at == full) {
            return Ok(Some(meta));
        }
        Ok(self.file(path)?.map(|item| item.meta()))
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let item = self.needed(path)?;
        let url = self.url(&format!("drive/v3/files/{}", item.id), &[("alt", "media")])?;
        let time = ANSWER + Duration::from_secs(item.meta().size / (16 * 1024));
        let mut response = self.send(|client| client.get(url.clone()).timeout(time))?;
        pump(
            &mut response,
            out,
            |_| PlaceError::Unreachable("The connection to Google was interrupted.".into()),
            super::local,
        )?;
        Ok(())
    }

    fn write(&mut self, path: &RelPath, mut bytes: Upload, len: u64) -> Result<()> {
        let (parents, name) = self.place_of(path)?;
        let details = serde_json::json!({ "name": name, "parents": [parents.first()] }).to_string();
        let item = if len <= SMALL {
            let mut all = Vec::with_capacity(usize::try_from(len).unwrap_or_default());
            bytes.read_to_end(&mut all).map_err(super::local)?;
            self.send_small(&details, all)?
        } else {
            self.send_large(&details, bytes, len)?
        };
        let full = self.full(path);
        self.files.insert(full.clone(), item.id.clone());
        self.arrived = Some((full, item.meta()));
        Ok(())
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        let full = self.full(path);
        match self.folder_ids(&full) {
            Ok(_) => return Ok(()),
            Err(PlaceError::NotFound(_)) => {}
            Err(error) => return Err(error),
        }
        let (parents, name) = self.place_of(path)?;
        let details = serde_json::json!({
            "name": name,
            "mimeType": FOLDER,
            "parents": [parents.first()],
        })
        .to_string();
        let url = self.url("drive/v3/files", &[("fields", FIELDS)])?;
        let made: Item = self
            .send(|client| {
                client
                    .post(url.clone())
                    .header(CONTENT_TYPE, "application/json")
                    .body(details.clone())
            })?
            .json()
            .map_err(|_| unreadable())?;
        self.folders.insert(full, vec![made.id]);
        Ok(())
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        let item = self.needed(from)?;
        let (parents, name) = self.place_of(to)?;
        let target = parents.first().cloned().unwrap_or_default();
        let remove = item.parents.join(",");
        let mut query = vec![("fields", FIELDS)];
        // `root` stands for an id that is not known here, so then only rename.
        if target != "root" && !item.parents.contains(&target) {
            query.push(("addParents", &target));
            query.push(("removeParents", &remove));
        }
        let url = self.url(&format!("drive/v3/files/{}", item.id), &query)?;
        let details = serde_json::json!({ "name": name }).to_string();
        self.send(|client| {
            client
                .patch(url.clone())
                .header(CONTENT_TYPE, "application/json")
                .body(details.clone())
        })?;
        let (from, to) = (self.full(from), self.full(to));
        self.files.remove(&from);
        self.files.insert(to, item.id);
        Ok(())
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        let item = self.needed(path)?;
        self.trash(&item.id)?;
        let full = self.full(path);
        self.files.remove(&full);
        Ok(())
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        let full = self.full(path);
        for id in self.folder_ids(&full)? {
            self.trash(&id)?;
        }
        let below = format!("{full}/");
        self.folders
            .retain(|path, _| *path != full && !path.starts_with(&below));
        self.files.retain(|path, _| !path.starts_with(&below));
        Ok(())
    }

    fn reconnect(&mut self) -> Result<()> {
        // There is no connection to lose, but what was learned may be old.
        self.folders.clear();
        self.files.clear();
        self.arrived = None;
        self.token(false).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_say_what_to_do() {
        let body = |reason: &str| {
            serde_json::json!({ "error": { "errors": [{ "reason": reason }] } }).to_string()
        };
        assert_eq!(
            refused(403, &body("storageQuotaExceeded")),
            PlaceError::Full
        );
        assert_eq!(refused(403, "not json"), PlaceError::Denied);
        assert_eq!(refused(401, ""), PlaceError::SignIn);
        for (status, reason) in [(403, "userRateLimitExceeded"), (429, ""), (503, "")] {
            assert!(matches!(
                refused(status, &body(reason)),
                PlaceError::Unreachable(_)
            ));
        }
    }

    #[test]
    fn names_cannot_change_a_search() {
        assert_eq!(quoted(r"it's a \ test"), r"'it\'s a \\ test'");
    }

    #[test]
    fn documents_go_only_to_google() {
        let api = Url::parse(API).unwrap();
        let site = |text: &str| same_site(&Url::parse(text).unwrap(), &api);
        assert!(site("https://www.googleapis.com/upload/x"));
        assert!(site("https://content.googleapis.com/x"));
        assert!(!site("https://googleapis.com.evil.test/x"));
        assert!(!site("https://evilgoogleapis.com/x"));
    }
}
