//! ./src-tauri/src/places/sftp.rs
//! SFTP, over `russh` (no OpenSSL, no system `ssh`).
//!
//! The server's host key is checked before the password or key is used: its
//! SHA-256 fingerprint must be the one the user accepted.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload};
use super::path::{RelPath, check_server_folder, join_server};
use super::vault::Secret;
use super::{Connection, IdentityKind, PlaceError, Result, Untrusted};
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate, decode_secret_key};
use russh_sftp::client::SftpSession;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::protocol::{FileAttributes, StatusCode};
use std::future::Future;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const CONNECT: Duration = Duration::from_secs(20);
const ANSWER_SECS: u64 = 60;
const CHUNK: usize = 256 * 1024;

pub(crate) struct SftpBackend {
    connection: Connection,
    secret: Arc<Secret>,
    root: String,
    session: Option<Session>,
}

struct Session {
    sftp: SftpSession,
    /// Dropping it closes the connection.
    _ssh: client::Handle<HostKeyCheck>,
}

struct HostKeyCheck {
    trusted: Option<String>,
    refused: Arc<Mutex<Option<String>>>,
}

impl client::Handler for HostKeyCheck {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        presented: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fingerprint = match presented {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.fingerprint(HashAlg::Sha256),
            PublicKeyOrCertificate::Certificate(certificate) => {
                certificate.public_key().fingerprint(HashAlg::Sha256)
            }
        }
        .to_string();
        if self.trusted.as_deref() == Some(fingerprint.as_str()) {
            return Ok(true);
        }
        *self.refused.lock().unwrap_or_else(PoisonError::into_inner) = Some(fingerprint);
        Ok(false)
    }
}

/// `host[:port]`, for SFTP and FTP.
pub(crate) fn parse_host(raw: &str, scheme: &str, default_port: u16) -> Result<(String, u16)> {
    let wrong = || {
        PlaceError::Invalid(
            "Enter only the server's name or address, for example nas.local. You choose the folder in a later step."
                .into(),
        )
    };
    let raw = raw.trim();
    let bare = raw
        .strip_prefix(&format!("{scheme}://"))
        .unwrap_or(raw)
        .trim_end_matches('/');
    if bare.is_empty() || bare.contains(['/', '@', '?', '#', '\\', ' ']) {
        return Err(wrong());
    }
    // `http` only so that the parser treats the host by the usual rules.
    let url = url::Url::parse(&format!("http://{bare}")).map_err(|_| wrong())?;
    let host = url
        .host_str()
        .ok_or_else(wrong)?
        .trim_matches(['[', ']'])
        .to_owned();
    // The parser leaves out a port that is the scheme's default.
    let port = if bare.ends_with(":80") {
        80
    } else {
        url.port().unwrap_or(default_port)
    };
    Ok((host, port))
}

fn failed(error: SftpError) -> PlaceError {
    match error {
        SftpError::Status(status) => match status.status_code {
            StatusCode::NoSuchFile => {
                PlaceError::NotFound("The server has nothing at this address.".into())
            }
            StatusCode::PermissionDenied => PlaceError::Denied,
            StatusCode::OpUnsupported => PlaceError::Unsupported("the file operation".into()),
            StatusCode::NoConnection | StatusCode::ConnectionLost => {
                PlaceError::unreachable("the connection was interrupted")
            }
            _ => {
                let text = status.error_message.to_lowercase();
                if text.contains("space") || text.contains("quota") {
                    PlaceError::Full
                } else {
                    PlaceError::Invalid("The server refused this file operation.".into())
                }
            }
        },
        SftpError::Timeout => PlaceError::unreachable("it did not answer in time"),
        _ => PlaceError::unreachable("the connection was interrupted"),
    }
}

fn interrupted(_: std::io::Error) -> PlaceError {
    PlaceError::unreachable("the connection was interrupted")
}

/// Transfers report a refused write as an I/O error with the server's words.
fn write_failed(error: std::io::Error) -> PlaceError {
    let text = error.to_string().to_lowercase();
    if text.contains("space") || text.contains("quota") {
        PlaceError::Full
    } else if text.contains("permission") {
        PlaceError::Denied
    } else {
        interrupted(error)
    }
}

fn meta_of(attributes: &FileAttributes) -> Meta {
    let size = attributes.size.unwrap_or_default();
    Meta {
        size,
        token: format!("{size}:{}", attributes.mtime.unwrap_or_default()),
    }
}

fn block_on<T>(work: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(work)
}

