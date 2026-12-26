//! ./src-tauri/src/places/test_servers.rs
//! Small WebDAV, FTP and SFTP servers for the tests, on 127.0.0.1 and with a
//! temporary folder behind them. They speak just enough of each protocol, and
//! answer the way common servers do.

use super::folder::meta_of;
use base64::{Engine, engine::general_purpose::STANDARD};
use russh::keys::{Algorithm, PrivateKey, PublicKey};
use russh_sftp::protocol::{
    Attrs, Data, File as SftpFile, FileAttributes, Handle, Name, OpenFlags, SftpHandle, SftpString,
    Status, StatusCode, Version,
};
use rustls::pki_types::PrivatePkcs8KeyDer;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::Duration;

pub(super) const USER: &str = "tester";

/// A password made up for this run of the tests.
pub(super) fn password() -> &'static str {
    static PASSWORD: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PASSWORD.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

pub(super) struct Server {
    pub root: tempfile::TempDir,
    pub port: u16,
    /// Requests until the server drops every connection. Negative: never.
    pub patience: Arc<AtomicI64>,
    stop: Arc<AtomicBool>,
    pub fingerprint: String,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wakes the accept loop.
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn out_of_patience(patience: &AtomicI64) -> bool {
    let left = patience.load(Ordering::SeqCst);
    if left > 0 {
        patience.store(left - 1, Ordering::SeqCst);
    }
    left == 0
}

trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}

struct Tls {
    config: Arc<rustls::ServerConfig>,
    fingerprint: String,
}

fn self_signed() -> Tls {
    let made = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    let der = made.cert.der().clone();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(
        vec![der.clone()],
        PrivatePkcs8KeyDer::from(made.signing_key.serialize_der()).into(),
    )
    .unwrap();
    Tls {
        config: Arc::new(config),
        fingerprint: super::tls::fingerprint(&der),
    }
}

fn secure(stream: TcpStream, tls: &Tls) -> Box<dyn Stream> {
    let session = rustls::ServerConnection::new(Arc::clone(&tls.config)).unwrap();
    Box::new(Secure(rustls::StreamOwned::new(session, stream)))
}

/// Says goodbye, as TLS wants it.
struct Secure(rustls::StreamOwned<rustls::ServerConnection, TcpStream>);

impl Read for Secure {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buffer)
    }
}

impl Write for Secure {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.0.write(buffer)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl Drop for Secure {
    fn drop(&mut self) {
        self.0.conn.send_close_notify();
        let _ = self.0.flush();
    }
}

fn serve(tls: Option<Tls>, talk: fn(TcpStream, &Path, Option<&Tls>, &AtomicI64)) -> Server {
    let root = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = Server {
        port: listener.local_addr().unwrap().port(),
        root,
        patience: Arc::new(AtomicI64::new(-1)),
        stop: Arc::default(),
        fingerprint: tls
            .as_ref()
            .map(|tls| tls.fingerprint.clone())
            .unwrap_or_default(),
    };
    let (path, stop) = (server.root.path().to_path_buf(), Arc::clone(&server.stop));
    let (tls, patience) = (Arc::new(tls), Arc::clone(&server.patience));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = stream else { continue };
            let _ = stream.set_nodelay(true);
            let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
            let (path, tls, patience) = (path.clone(), Arc::clone(&tls), Arc::clone(&patience));
            std::thread::spawn(move || talk(stream, &path, tls.as_ref().as_ref(), &patience));
        }
    });
    server
}

fn under(root: &Path, path: &str) -> PathBuf {
    path.split('/')
        .filter(|part| !part.is_empty())
        .fold(root.to_path_buf(), |full, part| full.join(part))
}

// ---- WebDAV -------------------------------------------------------------

pub(super) fn webdav(encrypted: bool) -> Server {
    serve(
        encrypted.then(self_signed),
        |stream, root, tls, patience| {
            let stream: Box<dyn Stream> = match tls {
                Some(tls) => secure(stream, tls),
                None => Box::new(stream),
            };
            let mut stream = BufReader::new(stream);
            while !out_of_patience(patience) && webdav_request(&mut stream, root).is_some() {}
        },
    )
}

