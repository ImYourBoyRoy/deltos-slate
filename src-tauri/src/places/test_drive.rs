//! ./src-tauri/src/places/test_drive.rs
//! Enough of the Google Drive API for the tests. Items live in memory, as Drive
//! has ids and not paths; after every change they are also written below the
//! server's folder, where the tests look.

use super::test_servers::{Request, Server, password, serve_http};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

const FOLDER: &str = "application/vnd.google-apps.folder";
/// Small, so that every listing takes several requests.
const PAGE: usize = 3;

#[derive(Clone)]
struct Item {
    name: String,
    parent: String,
    folder: bool,
    trashed: bool,
    bytes: Vec<u8>,
    order: usize,
}

#[derive(Default)]
struct Drive {
    items: BTreeMap<String, Item>,
    uploads: HashMap<String, (String, String)>,
    count: usize,
}

static DRIVES: LazyLock<Mutex<HashMap<PathBuf, Drive>>> = LazyLock::new(Mutex::default);

/// With the folders in `names` at the top; the same name may come twice.
pub(super) fn drive(names: &[&str]) -> Server {
    let server = serve_http(answer);
    let mut drive = Drive::default();
    for name in names {
        drive.add(name, "root", None);
    }
    drive.write_down(server.root.path());
    DRIVES
        .lock()
        .unwrap()
        .insert(server.root.path().to_path_buf(), drive);
    server
}

impl Drive {
    fn add(&mut self, name: &str, parent: &str, bytes: Option<Vec<u8>>) -> String {
        self.count += 1;
        let id = format!("id{}", self.count);
        self.items.insert(
            id.clone(),
            Item {
                name: name.into(),
                parent: parent.into(),
                folder: bytes.is_none(),
                trashed: false,
                bytes: bytes.unwrap_or_default(),
                order: self.count,
            },
        );
        id
    }

    fn json(&self, id: &str) -> Value {
        let item = &self.items[id];
        let mut value = json!({
            "id": id, "name": item.name, "parents": [item.parent], "trashed": item.trashed,
            "mimeType": if item.folder { FOLDER } else { "application/octet-stream" },
            "modifiedTime": format!("2026-01-01T00:00:{:09}Z", item.order),
        });
        if !item.folder {
            let sum: String = Sha256::digest(&item.bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            value["size"] = json!(item.bytes.len().to_string());
            value["md5Checksum"] = json!(sum);
        }
        value
    }

    /// `None` when it, or a folder it is in, is in the bin.
    fn path(&self, id: &str) -> Option<PathBuf> {
        if id == "root" {
            return Some(PathBuf::new());
        }
        let item = self.items.get(id).filter(|item| !item.trashed)?;
        Some(self.path(&item.parent)?.join(&item.name))
    }

    fn write_down(&self, root: &Path) {
        for entry in fs::read_dir(root).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                fs::remove_dir_all(path).unwrap();
            }
        }
        for (id, item) in &self.items {
            if let Some(path) = self.path(id) {
                let path = root.join(path);
                if item.folder {
                    fs::create_dir_all(path).unwrap();
                } else {
                    fs::create_dir_all(path.parent().unwrap()).unwrap();
                    fs::write(path, &item.bytes).unwrap();
                }
            }
        }
    }

    fn search(&self, query: &str) -> Vec<String> {
        assert!(query.ends_with("and trashed = false"), "{query}");
        let name = query.strip_prefix("name = '").map(|rest| {
            let end = rest.rfind("' and (").unwrap();
            rest[..end].replace("\\'", "'").replace("\\\\", "\\")
        });
        let mut found: Vec<(&String, &Item)> = self
            .items
            .iter()
            .filter(|(_, item)| {
                !item.trashed
                    && query.contains(&format!("'{}' in parents", item.parent))
                    && name
                        .as_ref()
                        .is_none_or(|name| name.to_lowercase() == item.name.to_lowercase())
            })
            .collect();
        found.sort_by_key(|(_, item)| item.order);
        found.into_iter().map(|(id, _)| id.clone()).collect()
    }
}

type Answer = (u16, String, Vec<u8>);