impl SftpBackend {
    pub(crate) fn connect(
        connection: &Connection,
        secret: &Arc<Secret>,
        root: &str,
    ) -> Result<Self> {
        let mut backend = Self {
            connection: connection.clone(),
            secret: Arc::clone(secret),
            root: check_server_folder(root)?,
            session: None,
        };
        backend.reconnect()?;
        Ok(backend)
    }

    async fn open(&self) -> Result<Session> {
        let (host, port) = parse_host(&self.connection.address, "sftp", 22)?;
        let mut config = client::Config::default();
        config.keepalive_interval = Some(Duration::from_secs(20));
        config.keepalive_max = 3;
        config.nodelay = true;
        let config = Arc::new(config);
        let refused = Arc::new(Mutex::new(None));
        let check = HostKeyCheck {
            trusted: self.connection.trusted.clone(),
            refused: Arc::clone(&refused),
        };
        let connected = tokio::time::timeout(
            CONNECT,
            client::connect(config, (host.as_str(), port), check),
        )
        .await;
        let shown = refused
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(fingerprint) = shown {
            return Err(PlaceError::Untrusted(Box::new(Untrusted {
                kind: IdentityKind::SshHostKey,
                fingerprint,
                previous: self.connection.trusted.clone(),
            })));
        }
        let mut ssh = match connected {
            Err(_) => return Err(PlaceError::unreachable("it did not answer in time")),
            Ok(Err(russh::Error::NoCommonAlgo { .. })) => {
                return Err(PlaceError::Unsupported(
                    "it only offers outdated encryption".into(),
                ));
            }
            Ok(Err(russh::Error::IO(_))) => {
                return Err(PlaceError::unreachable("no connection to this address"));
            }
            Ok(Err(_)) => {
                return Err(PlaceError::unreachable(
                    "it did not answer like an SFTP server",
                ));
            }
            Ok(Ok(ssh)) => ssh,
        };
        tokio::time::timeout(CONNECT, self.sign_in(&mut ssh))
            .await
            .map_err(|_| PlaceError::unreachable("it did not answer in time"))??;
        let no_sftp = || PlaceError::Unsupported("SFTP is switched off for this account".into());
        let channel = ssh.channel_open_session().await.map_err(|_| no_sftp())?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|_| no_sftp())?;
        let settings = russh_sftp::client::Config {
            request_timeout_secs: ANSWER_SECS,
            ..Default::default()
        };
        let sftp = SftpSession::new_with_config(channel.into_stream(), settings)
            .await
            .map_err(|_| no_sftp())?;
        Ok(Session { sftp, _ssh: ssh })
    }

    async fn sign_in(&self, ssh: &mut client::Handle<HostKeyCheck>) -> Result<()> {
        let user = self.connection.user.as_str();
        let broken = |_: russh::Error| PlaceError::unreachable("signing in was interrupted");
        if let Some(text) = self.secret.private_key() {
            let key = parse_key(text, self.secret.passphrase())?;
            let hash = if key.algorithm().is_rsa() {
                ssh.best_supported_rsa_hash()
                    .await
                    .map_err(broken)?
                    .flatten()
                    // Never the SHA-1 signatures `None` would mean.
                    .or(Some(HashAlg::Sha256))
            } else {
                None
            };
            let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash);
            return match ssh
                .authenticate_publickey(user, key)
                .await
                .map_err(broken)?
            {
                AuthResult::Success => Ok(()),
                AuthResult::Failure { .. } => Err(PlaceError::SignIn),
            };
        }
        let password = self.secret.password();
        if ssh
            .authenticate_password(user, password)
            .await
            .map_err(broken)?
            .success()
        {
            return Ok(());
        }
        // Some servers only take the password as the answer to a question.
        let mut answer = ssh
            .authenticate_keyboard_interactive_start(user, None::<String>)
            .await
            .map_err(broken)?;
        for _ in 0..4 {
            match answer {
                KeyboardInteractiveAuthResponse::Success => return Ok(()),
                KeyboardInteractiveAuthResponse::Failure { .. } => break,
                KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                    // Only the one hidden question can be the password.
                    if prompts.len() > 1 || prompts.iter().any(|prompt| prompt.echo) {
                        break;
                    }
                    let replies = prompts.iter().map(|_| password.to_owned()).collect();
                    answer = ssh
                        .authenticate_keyboard_interactive_respond(replies)
                        .await
                        .map_err(broken)?;
                }
            }
        }
        Err(PlaceError::SignIn)
    }

    fn at(&self, path: &RelPath) -> String {
        join_server(&self.root, path)
    }

    fn sftp(&self) -> Result<&SftpSession> {
        self.session
            .as_ref()
            .map(|session| &session.sftp)
            .ok_or_else(|| PlaceError::unreachable("not connected"))
    }
}