pub(super) struct Request {
    pub method: String,
    pub target: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

fn read_request(stream: &mut BufReader<Box<dyn Stream>>) -> Option<Request> {
    let mut line = String::new();
    stream
        .read_line(&mut line)
        .ok()
        .filter(|count| *count > 0)?;
    let mut parts = line.split_whitespace();
    let (method, target) = (parts.next()?.to_owned(), parts.next()?.to_owned());
    let mut headers = HashMap::new();
    loop {
        let mut header = String::new();
        stream.read_line(&mut header).ok()?;
        let Some((name, value)) = header.trim_end().split_once(':') else {
            break;
        };
        headers.insert(name.to_ascii_lowercase(), value.trim().to_owned());
    }
    let length: u64 = headers
        .get("content-length")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let mut body = Vec::new();
    stream.take(length).read_to_end(&mut body).ok()?;
    if body.len() as u64 != length {
        return None;
    }
    Some(Request {
        method,
        target,
        headers,
        body,
    })
}

fn respond(
    stream: &mut BufReader<Box<dyn Stream>>,
    status: u16,
    extra: &str,
    answer: &[u8],
) -> Option<()> {
    write!(
        stream.get_mut(),
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\n{extra}\r\n",
        answer.len()
    )
    .ok()?;
    stream.get_mut().write_all(answer).ok()?;
    stream.get_mut().flush().ok()
}

/// A web server that hands every request to `answer`.
pub(super) fn serve_http(answer: fn(&Path, &Request) -> (u16, String, Vec<u8>)) -> Server {
    static ANSWERS: std::sync::Mutex<Vec<(PathBuf, HttpAnswer)>> =
        std::sync::Mutex::new(Vec::new());
    let server = serve(None, |stream, root, _, patience| {
        let mut stream = BufReader::new(Box::new(stream) as Box<dyn Stream>);
        while !out_of_patience(patience) {
            let Some(request) = read_request(&mut stream) else {
                break;
            };
            let answer = ANSWERS
                .lock()
                .unwrap()
                .iter()
                .find(|(path, _)| path == root)
                .map(|(_, answer)| *answer);
            let Some((status, extra, body)) = answer.map(|answer| answer(root, &request)) else {
                break;
            };
            if respond(&mut stream, status, &extra, &body).is_none() {
                break;
            }
        }
    });
    ANSWERS
        .lock()
        .unwrap()
        .push((server.root.path().to_path_buf(), answer));
    server
}

type HttpAnswer = fn(&Path, &Request) -> (u16, String, Vec<u8>);

fn webdav_request(stream: &mut BufReader<Box<dyn Stream>>, root: &Path) -> Option<()> {
    let request = read_request(stream)?;
    let (status, extra, answer) = webdav_answer(
        root,
        &request.method,
        &request.target,
        &request.headers,
        &request.body,
    );
    respond(stream, status, extra, &answer)
}

type Answer = (u16, &'static str, Vec<u8>);

fn webdav_answer(
    root: &Path,
    method: &str,
    target: &str,
    headers: &HashMap<String, String>,
    body: &[u8],
) -> Answer {
    let empty = |status| (status, "", Vec::new());
    let expected = format!(
        "Basic {}",
        STANDARD.encode(format!("{USER}:{}", password()))
    );
    if headers.get("authorization") != Some(&expected) {
        return (401, "WWW-Authenticate: Basic realm=\"x\"\r\n", Vec::new());
    }
    let decode = |raw: &str| crate::store::percent_decode(raw);
    if target.starts_with("/moved") {
        return (301, "Location: http://127.0.0.1:1/\r\n", Vec::new());
    }
    // Files live below /dav, or where Nextcloud has them.
    let Some(local) = target
        .strip_prefix("/dav")
        .or_else(|| target.strip_prefix("/remote.php/dav/files/tester"))
    else {
        return empty(if method == "GET" { 200 } else { 405 });
    };
    let path = under(root, &decode(local));
    match method {
        "PROPFIND" => {
            let Ok(metadata) = fs::metadata(&path) else {
                return empty(404);
            };
            let mut xml = String::from(
                "<?xml version=\"1.0\"?><D:multistatus xmlns:D=\"DAV:\" xmlns:x=\"urn:x\">",
            );
            let base = &target.trim_end_matches('/').replace('&', "&amp;");
            webdav_entry(&mut xml, base, &metadata);
            if headers.get("depth").is_some_and(|depth| depth == "1") && metadata.is_dir() {
                for entry in fs::read_dir(&path).unwrap().flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let encoded: String =
                        url::form_urlencoded::byte_serialize(name.as_bytes()).collect();
                    let href = format!("{base}/{}", encoded.replace('+', "%20"));
                    if let Ok(metadata) = entry.metadata() {
                        webdav_entry(&mut xml, &href, &metadata);
                    }
                }
            }
            xml.push_str("</D:multistatus>");
            (207, "Content-Type: application/xml\r\n", xml.into_bytes())
        }
        "GET" => fs::read(&path).map_or_else(|_| empty(404), |bytes| (200, "", bytes)),
        "PUT" => empty(if fs::write(&path, body).is_ok() {
            201
        } else {
            409
        }),
        "MKCOL" if path.exists() => empty(405),
        "MKCOL" => empty(if fs::create_dir(&path).is_ok() {
            201
        } else {
            409
        }),
        "MOVE" => {
            let destination = url::Url::parse(&headers["destination"]).unwrap();
            let to = destination
                .path()
                .strip_prefix("/dav")
                .or_else(|| {
                    destination
                        .path()
                        .strip_prefix("/remote.php/dav/files/tester")
                })
                .unwrap()
                .to_owned();
            let to = under(root, &decode(&to));
            if to.exists() {
                return empty(412);
            }
            empty(if fs::rename(&path, to).is_ok() {
                201
            } else {
                409
            })
        }
        "DELETE" => {
            let done = if path.is_dir() {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
            empty(if done.is_ok() { 204 } else { 404 })
        }
        _ => empty(405),
    }
}

fn webdav_entry(xml: &mut String, href: &str, metadata: &fs::Metadata) {
    let kind = if metadata.is_dir() {
        "<D:resourcetype><D:collection/></D:resourcetype>".to_owned()
    } else {
        let meta = meta_of(metadata);
        format!(
            "<D:resourcetype/><D:getcontentlength>{}</D:getcontentlength><D:getetag>\"{}\"</D:getetag>",
            meta.size, meta.token
        )
    };
    let slash = if metadata.is_dir() { "/" } else { "" };
    xml.push_str(&format!(
        "<D:response><D:href>{href}{slash}</D:href><D:propstat><D:prop>{kind}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
    ));
}

// ---- FTP ----------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum FtpKind {
    Plain,
    /// Without `MLSD`, as old servers.
    PlainOld,
    Explicit,
    Implicit,
}

pub(super) fn ftp(kind: FtpKind) -> Server {
    match kind {
        FtpKind::Plain => serve(None, |stream, root, _, patience| {
            ftp_session(stream, root, None, patience, FtpKind::Plain);
        }),
        FtpKind::PlainOld => serve(None, |stream, root, _, patience| {
            ftp_session(stream, root, None, patience, FtpKind::PlainOld);
        }),
        FtpKind::Explicit => serve(Some(self_signed()), |stream, root, tls, patience| {
            ftp_session(stream, root, tls, patience, FtpKind::Explicit);
        }),
        FtpKind::Implicit => serve(Some(self_signed()), |stream, root, tls, patience| {
            ftp_session(stream, root, tls, patience, FtpKind::Implicit);
        }),
    }
}

fn ftp_session(
    raw: TcpStream,
    root: &Path,
    tls: Option<&Tls>,
    patience: &AtomicI64,
    kind: FtpKind,
) {
    let _ = ftp_talk(raw, root, tls, patience, kind);
}

fn ftp_line(control: &mut dyn Stream) -> Option<String> {
    let mut line = Vec::new();
    let mut byte = [0];
    while control.read(&mut byte).ok()? == 1 {
        if byte[0] == b'\n' {
            return Some(String::from_utf8_lossy(&line).trim_end().to_owned());
        }
        line.push(byte[0]);
    }
    None
}

fn ftp_talk(
    raw: TcpStream,
    root: &Path,
    tls: Option<&Tls>,
    patience: &AtomicI64,
    kind: FtpKind,
) -> Option<()> {
    let second = raw.try_clone().ok()?;
    let mut control: Box<dyn Stream> = if kind == FtpKind::Implicit {
        secure(raw, tls?)
    } else {
        Box::new(raw)
    };
    let mut raw = Some(second);
    let say = |control: &mut Box<dyn Stream>, text: &str| {
        control.write_all(format!("{text}\r\n").as_bytes()).ok()?;
        control.flush().ok()
    };
    say(&mut control, "220 ready")?;
    let (mut signed_in, mut protected) = (false, false);
    let mut folder = "/".to_owned();
    let mut from: Option<PathBuf> = None;
    let mut passive: Option<TcpListener> = None;
    while let Some(line) = ftp_line(control.as_mut()) {
        if out_of_patience(patience) {
            return None;
        }
        let (command, argument) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let command = command.to_ascii_uppercase();
        let full = if argument.starts_with('/') {
            argument.to_owned()
        } else {
            format!("{folder}/{argument}")
        };
        let path = under(root, &full);
        let ok = |done: std::io::Result<()>, text: &str| match done {
            Ok(()) => text.to_owned(),
            Err(_) => "550 No such file or directory".to_owned(),
        };
        if !signed_in && !matches!(command.as_str(), "USER" | "PASS" | "AUTH" | "PBSZ" | "PROT") {
            say(&mut control, "530 Please login")?;
            continue;
        }
        let answer = match command.as_str() {
            "AUTH" if kind == FtpKind::Explicit => {
                say(&mut control, "234 go ahead")?;
                control = secure(raw.take()?, tls?);
                continue;
            }
            "USER" if kind == FtpKind::Explicit && raw.is_some() => {
                "530 encryption is required".into()
            }
            "USER" => "331 password please".into(),
            "PASS" => {
                signed_in = argument == password();
                if signed_in { "230 hello" } else { "530 wrong" }.into()
            }
            "PBSZ" => "200 ok".into(),
            "PROT" => {
                protected = argument == "P";
                "200 ok".into()
            }
            "TYPE" | "OPTS" | "NOOP" => "200 ok".into(),
            "FEAT" if kind == FtpKind::PlainOld => "211-Features\r\n UTF8\r\n211 End".into(),
            "FEAT" => "211-Features\r\n UTF8\r\n MLST type*;size*;modify*;\r\n211 End".into(),
            "PWD" => format!("257 \"{folder}\" is current"),
            "CWD" if path.is_dir() => {
                folder = full;
                "250 ok".into()
            }
            "CWD" => "550 No such directory".into(),
            "PASV" => {
                let listener = TcpListener::bind("127.0.0.1:0").ok()?;
                let port = listener.local_addr().ok()?.port();
                passive = Some(listener);
                // An address behind a router: clients must not believe it.
                format!(
                    "227 Entering Passive Mode (10,9,8,7,{},{})",
                    port >> 8,
                    port & 255
                )
            }
            "MLST" if kind != FtpKind::PlainOld => match fs::metadata(&path) {
                Ok(metadata) => format!(
                    "250-Listing\r\n {}\r\n250 End",
                    mlsd_line(&metadata, argument)
                ),
                Err(_) => "550 No such file or directory".into(),
            },
            "MLSD" | "LIST" | "RETR" | "STOR" => {
                let listener = passive.take()?;
                let refused = match command.as_str() {
                    "RETR" => !path.is_file(),
                    "STOR" => !path.parent()?.is_dir(),
                    _ => false,
                };
                if refused {
                    say(&mut control, "550 No such file or directory")?;
                    continue;
                }
                say(&mut control, "150 here it comes")?;
                let (data, _) = listener.accept().ok()?;
                let mut data: Box<dyn Stream> = if protected {
                    secure(data, tls?)
                } else {
                    Box::new(data)
                };
                match command.as_str() {
                    "RETR" => data.write_all(&fs::read(&path).ok()?).ok()?,
                    "STOR" => {
                        let mut bytes = Vec::new();
                        // A client that vanished leaves half a file, as on real servers.
                        let complete = data.read_to_end(&mut bytes).is_ok();
                        fs::write(&path, bytes).ok()?;
                        if !complete {
                            return None;
                        }
                    }
                    _ => {
                        let mut lines = String::new();
                        for entry in fs::read_dir(under(root, &folder)).ok()?.flatten() {
                            let metadata = entry.metadata().ok()?;
                            let name = entry.file_name().to_string_lossy().into_owned();
                            lines.push_str(&if command == "MLSD" {
                                mlsd_line(&metadata, &name)
                            } else {
                                unix_line(&metadata, &name)
                            });
                            lines.push_str("\r\n");
                        }
                        data.write_all(lines.as_bytes()).ok()?;
                    }
                }
                data.flush().ok()?;
                drop(data);
                "226 done".into()
            }
            "RNFR" if path.exists() => {
                from = Some(path);
                "350 and to?".into()
            }
            "RNFR" => "550 No such file or directory".into(),
            "RNTO" => ok(fs::rename(from.take()?, path), "250 ok"),
            "DELE" => ok(fs::remove_file(path), "250 ok"),
            "RMD" => ok(fs::remove_dir(path), "250 ok"),
            "MKD" => match fs::create_dir(path) {
                Ok(()) => format!("257 \"{full}\" created"),
                Err(_) => "550 File exists".into(),
            },
            "QUIT" => {
                say(&mut control, "221 bye")?;
                return Some(());
            }
            _ => "502 not implemented".into(),
        };
        say(&mut control, &answer)?;
    }
    Some(())
}

/// Year, month, day, hour, minute, second in UTC.
fn moment(metadata: &fs::Metadata) -> (String, String) {
    let secs = metadata
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let stamp = super::engine::Stamp::at(secs, 0);
    (stamp.day, stamp.time)
}

fn mlsd_line(metadata: &fs::Metadata, name: &str) -> String {
    let (day, time) = moment(metadata);
    format!(
        "type={};size={};modify={}{}; {name}",
        if metadata.is_dir() { "dir" } else { "file" },
        metadata.len(),
        day.replace('-', ""),
        time.replace('.', "")
    )
}

fn unix_line(metadata: &fs::Metadata, name: &str) -> String {
    let (day, time) = moment(metadata);
    let month = day[5..7].parse::<usize>().unwrap();
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    format!(
        "{}rw-r--r-- 1 me me {} {} {} {} {name}",
        if metadata.is_dir() { "d" } else { "-" },
        metadata.len(),
        months[month - 1],
        &day[8..],
        time[..5].replace('.', ":")
    )
}

// ---- SFTP ---------------------------------------------------------------

/// Set to the path of an `sftp-server` program to test against OpenSSH.
pub(super) const REAL_SFTP_SERVER: &str = "DELTOS_SFTP_SERVER";

pub(super) struct SftpServer {
    pub server: Server,
    /// The key that may sign in, as an OpenSSH file.
    pub key: String,
    pub key_with_passphrase: String,
}

#[derive(Clone)]
struct SshSession {
    root: PathBuf,
    allowed: PublicKey,
    interactive_only: bool,
    channels: HashMap<
        russh::ChannelId,
        Arc<std::sync::Mutex<Option<russh::Channel<russh::server::Msg>>>>,
    >,
}

pub(super) const PASSPHRASE: &str = "only for tests";

pub(super) fn sftp(interactive_only: bool) -> SftpServer {
    let mut random = russh::keys::key::safe_rng();
    let mut new_key = || PrivateKey::random(&mut random, Algorithm::Ed25519).unwrap();
    let (host_key, user_key) = (new_key(), new_key());
    let text = |key: &PrivateKey| {
        key.to_openssh(russh::keys::ssh_key::LineEnding::LF)
            .unwrap()
            .to_string()
    };
    let locked = user_key
        .encrypt(&mut russh::keys::key::safe_rng(), PASSPHRASE)
        .unwrap();
    let root = tempfile::tempdir().unwrap();
    let session = SshSession {
        root: root.path().to_path_buf(),
        allowed: user_key.public_key().clone(),
        interactive_only,
        channels: HashMap::new(),
    };
    let fingerprint = host_key
        .public_key()
        .fingerprint(russh::keys::HashAlg::Sha256)
        .to_string();
    let mut config = russh::server::Config::default();
    config.auth_rejection_time = Duration::from_millis(10);
    config.keys = vec![host_key];
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = Arc::clone(&stop);
    listener.set_nonblocking(true).unwrap();
    tauri::async_runtime::spawn(async move {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        while let Ok((stream, _)) = listener.accept().await {
            if stopped.load(Ordering::SeqCst) {
                break;
            }
            let (config, session) = (Arc::clone(&config), session.clone());
            tauri::async_runtime::spawn(async move {
                if let Ok(running) = russh::server::run_stream(config, stream, session).await {
                    let _ = running.await;
                }
            });
        }
    });
    SftpServer {
        server: Server {
            root,
            port,
            patience: Arc::new(AtomicI64::new(-1)),
            stop,
            fingerprint,
        },
        key: text(&user_key),
        key_with_passphrase: text(&locked),
    }
}

impl russh::server::Handler for SshSession {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        given: &str,
    ) -> Result<russh::server::Auth, Self::Error> {
        Ok(
            if !self.interactive_only && user == USER && given == password() {
                russh::server::Auth::Accept
            } else {
                russh::server::Auth::reject()
            },
        )
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        user: &str,
        _submethods: &str,
        response: Option<russh::server::Response<'a>>,
    ) -> Result<russh::server::Auth, Self::Error> {
        use russh::server::Auth;
        if !self.interactive_only {
            return Ok(Auth::reject());
        }
        Ok(match response {
            None => Auth::Partial {
                name: "".into(),
                instructions: "".into(),
                prompts: vec![("Password: ".into(), false)].into(),
            },
            Some(mut answers) => {
                let right = answers
                    .next()
                    .is_some_and(|given| *given == *password().as_bytes());
                if right && user == USER {
                    Auth::Accept
                } else {
                    Auth::reject()
                }
            }
        })
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: russh::server::VerifiedPublicKey<'_>,
    ) -> Result<russh::server::Auth, Self::Error> {
        Ok(
            if user == USER && key.public_key.key_data() == self.allowed.key_data() {
                russh::server::Auth::Accept
            } else {
                russh::server::Auth::reject()
            },
        )
    }

