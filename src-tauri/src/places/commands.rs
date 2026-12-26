//! ./src-tauri/src/places/commands.rs
//! What the webview can ask for. It names places and sessions by id, picks
//! local folders through the native dialog only, and never gets a password
//! back. Runs happen on their own threads and report through events:
//! `place-progress`, `place-changed` and `place-restored`.

use super::backend::{Backend, EntryKind, connect};
use super::engine::{self, Answer, Progress, Stamp, Summary, name_for_files};
use super::gdrive::DriveBackend;
use super::manifest::Manifest;
use super::path::{RelPath, check_name, check_server_folder, is_ignored};
use super::run::{self, Site, Slot, changed, emit, launch, open_remote, spawn, utc_offset};
use super::schedule::Timing;
use super::vault::{self, Secret, SecretStore};
use super::{
    Connection, Kind, Mode, Place, PlaceError, Protection, Result, Source, Untrusted, google, sftp,
    smb, webdav,
};
use crate::store::{self, CommandError, PathGrantKind, SharedState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

type Reply<T> = std::result::Result<T, CommandError>;

const SESSION_TIME: Duration = Duration::from_secs(30 * 60);
const MAX_SESSIONS: usize = 8;
const MAX_FOLDERS_SHOWN: usize = 2000;

/// A connection being set up in the dialog.
struct Session {
    connection: Connection,
    secret: Arc<Secret>,
    /// Folder places: the folder itself.
    folder: Option<String>,
    /// The place being changed.
    place: Option<String>,
    /// The fingerprint last shown, the only one that can be accepted.
    shown: Option<String>,
    backend: Option<Box<dyn Backend>>,
}

type Sessions = HashMap<String, (Instant, Arc<Mutex<Session>>)>;

pub(crate) struct Places {
    pub(super) vault: Box<dyn SecretStore>,
    sessions: Mutex<Sessions>,
    pub(super) timing: Mutex<HashMap<String, Timing>>,
    /// Set to stop waiting for a sign-in in the browser.
    signing_in: Mutex<Arc<AtomicBool>>,
}

pub(super) fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Places {
    fn session(&self, id: &str) -> Result<Arc<Mutex<Session>>> {
        hold(&self.sessions)
            .get(id)
            .filter(|(made, _)| made.elapsed() < SESSION_TIME)
            .map(|(_, session)| Arc::clone(session))
            .ok_or_else(|| PlaceError::Invalid("This took too long. Connect again.".into()))
    }

    fn add_session(&self, session: Session) -> (String, Arc<Mutex<Session>>) {
        let id = uuid::Uuid::new_v4().to_string();
        let session = Arc::new(Mutex::new(session));
        let mut sessions = hold(&self.sessions);
        sessions.retain(|_, (made, _)| made.elapsed() < SESSION_TIME);
        while sessions.len() >= MAX_SESSIONS {
            let oldest = sessions
                .iter()
                .min_by_key(|(_, (made, _))| *made)
                .map(|(id, _)| id.clone());
            sessions.remove(&oldest.unwrap_or_default());
        }
        sessions.insert(id.clone(), (Instant::now(), Arc::clone(&session)));
        (id, session)
    }

    fn refuse_while_running(id: &str) -> Result<()> {
        if run::is_running(id) {
            return Err(PlaceError::Invalid(
                "Files are being copied right now. Stop that first or wait until it is done."
                    .into(),
            ));
        }
        Ok(())
    }
}

/// Called once at startup.
pub(crate) fn start(app: &AppHandle) {
    run::app_started(app);
    #[cfg(target_os = "android")]
    vault::use_google(app);
    app.manage(Places {
        vault: vault::system(app),
        sessions: Mutex::default(),
        timing: Mutex::default(),
        signing_in: Mutex::default(),
    });
    if !crate::acceptance::is_enabled() {
        super::schedule::start(app.clone());
    }
}

pub(super) fn open_manifest(app: &AppHandle) -> Result<Manifest> {
    Site::of(app)?.manifest()
}

pub(super) fn source_root(app: &AppHandle, source: &Source) -> Result<PathBuf> {
    Ok(Site::of(app)?.source(source))
}

/// Run blocking work with the places state.
async fn work<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&AppHandle, &Places) -> Result<T> + Send + 'static,
) -> Reply<T> {
    store::run_blocking(move || {
        let places = app.state::<Places>();
        work(&app, places.inner()).map_err(CommandError::from)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceView {
    id: String,
    name: String,
    kind: Kind,
    address: String,
    user: String,
    protection: Protection,
    allow_insecure: bool,
    has_secret: bool,
    folder: String,
    mode: Mode,
    /// Shown to the user; empty for the phone's own documents.
    source: String,
    auto: bool,
    wifi_only: bool,
    running: Option<Progress>,
    result: Option<Summary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacesList {
    /// A computer: folders can be chosen, and connected as places.
    has_folders: bool,
    /// The connection type is known, so "only on Wi-Fi" can be offered.
    has_wifi_choice: bool,
    /// Backups go on while the app is closed.
    in_background: bool,
    /// This build is registered with Google.
    has_google: bool,
    /// iCloud can only be reached from Apple's own devices.
    has_icloud: bool,
    places: Vec<PlaceView>,
}

fn shown(path: &Path) -> String {
    crate::display_path::display_string(path)
}

fn view(place: Place, result: Option<String>) -> PlaceView {
    PlaceView {
        running: run::progress(&place.id),
        result: result.and_then(|json| serde_json::from_str(&json).ok()),
        kind: place.connection.kind,
        address: place.connection.address,
        user: place.connection.user,
        protection: place.connection.protection,
        allow_insecure: place.connection.allow_insecure,
        has_secret: place.has_secret,
        folder: if place.connection.kind == Kind::Folder {
            shown(Path::new(&place.folder))
        } else {
            place.folder
        },
        mode: place.mode,
        source: match &place.source {
            Source::Library => String::new(),
            Source::Folder(path) => shown(path),
        },
        auto: place.auto,
        wifi_only: place.wifi_only,
        id: place.id,
        name: place.name,
    }
}

#[tauri::command]
pub async fn places_list(app: AppHandle, utc_offset_minutes: i32) -> Reply<PlacesList> {
    work(app, move |app, _| {
        let manifest = open_manifest(app)?;
        // Dates in file names are the user's; only the webview knows the zone.
        manifest.set_meta(
            "utcOffset",
            &utc_offset_minutes.clamp(-1440, 1440).to_string(),
        )?;
        Ok(PlacesList {
            has_folders: cfg!(desktop),
            has_wifi_choice: cfg!(target_os = "android"),
            in_background: cfg!(target_os = "android"),
            has_google: google::is_available(),
            has_icloud: cfg!(target_os = "ios"),
            places: manifest
                .places()?
                .into_iter()
                .map(|(place, result)| view(place, result))
                .collect(),
        })
    })
    .await
}

/// What was entered in the dialog. Dropped as soon as the session is made.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The place being changed. Its password is used again if none is given.
    place: Option<String>,
    kind: Kind,
    #[serde(default)]
    address: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    protection: Protection,
    #[serde(default)]
    allow_insecure: bool,
    #[serde(default)]
    secret: Secret,
    /// From `places_pick_key`.
    key_token: Option<String>,
    /// From `places_pick_folder`.
    folder_token: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum Connected {
    #[serde(rename_all = "camelCase")]
    Ready {
        session: String,
        /// Where browsing starts.
        folder: String,
        /// The address as it is really used.
        address: String,
    },
    /// The server can't encrypt. Ask whether to go on without.
    Unprotected,
    /// Show the fingerprint, then call `places_trust`.
    #[serde(rename_all = "camelCase")]
    Trust { session: String, server: Untrusted },
}

fn is_unprotected(connection: &Connection) -> bool {
    match connection.kind {
        Kind::Webdav => webdav::parse_address(&connection.address)
            .is_ok_and(|address| address.scheme() == "http"),
        Kind::Ftp => connection.protection == Protection::None,
        // Known once the server was asked; then the person agreed to it.
        Kind::Smb => connection.allow_insecure,
        Kind::Folder | Kind::Sftp | Kind::GoogleDrive | Kind::Icloud => false,
    }
}

/// The stored password goes only where it already went.
fn may_reuse_secret(old: &Connection, new: &Connection) -> bool {
    old.kind == new.kind
        && old.address == new.address
        && old.user == new.user
        && (is_unprotected(old) || !is_unprotected(new))
}

/// Bring the address into one form and refuse what cannot work.
fn checked_connection(draft: &Draft) -> Result<Connection> {
    let address = match draft.kind {
        Kind::Folder | Kind::GoogleDrive | Kind::Icloud => String::new(),
        Kind::Smb => host_text(smb::parse_address(&draft.address)?, 445),
        Kind::Webdav => webdav::parse_address(&draft.address)?.to_string(),
        Kind::Sftp => host_text(sftp::parse_host(&draft.address, "sftp", 22)?, 22),
        Kind::Ftp => {
            let port = if draft.protection == Protection::EncryptedImplicit {
                990
            } else {
                21
            };
            host_text(sftp::parse_host(&draft.address, "ftp", port)?, port)
        }
    };
    let user = draft.user.trim().to_owned();
    if user.len() > 200 || user.chars().any(char::is_control) {
        return Err(PlaceError::Invalid("This user name can't be used.".into()));
    }
    if user.is_empty() && matches!(draft.kind, Kind::Sftp | Kind::Ftp) {
        return Err(PlaceError::Invalid("Enter the user name.".into()));
    }
    Ok(Connection {
        kind: draft.kind,
        address,
        user,
        protection: draft.protection,
        allow_insecure: draft.allow_insecure,
        trusted: None,
    })
}

fn host_text((host, port): (String, u16), default: u16) -> String {
    let host = if host.contains(':') {
        format!("[{host}]")
    } else {
        host
    };
    if port == default {
        host
    } else {
        format!("{host}:{port}")
    }
}

fn attempt(id: String, session: &Mutex<Session>) -> Result<Connected> {
    let mut session = hold(session);
    let root = session.folder.clone().unwrap_or_else(|| "/".into());
    let asks = session.connection.kind == Kind::Smb;
    match connect(&session.connection, &session.secret, &root) {
        Ok(mut backend) => {
            let folder = backend.home()?;
            session.backend = Some(backend);
            Ok(Connected::Ready {
                session: id,
                folder,
                address: session.connection.address.clone(),
            })
        }
        Err(PlaceError::Untrusted(server)) => {
            session.shown = Some(server.fingerprint.clone());
            Ok(Connected::Trust {
                session: id,
                server: *server,
            })
        }
        Err(PlaceError::Insecure) if asks => Ok(Connected::Unprotected),
        Err(error) => Err(error),
    }
}

/// "Sign in with Google": the person's browser on a computer, the system's own
/// window on a phone. Answers when they are done.
#[tauri::command]
pub async fn places_google(app: AppHandle, place: Option<String>) -> Reply<Connected> {
    work(app, move |app, places| {
        if !google::is_available() {
            return Err(PlaceError::Invalid(
                "Google Drive is not available in this version of the app.".into(),
            ));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        std::mem::replace(&mut *hold(&places.signing_in), Arc::clone(&cancel))
            .store(true, Ordering::Relaxed);
        #[cfg(desktop)]
        let secret = google::sign_in(
            |page| {
                use tauri_plugin_opener::OpenerExt;
                app.opener().open_url(page, None::<&str>).map_err(|_| {
                    PlaceError::Local("Your browser could not be opened for the sign-in.".into())
                })
            },
            &cancel,
        )?;
        #[cfg(target_os = "android")]
        let secret = Secret::with_access(vault::ask_google(app)?);
        #[cfg(target_os = "ios")]
        let secret = Secret::default();
        let secret = Arc::new(secret);
        let mut backend = DriveBackend::connect(google::Access::of("", &secret), "/")?;
        let connection = Connection {
            kind: Kind::GoogleDrive,
            address: String::new(),
            user: backend.account()?,
            protection: Protection::default(),
            allow_insecure: false,
            trusted: None,
        };
        let folder = backend.home()?;
        let (id, _) = places.add_session(Session {
            connection,
            // On a phone the system keeps the sign-in; an hour's token is not worth storing.
            secret: if cfg!(desktop) {
                secret
            } else {
                Arc::default()
            },
            folder: None,
            place,
            shown: None,
            backend: Some(Box::new(backend)),
        });
        Ok(Connected::Ready {
            session: id,
            folder,
            address: String::new(),
        })
    })
    .await
}

#[tauri::command]
pub fn places_google_cancel(places: State<'_, Places>) {
    hold(&places.signing_in).store(true, Ordering::Relaxed);
}

/// Whether a server is in the local network, for which Android asks the person.
#[cfg(any(target_os = "android", test))]
fn is_at_home(address: &str) -> bool {
    use std::net::{IpAddr, ToSocketAddrs};
    let url = url::Url::parse(address)
        .ok()
        .filter(url::Url::has_host)
        .or_else(|| url::Url::parse(&format!("x://{address}")).ok());
    let Some(host) = url.as_ref().and_then(url::Url::host_str) else {
        return false;
    };
    let host = host.trim_matches(['[', ']']);
    let near = |ip: IpAddr| match ip.to_canonical() {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            // The last is what Tailscale gives out.
            ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b))
        }
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
    };
    if let Ok(ip) = host.parse() {
        return near(ip);
    }
    !host.contains('.')
        || host.ends_with(".local")
        || (host, 443)
            .to_socket_addrs()
            .is_ok_and(|mut found| found.any(|address| near(address.ip())))
}

/// "Test connection".
#[tauri::command]
pub async fn places_connect(app: AppHandle, draft: Draft) -> Reply<Connected> {
    work(app, move |app, places| {
        let mut connection = checked_connection(&draft)?;
        let state = app.state::<SharedState>();
        let old = match &draft.place {
            Some(id) => Some(open_manifest(app)?.place(id)?),
            None => None,
        };
        if let Some(old) = &old
            && old.connection.kind == connection.kind
            && old.connection.address == connection.address
        {
            connection.trusted.clone_from(&old.connection.trusted);
            if connection.kind == Kind::GoogleDrive {
                // Only Google's own window changes the account.
                connection.user.clone_from(&old.connection.user);
            }
        } else if connection.kind == Kind::GoogleDrive {
            return Err(PlaceError::Invalid("Sign in with Google first.".into()));
        }
        let mut secret = draft.secret.clone();
        if let Some(token) = draft.key_token.clone() {
            let path = store::peek_path_grant(state.inner(), &token, PathGrantKind::PlaceKey)
                .map_err(as_invalid)?;
            secret.set_key(read_key(&path)?);
        }
        if secret.is_empty()
            && let Some(old) = &old
            && old.has_secret
        {
            if !may_reuse_secret(&old.connection, &connection) {
                return Err(PlaceError::Invalid(
                    "Enter the password again, because the connection changed.".into(),
                ));
            }
            secret = places
                .vault
                .get(&old.id)?
                .ok_or(PlaceError::SecretMissing)?;
        }
        secret.check()?;
        #[cfg(target_os = "android")]
        if is_at_home(&connection.address) {
            vault::allow_local_network(app)?;
        }
        let folder = if connection.kind == Kind::Folder {
            Some(match (draft.folder_token.clone(), &old) {
                (Some(token), _) => {
                    let path =
                        store::peek_path_grant(state.inner(), &token, PathGrantKind::PlaceFolder)
                            .map_err(as_invalid)?;
                    text_of(&path)?
                }
                (None, Some(old)) => old.folder.clone(),
                (None, None) => return Err(PlaceError::Invalid("Choose a folder.".into())),
            })
        } else {
            None
        };
        let (id, session) = places.add_session(Session {
            connection,
            secret: Arc::new(secret),
            folder,
            place: draft.place.clone(),
            shown: None,
            backend: None,
        });
        attempt(id, &session)
    })
    .await
}

fn as_invalid(error: CommandError) -> PlaceError {
    PlaceError::Invalid(error.to_string())
}

fn text_of(path: &Path) -> Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| PlaceError::Invalid("The folder's name can't be used.".into()))
}