/// OpenSSH, PEM and PuTTY keys.
pub(crate) fn parse_key(text: &str, passphrase: Option<&str>) -> Result<russh::keys::PrivateKey> {
    decode_secret_key(text, passphrase).map_err(|error| {
        let message = match (error, passphrase) {
            (russh::keys::Error::KeyIsEncrypted, None) => {
                "This key is protected with a passphrase. Enter it too."
            }
            (_, Some(_)) => "The key could not be opened. Check the passphrase.",
            _ => "This is not a private key that can be used here.",
        };
        PlaceError::Invalid(message.into())
    })
}

impl Backend for SftpBackend {
    fn home(&mut self) -> Result<String> {
        let sftp = self.sftp()?;
        let home = block_on(sftp.canonicalize(".")).map_err(failed)?;
        check_server_folder(&home).or_else(|_| Ok("/".into()))
    }

    fn set_root(&mut self, root: &str) {
        root.clone_into(&mut self.root);
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        let entries = block_on(self.sftp()?.read_dir(self.at(folder))).map_err(failed)?;
        for entry in entries {
            let name = entry.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let metadata = entry.metadata();
            if metadata.permissions.is_none() {
                // Guessing could make files look deleted.
                return Err(PlaceError::Unsupported(
                    "it does not tell files and folders apart".into(),
                ));
            }
            let kind = if metadata.is_symlink() {
                EntryKind::Other
            } else if metadata.is_dir() {
                EntryKind::Folder
            } else if metadata.file_type().is_file() {
                EntryKind::File
            } else {
                EntryKind::Other
            };
            visit(Entry {
                name,
                kind,
                meta: meta_of(&metadata),
            })?;
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        match block_on(self.sftp()?.symlink_metadata(self.at(path))).map_err(failed) {
            Ok(attributes) => Ok(Some(meta_of(&attributes))),
            Err(PlaceError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let mut file = block_on(self.sftp()?.open(self.at(path))).map_err(failed)?;
        let mut buffer = vec![0u8; CHUNK];
        loop {
            let count = block_on(file.read(&mut buffer)).map_err(interrupted)?;
            if count == 0 {
                break;
            }
            out.write_all(&buffer[..count]).map_err(super::local)?;
        }
        // Closing only frees the handle; the bytes are already here.
        let _ = block_on(file.close());
        Ok(())
    }

    fn write(&mut self, path: &RelPath, mut bytes: Upload, _len: u64) -> Result<()> {
        let mut file = block_on(self.sftp()?.create(self.at(path))).map_err(failed)?;
        let mut buffer = vec![0u8; CHUNK];
        loop {
            let count = bytes.read(&mut buffer).map_err(super::local)?;
            if count == 0 {
                break;
            }
            block_on(file.write_all(&buffer[..count])).map_err(write_failed)?;
        }
        block_on(async {
            file.flush().await?;
            file.close().await
        })
        .map_err(write_failed)
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        let target = self.at(path);
        let sftp = self.sftp()?;
        // "Exists" has no code of its own in this protocol, so look.
        match block_on(sftp.create_dir(target.clone())).map_err(failed) {
            Ok(()) => Ok(()),
            Err(error @ PlaceError::Unreachable(_)) => Err(error),
            Err(error) => match block_on(sftp.metadata(target)) {
                Ok(metadata) if metadata.is_dir() => Ok(()),
                _ => Err(error),
            },
        }
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        block_on(self.sftp()?.rename(self.at(from), self.at(to))).map_err(failed)
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        block_on(self.sftp()?.remove_file(self.at(path))).map_err(failed)
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        block_on(self.sftp()?.remove_dir(self.at(path))).map_err(failed)
    }

    fn reconnect(&mut self) -> Result<()> {
        self.session = None;
        self.session = Some(block_on(self.open())?);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_are_read_with_or_without_scheme_and_port() {
        let host = |raw: &str| parse_host(raw, "sftp", 22);
        assert_eq!(host("nas.local").unwrap(), ("nas.local".into(), 22));
        assert_eq!(host("sftp://NAS:2222/").unwrap(), ("nas".into(), 2222));
        assert_eq!(host("[::1]:2022").unwrap(), ("::1".into(), 2022));
        assert_eq!(host("10.0.0.2:80").unwrap(), ("10.0.0.2".into(), 80));
        for bad in ["", "me:pw@nas", "nas/share", "a b", "nas:99999"] {
            assert!(host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_wrong_key_is_explained_without_repeating_it() {
        let error = parse_key("top secret text", None).unwrap_err().to_string();
        assert!(error.contains("not a private key") && !error.contains("top secret"));
    }
}
