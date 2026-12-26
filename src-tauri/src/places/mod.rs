//! ./src-tauri/src/places/mod.rs
//! "Places": storage the user owns, to which their documents are backed up or
//! with which they are kept in sync. There is no server of ours in between.
//!
//! - [`backend`]: the small storage interface, with one file per kind
//!   ([`folder`], [`webdav`], [`sftp`], [`ftp`], [`smb`], [`gdrive`], and
//!   iCloud through [`folder`]).
//! - [`engine`]: decides and copies. Its rule is that text is never lost: every
//!   replaced or deleted copy is moved aside first, on both sides.
//! - [`manifest`]: SQLite record of what both sides looked like after the last
//!   run. It is what tells "deleted here" from "new there".
//! - [`vault`]: passwords and keys, in the system's password store only.
//! - [`run`]: one run, with or without the app's window; [`schedule`] starts
//!   them while the app is open, [`background`] when the phone wakes it up.
//! - [`commands`]: IPC. [`google`]: signing in to Google.
//!
//! Names from a server are untrusted: they become a [`path::RelPath`] or are
//! skipped.

pub(crate) mod backend;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) mod background;
pub(crate) mod commands;
pub(crate) mod engine;
pub(crate) mod folder;
pub(crate) mod ftp;
pub(crate) mod gdrive;
pub(crate) mod google;
pub(crate) mod host;
#[cfg(target_os = "ios")]
pub(crate) mod icloud;
pub(crate) mod manifest;
pub(crate) mod path;
pub(crate) mod references;
pub(crate) mod run;
pub(crate) mod scan;
pub(crate) mod schedule;
pub(crate) mod sftp;
pub(crate) mod smb;
#[cfg(test)]
mod test_drive;
#[cfg(test)]
mod test_servers;
#[cfg(test)]
#[allow(dead_code)]
mod test_smb;
#[cfg(test)]
mod tests;
pub(crate) mod tls;
pub(crate) mod vault;
pub(crate) mod webdav;

use crate::store::CommandError;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub(crate) use commands::start;
#[cfg(target_os = "android")]
pub(crate) use vault::{init, init_google};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Folder,
    Webdav,
    Sftp,
    Ftp,
    /// Windows shares and Samba.
    Smb,
    GoogleDrive,
    /// The app's own folder in iCloud Drive; on Apple's devices only.
    Icloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Protection {
    /// FTP upgraded to TLS on the normal port.
    #[default]
    Encrypted,
    /// TLS from the first byte, usually on port 990.
    EncryptedImplicit,
    None,
}

/// How to reach a place. Holds no secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub kind: Kind,
    /// `host[:port]`, a web address for WebDAV, or empty for a folder.
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub user: String,
    /// FTP only.
    #[serde(default)]
    pub protection: Protection,
    /// The user read that password and documents travel unprotected.
    #[serde(default)]
    pub allow_insecure: bool,
    /// Fingerprint the user accepted: an SSH host key, or one exact certificate.
    #[serde(default)]
    pub trusted: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Backup,
    Sync,
}

/// The documents on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type", content = "path")]
pub enum Source {
    /// The phone's "My documents".
    Library,
    Folder(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub name: String,
    pub connection: Connection,
    /// Folder at the place: a server path, or a local path for [`Kind::Folder`].
    pub folder: String,
    pub mode: Mode,
    pub source: Source,
    /// Whether a password or key was saved for it.
    #[serde(default)]
    pub has_secret: bool,
    pub auto: bool,
    #[serde(default)]
    pub wifi_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IdentityKind {
    SshHostKey,
    Certificate,
}

/// A server whose identity the user has to look at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Untrusted {
    pub kind: IdentityKind,
    pub fingerprint: String,
    /// What was accepted before. Set means the identity changed.
    pub previous: Option<String>,
}

/// Why something at a place failed, in words the user can act on. Never carries
/// a password, a key or an address with one in it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PlaceError {
    #[error("Stopped.")]
    Cancelled,
    /// Worth another attempt.
    #[error("{0}")]
    Unreachable(String),
    #[error("The user name or password was not accepted.")]
    SignIn,
    #[error("The saved password can't be read any more. Choose “Change” and enter it again.")]
    SecretMissing,
    #[error("{0}")]
    NotFound(String),
    #[error("You don't have permission to do that there.")]
    Denied,
    #[error("There is no space left at the place.")]
    Full,
    #[error("The file is too large.")]
    TooLarge,
    #[error("The server doesn't support this: {0}")]
    Unsupported(String),
    #[error("{}", untrusted_message(.0))]
    Untrusted(Box<Untrusted>),
    #[error(
        "This connection is not protected: the password and your documents could be read on the way."
    )]
    Insecure,
    #[error("{0}")]
    Invalid(String),
    /// Something on this device.
    #[error("{0}")]
    Local(String),
    #[error("It changed while it was being copied. It will be copied next time.")]
    ChangedMeanwhile,
}

fn untrusted_message(server: &Untrusted) -> &'static str {
    match (server.kind, server.previous.is_some()) {
        (IdentityKind::SshHostKey, true) => {
            "The server's identity has changed, so nothing was sent. Someone may be pretending to be your server, or it was set up again. Only accept the new identity if you know why it changed."
        }
        (IdentityKind::Certificate, true) => {
            "The server's certificate has changed, so nothing was sent. Someone may be pretending to be your server, or its certificate was renewed. Only accept the new one if you know why it changed."
        }
        (IdentityKind::SshHostKey, false) => "Check the server's identity before connecting.",
        (IdentityKind::Certificate, false) => {
            "The server's certificate could not be verified, so nothing was sent."
        }
    }
}

impl PlaceError {
    pub(crate) fn unreachable(detail: impl std::fmt::Display) -> Self {
        Self::Unreachable(format!("The server could not be reached ({detail})."))
    }

    /// Problems of this kind end a run; others concern a single file.
    pub(crate) fn ends_run(&self) -> bool {
        matches!(
            self,
            Self::Cancelled
                | Self::Unreachable(_)
                | Self::SignIn
                | Self::SecretMissing
                | Self::Full
                | Self::Untrusted(_)
                | Self::Insecure
        )
    }

    /// Nothing gets better without the user, so do not keep trying on our own.
    /// Repeating a refused password would get some servers to block the device.
    pub(crate) fn needs_user(&self) -> bool {
        matches!(
            self,
            Self::SignIn | Self::SecretMissing | Self::Untrusted(_) | Self::Insecure
        )
    }
}

pub(crate) type Result<T> = std::result::Result<T, PlaceError>;

impl From<PlaceError> for CommandError {
    fn from(error: PlaceError) -> Self {
        let text = error.to_string();
        match error {
            PlaceError::Unreachable(_)
            | PlaceError::SignIn
            | PlaceError::Untrusted(_)
            | PlaceError::Insecure => Self::Network(text),
            PlaceError::Local(_) => Self::Io(text),
            PlaceError::TooLarge => Self::TooLarge(text),
            _ => Self::Invalid(text),
        }
    }
}

/// An error of this device's own storage.
pub(crate) fn local(error: impl Into<std::io::Error>) -> PlaceError {
    let error = error.into();
    if error.kind() == std::io::ErrorKind::StorageFull {
        return PlaceError::Local("There is no space left on this device.".into());
    }
    PlaceError::Local(format!("A file on this device could not be used: {error}"))
}