    async fn channel_open_session(
        &mut self,
        channel: russh::Channel<russh::server::Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut russh::server::Session,
    ) -> Result<(), Self::Error> {
        self.channels
            .insert(channel.id(), Arc::new(std::sync::Mutex::new(Some(channel))));
        reply.accept().await;
        Ok(())
    }

    async fn subsystem_request(
        &mut self,
        id: russh::ChannelId,
        _name: &str,
        session: &mut russh::server::Session,
    ) -> Result<(), Self::Error> {
        let channel = self.channels[&id].lock().unwrap().take().unwrap();
        session.channel_success(id)?;
        if let Some(program) = std::env::var_os(REAL_SFTP_SERVER) {
            // OpenSSH's own server: it takes the path as it is, so tests name the whole path.
            let mut child = tokio::process::Command::new(program)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let mut pipe =
                tokio::io::join(child.stdout.take().unwrap(), child.stdin.take().unwrap());
            let mut stream = channel.into_stream();
            tokio::spawn(async move {
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut pipe).await;
                drop(child);
            });
            return Ok(());
        }
        let files = SftpFiles {
            root: self.root.clone(),
            open: HashMap::new(),
            listings: HashMap::new(),
            next: 0,
        };
        russh_sftp::server::run(channel.into_stream(), files).await;
        Ok(())
    }
}