fn answer(root: &Path, request: &Request) -> Answer {
    let error = |status: u16| (status, String::new(), b"{}".to_vec());
    let ok = |value: Value| {
        (
            200,
            "Content-Type: application/json\r\n".to_owned(),
            value.to_string().into_bytes(),
        )
    };
    let host = &request.headers["host"];
    let url = url::Url::parse(&format!("http://{host}{}", request.target)).unwrap();
    let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
    let mut drives = DRIVES.lock().unwrap();
    let drive = drives.get_mut(root).unwrap();
    // The address of an upload under way is its own permission, as at Google.
    if let Some(upload) = url.path().strip_prefix("/session/") {
        let (name, parent) = drive.uploads.remove(upload).unwrap();
        let id = drive.add(&name, &parent, Some(request.body.clone()));
        drive.write_down(root);
        return ok(drive.json(&id));
    }
    if request.headers.get("authorization") != Some(&format!("Bearer {}", password())) {
        return error(401);
    }
    let details = |body: &[u8]| -> (String, String) {
        let value: Value = serde_json::from_slice(body).unwrap();
        (
            value["name"].as_str().unwrap().to_owned(),
            value["parents"][0].as_str().unwrap_or("root").to_owned(),
        )
    };
    let one = url.path().strip_prefix("/drive/v3/files/");
    match (request.method.as_str(), url.path(), one) {
        ("GET", "/drive/v3/about", _) => {
            ok(json!({ "user": { "emailAddress": "me@example.com" } }))
        }
        ("GET", "/drive/v3/files", _) => {
            let found = drive.search(&query["q"]);
            let start: usize = query.get("pageToken").map_or(0, |at| at.parse().unwrap());
            let page: Vec<Value> = found[start..]
                .iter()
                .take(PAGE)
                .map(|id| drive.json(id))
                .collect();
            let mut answer = json!({ "files": page });
            if start + PAGE < found.len() {
                answer["nextPageToken"] = json!((start + PAGE).to_string());
            }
            ok(answer)
        }
        ("GET", _, Some(id)) if drive.items.contains_key(id) => {
            if query.get("alt").is_some_and(|alt| alt == "media") {
                (200, String::new(), drive.items[id].bytes.clone())
            } else {
                ok(drive.json(id))
            }
        }
        ("POST", "/drive/v3/files", _) => {
            let (name, parent) = details(&request.body);
            let id = drive.add(&name, &parent, None);
            drive.write_down(root);
            ok(drive.json(&id))
        }
        ("POST", "/upload/drive/v3/files", _) if query["uploadType"] == "resumable" => {
            drive.count += 1;
            let upload = drive.count.to_string();
            drive.uploads.insert(upload.clone(), details(&request.body));
            (
                200,
                format!("Location: http://{host}/session/{upload}\r\n"),
                Vec::new(),
            )
        }
        ("POST", "/upload/drive/v3/files", _) => {
            let boundary = request.headers["content-type"]
                .split_once("boundary=")
                .unwrap()
                .1;
            let find = |from: usize, what: &str| {
                from + request.body[from..]
                    .windows(what.len())
                    .position(|part| part == what.as_bytes())
                    .unwrap()
            };
            let first = find(0, "\r\n\r\n") + 4;
            let middle = find(first, &format!("\r\n--{boundary}"));
            let second = find(middle, "\r\n\r\n") + 4;
            let end = find(second, &format!("\r\n--{boundary}--"));
            let (name, parent) = details(&request.body[first..middle]);
            let id = drive.add(&name, &parent, Some(request.body[second..end].to_vec()));
            drive.write_down(root);
            ok(drive.json(&id))
        }
        ("PATCH", _, Some(id)) if drive.items.contains_key(id) => {
            let change: Value = serde_json::from_slice(&request.body).unwrap();
            let item = drive.items.get_mut(id).unwrap();
            if let Some(name) = change["name"].as_str() {
                name.clone_into(&mut item.name);
            }
            if let Some(parent) = query.get("addParents") {
                assert_eq!(query["removeParents"], item.parent);
                item.parent.clone_from(parent);
            }
            if change["trashed"] == true {
                item.trashed = true;
            }
            drive.write_down(root);
            ok(drive.json(id))
        }
        _ => error(404),
    }
}