fn read_key(path: &Path) -> Result<String> {
    use std::io::Read;
    let mut text = String::new();
    std::fs::File::open(path)
        .map_err(super::local)?
        .take(17 * 1024)
        .read_to_string(&mut text)
        .map_err(|_| {
            PlaceError::Invalid("This is not a private key that can be used here.".into())
        })?;
    Ok(text)
}

/// The user compared the fingerprint and accepts it.
#[tauri::command]
pub async fn places_trust(
    app: AppHandle,
    session: String,
    fingerprint: String,
) -> Reply<Connected> {
    work(app, move |_, places| {
        let found = places.session(&session)?;
        {
            let mut open = hold(&found);
            if open.shown.as_deref() != Some(fingerprint.as_str()) {
                return Err(PlaceError::Invalid(
                    "The server's identity changed again. Connect again.".into(),
                ));
            }
            open.connection.trusted = Some(fingerprint);
        }
        attempt(session, &found)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folders {
    folder: String,
    parent: Option<String>,
    names: Vec<String>,
    /// More than can be shown.
    more: bool,
    /// Whether there are files in it already.
    has_files: bool,
}

fn browse(session: &mut Session, folder: &str) -> Result<Folders> {
    let folder = check_server_folder(folder)?;
    let backend = session
        .backend
        .as_mut()
        .ok_or_else(|| PlaceError::Invalid("Connect first.".into()))?;
    let look = |backend: &mut Box<dyn Backend>| {
        let mut names = Vec::new();
        let mut has_files = false;
        backend.set_root(&folder);
        backend.list(&RelPath::root(), &mut |entry| {
            has_files |= entry.kind == EntryKind::File;
            if entry.kind == EntryKind::Folder
                && !is_ignored(&entry.name)
                && check_name(&entry.name).is_ok()
            {
                names.push(entry.name);
            }
            Ok(())
        })?;
        Ok((names, has_files))
    };
    let (mut names, has_files) = match look(backend) {
        // The connection may have been closed while the user was reading.
        Err(PlaceError::Unreachable(_)) => {
            backend.reconnect()?;
            look(backend)?
        }
        other => other?,
    };
    names.sort_by_cached_key(|name| name.to_lowercase());
    let more = names.len() > MAX_FOLDERS_SHOWN;
    names.truncate(MAX_FOLDERS_SHOWN);
    let parent = (folder != "/").then(|| {
        folder
            .rsplit_once('/')
            .map_or(
                "/",
                |(parent, _)| if parent.is_empty() { "/" } else { parent },
            )
            .to_owned()
    });
    Ok(Folders {
        folder,
        parent,
        names,
        more,
        has_files,
    })
}

#[tauri::command]
pub async fn places_browse(app: AppHandle, session: String, folder: String) -> Reply<Folders> {
    work(app, move |_, places| {
        let session = places.session(&session)?;
        browse(&mut hold(&session), &folder)
    })
    .await
}

#[tauri::command]
pub async fn places_create_folder(
    app: AppHandle,
    session: String,
    folder: String,
    name: String,
) -> Reply<Folders> {
    work(app, move |_, places| {
        let name = RelPath::root().join(name.trim())?;
        let session = places.session(&session)?;
        let mut session = hold(&session);
        let folder = check_server_folder(&folder)?;
        let backend = session
            .backend
            .as_mut()
            .ok_or_else(|| PlaceError::Invalid("Connect first.".into()))?;
        backend.set_root(&folder);
        backend.mkdir(&name)?;
        browse(&mut session, &super::path::join_server(&folder, &name))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    token: String,
    /// To show, not to send back.
    label: String,
}

#[cfg(mobile)]
#[tauri::command]
pub async fn places_pick_folder(
    _title: String,
    _location: Option<String>,
) -> Reply<Option<Picked>> {
    Err(CommandError::Unavailable(
        "Folders can't be chosen on this device.".into(),
    ))
}

#[cfg(mobile)]
#[tauri::command]
pub async fn places_pick_key() -> Reply<Option<Picked>> {
    Err(CommandError::Unavailable(
        "Paste the key on this device.".into(),
    ))
}

/// The native folder dialog, for documents here and for folder places.
#[cfg(desktop)]
#[tauri::command]
pub async fn places_pick_folder(
    app: AppHandle,
    state: State<'_, SharedState>,
    title: String,
    location: Option<String>,
) -> Reply<Option<Picked>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = store::run_blocking(move || {
        let title: String = title
            .chars()
            .filter(|ch| !ch.is_control())
            .take(80)
            .collect();
        let mut dialog = app.dialog().file().set_title(title);
        if let Some(folder) = location.as_deref().and_then(crate::cloud_folders::resolve) {
            dialog = dialog.set_directory(folder);
        }
        dialog
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
            .map(|path| {
                crate::security::canonical_workspace(&path.to_string_lossy())
                    .map_err(CommandError::from)
            })
            .transpose()
    })
    .await?;
    picked
        .map(|path| issue(state.inner(), path, PathGrantKind::PlaceFolder))
        .transpose()
}

#[cfg(desktop)]
#[tauri::command]
pub async fn places_pick_key(
    app: AppHandle,
    state: State<'_, SharedState>,
) -> Reply<Option<Picked>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = store::run_blocking(move || {
        let mut dialog = app.dialog().file().set_title("Choose the private key");
        if let Ok(home) = app.path().home_dir()
            && home.join(".ssh").is_dir()
        {
            dialog = dialog.set_directory(home.join(".ssh"));
        }
        Ok(dialog
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok()))
    })
    .await?;
    picked
        .map(|path| issue(state.inner(), path, PathGrantKind::PlaceKey))
        .transpose()
}

#[cfg(desktop)]
fn issue(state: &SharedState, path: PathBuf, kind: PathGrantKind) -> Reply<Picked> {
    let label = shown(&path);
    let grant = store::issue_path_grant(state, path, kind)?;
    Ok(Picked {
        token: grant.token,
        label,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    name: String,
    /// On the server; ignored for folder places.
    #[serde(default)]
    folder: String,
    mode: Mode,
    /// The documents folder, from `places_pick_folder`.
    source_token: Option<String>,
    auto: bool,
    #[serde(default)]
    wifi_only: bool,
}

fn refuse_nested(source: &Path, folder: &Path) -> Result<()> {
    let real = |path: &Path| path.canonicalize().map_err(super::local);
    let (source, folder) = (real(source)?, real(folder)?);
    if source.starts_with(&folder) || folder.starts_with(&source) {
        return Err(PlaceError::Invalid(
            "Choose a folder outside your documents folder. A copy inside itself would grow with every run."
                .into(),
        ));
    }
    Ok(())
}

/// Save what the dialog set up, and run it for the first time.
#[tauri::command]
pub async fn places_save(app: AppHandle, session: String, choices: Choices) -> Reply<String> {
    work(app, move |app, places| {
        let found = places.session(&session)?;
        let open = hold(&found);
        if open.backend.is_none() {
            return Err(PlaceError::Invalid("Connect first.".into()));
        }
        let manifest = open_manifest(app)?;
        let old = match &open.place {
            Some(id) => {
                Places::refuse_while_running(id)?;
                Some(manifest.place(id)?)
            }
            None => None,
        };
        let source = if cfg!(mobile) {
            Source::Library
        } else {
            match (choices.source_token.clone(), &old) {
                (Some(token), _) => Source::Folder(
                    store::peek_path_grant(
                        app.state::<SharedState>().inner(),
                        &token,
                        PathGrantKind::PlaceFolder,
                    )
                    .map_err(as_invalid)?,
                ),
                (None, Some(old)) => old.source.clone(),
                (None, None) => {
                    return Err(PlaceError::Invalid(
                        "Choose the folder with your documents.".into(),
                    ));
                }
            }
        };
        let folder = match &open.folder {
            Some(folder) => {
                refuse_nested(&source_root(app, &source)?, Path::new(folder))?;
                folder.clone()
            }
            None => check_server_folder(&choices.folder)?,
        };
        if folder == "/" && matches!(open.connection.kind, Kind::Smb | Kind::GoogleDrive) {
            return Err(PlaceError::Invalid("Open a folder first.".into()));
        }
        let name: String = choices
            .name
            .chars()
            .filter(|ch| !ch.is_control())
            .take(60)
            .collect();
        let name = name.trim();
        if name.is_empty() {
            return Err(PlaceError::Invalid("Give it a name.".into()));
        }
        let place = Place {
            id: old
                .as_ref()
                .map_or_else(|| uuid::Uuid::new_v4().to_string(), |old| old.id.clone()),
            name: name.to_owned(),
            connection: open.connection.clone(),
            folder,
            mode: choices.mode,
            source,
            has_secret: !open.secret.is_empty(),
            auto: choices.auto,
            wifi_only: choices.wifi_only,
        };
        if place.has_secret {
            places.vault.put(&place.id, &open.secret)?;
        } else if old.as_ref().is_some_and(|old| old.has_secret) {
            places.vault.remove(&place.id)?;
        }
        if let Some(old) = &old
            && !same_pair(old, &place)
        {
            manifest.forget_files(&place.id)?;
        }
        if let Err(error) = manifest.save_place(&place) {
            if old.is_none() {
                let _ = places.vault.remove(&place.id);
            }
            return Err(error);
        }
        drop(open);
        hold(&places.sessions).remove(&session);
        launch(app, &place.id, Answer::Ask);
        plan_background(app);
        Ok(place.id)
    })
    .await
}

/// Whether the record of the last run still describes these two folders. A
/// change of mode counts too: a backup knows files that were deleted here long
/// ago, and syncing must not delete them at the place.
fn same_pair(old: &Place, new: &Place) -> bool {
    old.connection.kind == new.connection.kind
        && old.connection.address == new.connection.address
        && old.connection.user == new.connection.user
        && old.folder == new.folder
        && old.source == new.source
        && old.mode == new.mode
}

/// Tell the phone whether, and on which connections, to wake the app up.
pub(super) fn plan_background(app: &AppHandle) {
    #[cfg(target_os = "android")]
    if let Ok(places) = open_manifest(app).and_then(|manifest| manifest.places()) {
        let auto = || places.iter().filter(|(place, _)| place.auto);
        vault::plan_background(
            app,
            auto().next().is_some(),
            auto().all(|(place, _)| place.wifi_only),
        );
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// Forget the place. The files stay where they are, on both sides.
#[tauri::command]
pub async fn places_remove(app: AppHandle, id: String) -> Reply<()> {
    work(app, move |app, places| {
        Places::refuse_while_running(&id)?;
        let manifest = open_manifest(app)?;
        let place = manifest.place(&id)?;
        if place.has_secret {
            places.vault.remove(&id)?;
        }
        manifest.remove_place(&id)?;
        hold(&places.timing).remove(&id);
        plan_background(app);
        changed(&id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn places_set_auto(app: AppHandle, id: String, auto: bool, wifi_only: bool) -> Reply<()> {
    work(app, move |app, _| {
        let manifest = open_manifest(app)?;
        let mut place = manifest.place(&id)?;
        place.auto = auto;
        place.wifi_only = wifi_only;
        manifest.save_place(&place)?;
        plan_background(app);
        changed(&id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn places_run(app: AppHandle, id: String, answer: Answer) -> Reply<()> {
    work(app, move |app, _| {
        open_manifest(app)?.place(&id)?;
        launch(app, &id, answer);
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn places_cancel(id: String) {
    run::stop(&id);
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoredEvent<'a> {
    id: &'a str,
    folder: String,
    summary: Summary,
}

/// "Restored from <place> <date>", the first that is free.
fn restore_folder(parent: &Path, place: &str, day: &str) -> PathBuf {
    let name = format!("Restored from {} {day}", name_for_files(place));
    (1..)
        .map(|attempt| {
            parent.join(if attempt == 1 {
                name.clone()
            } else {
                format!("{name} {attempt}")
            })
        })
        .find(|path| !path.exists())
        .unwrap_or_default()
}

/// Copy everything from the place into a new folder. Nothing existing changes.
#[tauri::command]
pub async fn places_restore(app: AppHandle, id: String, folder_token: Option<String>) -> Reply<()> {
    work(app, move |app, _| {
        Places::refuse_while_running(&id)?;
        let manifest = open_manifest(app)?;
        let place = manifest.place(&id)?;
        let parent = if cfg!(mobile) {
            source_root(app, &Source::Library)?
        } else {
            let token =
                folder_token.ok_or_else(|| PlaceError::Invalid("Choose a folder.".into()))?;
            store::take_path_grant(
                app.state::<SharedState>().inner(),
                token,
                PathGrantKind::PlaceFolder,
            )
            .map_err(as_invalid)?
        };
        let day = Stamp::at(super::backend::now_secs(), utc_offset(&manifest)).day;
        let target = restore_folder(&parent, &place.name, &day);
        let slot = Slot::take(Site::of(app)?, &id)
            .ok_or_else(|| PlaceError::Invalid("Files are being copied right now.".into()))?;
        changed(&id);
        spawn(slot, move |slot| {
            let summary = match open_remote(slot, &place, None) {
                Ok(mut remote) => engine::restore(&mut remote, &target, &mut slot.reporter()),
                Err(error) => {
                    let mut summary = Summary::default();
                    summary.fail(&error);
                    summary
                }
            };
            emit(
                "place-restored",
                RestoredEvent {
                    id: &slot.id,
                    folder: if cfg!(mobile) {
                        target
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned()
                    } else {
                        shown(&target)
                    },
                    summary,
                },
            );
        });
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(kind: Kind, address: &str) -> Draft {
        serde_json::from_value(serde_json::json!({
            "kind": kind, "address": address, "user": "me",
            "secret": { "password": "not-shown" }
        }))
        .unwrap()
    }

    #[test]
    fn a_saved_password_is_not_sent_somewhere_else() {
        let old = checked_connection(&draft(Kind::Webdav, "https://nas.test/dav/")).unwrap();
        assert_eq!(old.address, "https://nas.test/dav");
        assert!(may_reuse_secret(&old, &old.clone()));
        for address in ["https://evil.test/dav", "http://nas.test/dav"] {
            let new = checked_connection(&draft(Kind::Webdav, address)).unwrap();
            assert!(!may_reuse_secret(&old, &new), "{address}");
        }
        let safe = checked_connection(&draft(Kind::Ftp, "nas.test")).unwrap();
        let open = Connection {
            protection: Protection::None,
            ..safe.clone()
        };
        assert!(!may_reuse_secret(&safe, &open));
        assert!(may_reuse_secret(&open, &safe));
    }

    #[test]
    fn servers_at_home_are_recognised() {
        for home in [
            "nas",
            "nas.local:2222",
            "192.168.1.10",
            "100.101.102.103",
            "[fd7a::1]:445",
            "http://10.0.0.2:8080/dav",
        ] {
            assert!(is_at_home(home), "{home}");
        }
        for away in ["8.8.8.8", "https://1.1.1.1/dav", "100.200.1.1", ""] {
            assert!(!is_at_home(away), "{away}");
        }
    }

    #[test]
    fn addresses_have_one_form() {
        let address = |kind, text| checked_connection(&draft(kind, text)).unwrap().address;
        assert_eq!(address(Kind::Sftp, "sftp://NAS.local:22/"), "nas.local");
        assert_eq!(address(Kind::Sftp, "[::1]:2222"), "[::1]:2222");
        assert_eq!(address(Kind::Ftp, "nas.local:2121"), "nas.local:2121");
    }

    #[test]
    fn a_backup_cannot_be_inside_the_documents() {
        let root = tempfile::tempdir().unwrap();
        let inner = root.path().join("backup");
        let other = root.path().join("backup 2");
        std::fs::create_dir(&inner).unwrap();
        std::fs::create_dir(&other).unwrap();
        assert!(refuse_nested(root.path(), &inner).is_err());
        assert!(refuse_nested(&inner, root.path()).is_err());
        assert!(refuse_nested(&inner, &inner).is_err());
        assert!(refuse_nested(&inner, &other).is_ok());
    }

    #[test]
    fn what_the_webview_gets_holds_no_secret() {
        let connection = checked_connection(&draft(Kind::Sftp, "nas.local")).unwrap();
        let place = Place {
            id: "1".into(),
            name: "NAS".into(),
            connection,
            folder: "/home".into(),
            mode: Mode::Backup,
            source: Source::Library,
            has_secret: true,
            auto: true,
            wifi_only: false,
        };
        assert!(!serde_json::to_string(&place).unwrap().contains("not-shown"));
    }
}