struct SftpFiles {
    root: PathBuf,
    open: HashMap<Vec<u8>, fs::File>,
    listings: HashMap<Vec<u8>, Vec<SftpFile>>,
    next: u32,
}

impl SftpFiles {
    fn path(&self, path: &str) -> PathBuf {
        under(&self.root, path)
    }

    fn handle(&mut self) -> Vec<u8> {
        self.next += 1;
        self.next.to_string().into_bytes()
    }
}

fn done(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: "Ok".into(),
        language_tag: "en".into(),
    }
}

fn code(error: std::io::Error) -> StatusCode {
    match error.kind() {
        std::io::ErrorKind::NotFound => StatusCode::NoSuchFile,
        std::io::ErrorKind::PermissionDenied => StatusCode::PermissionDenied,
        _ => StatusCode::Failure,
    }
}

impl russh_sftp::server::Handler for SftpFiles {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _extensions: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        Ok(Version::new())
    }

    async fn open(
        &mut self,
        id: u32,
        path: SftpString,
        flags: OpenFlags,
        _attributes: FileAttributes,
    ) -> Result<Handle, Self::Error> {
        let write = flags.contains(OpenFlags::WRITE);
        let file = fs::OpenOptions::new()
            .read(true)
            .write(write)
            .create(write && flags.contains(OpenFlags::CREATE))
            .truncate(write && flags.contains(OpenFlags::TRUNCATE))
            .open(self.path(&path))
            .map_err(code)?;
        let handle = self.handle();
        self.open.insert(handle.clone(), file);
        Ok(Handle {
            id,
            handle: handle.into(),
        })
    }

    async fn close(&mut self, id: u32, handle: SftpHandle) -> Result<Status, Self::Error> {
        self.open.remove(handle.as_bytes());
        self.listings.remove(handle.as_bytes());
        Ok(done(id))
    }

    async fn read(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        len: u32,
    ) -> Result<Data, Self::Error> {
        let file = self
            .open
            .get_mut(handle.as_bytes())
            .ok_or(StatusCode::Failure)?;
        file.seek(SeekFrom::Start(offset)).map_err(code)?;
        let mut data = Vec::new();
        file.take(u64::from(len))
            .read_to_end(&mut data)
            .map_err(code)?;
        if data.is_empty() {
            return Err(StatusCode::Eof);
        }
        Ok(Data { id, data })
    }

    async fn write(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, Self::Error> {
        let file = self
            .open
            .get_mut(handle.as_bytes())
            .ok_or(StatusCode::Failure)?;
        file.seek(SeekFrom::Start(offset)).map_err(code)?;
        file.write_all(&data).map_err(code)?;
        Ok(done(id))
    }

    async fn lstat(&mut self, id: u32, path: SftpString) -> Result<Attrs, Self::Error> {
        let metadata = fs::symlink_metadata(self.path(&path)).map_err(code)?;
        Ok(Attrs {
            id,
            attrs: FileAttributes::from(&metadata),
        })
    }

    async fn stat(&mut self, id: u32, path: SftpString) -> Result<Attrs, Self::Error> {
        self.lstat(id, path).await
    }

    async fn fstat(&mut self, id: u32, handle: SftpHandle) -> Result<Attrs, Self::Error> {
        let file = self
            .open
            .get(handle.as_bytes())
            .ok_or(StatusCode::Failure)?;
        Ok(Attrs {
            id,
            attrs: FileAttributes::from(&file.metadata().map_err(code)?),
        })
    }

    async fn opendir(&mut self, id: u32, path: SftpString) -> Result<Handle, Self::Error> {
        let mut files = vec![];
        for entry in fs::read_dir(self.path(&path)).map_err(code)?.flatten() {
            files.push(SftpFile::new(
                entry.file_name().to_string_lossy().into_owned(),
                FileAttributes::from(&entry.metadata().map_err(code)?),
            ));
        }
        let handle = self.handle();
        self.listings.insert(handle.clone(), files);
        Ok(Handle {
            id,
            handle: handle.into(),
        })
    }

    async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, Self::Error> {
        let left = self
            .listings
            .get_mut(handle.as_bytes())
            .ok_or(StatusCode::Failure)?;
        if left.is_empty() {
            return Err(StatusCode::Eof);
        }
        let files = left.drain(..left.len().min(100)).collect();
        Ok(Name { id, files })
    }

    async fn remove(&mut self, id: u32, path: SftpString) -> Result<Status, Self::Error> {
        fs::remove_file(self.path(&path)).map_err(code)?;
        Ok(done(id))
    }

    async fn mkdir(
        &mut self,
        id: u32,
        path: SftpString,
        _attributes: FileAttributes,
    ) -> Result<Status, Self::Error> {
        fs::create_dir(self.path(&path)).map_err(code)?;
        Ok(done(id))
    }

    async fn rmdir(&mut self, id: u32, path: SftpString) -> Result<Status, Self::Error> {
        fs::remove_dir(self.path(&path)).map_err(code)?;
        Ok(done(id))
    }

    async fn realpath(&mut self, id: u32, _path: SftpString) -> Result<Name, Self::Error> {
        Ok(Name {
            id,
            files: vec![SftpFile::dummy("/")],
        })
    }

    async fn rename(
        &mut self,
        id: u32,
        from: SftpString,
        to: SftpString,
    ) -> Result<Status, Self::Error> {
        let to = self.path(&to);
        if to.exists() {
            return Err(StatusCode::Failure);
        }
        fs::rename(self.path(&from), to).map_err(code)?;
        Ok(done(id))
    }
}
