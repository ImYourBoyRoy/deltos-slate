//! ./src-tauri/src/places/smb.rs
//! Windows shares and Samba (SMB 2 and 3), spoken directly: a phone cannot
//! mount a share the way a computer does.
//!
//! The first part of a place's folder is the share; the top level lists the
//! shares. The password itself never travels (NTLMv2). Whether the documents
//! are encrypted on the way is up to the server, so encryption is demanded
//! first, and going without needs the user's consent.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload};
use super::path::{RelPath, check_server_folder, join_server};
use super::sftp::parse_host;
use super::vault::Secret;
use super::{Connection, PlaceError, Result};
use smb2::{ClientConfig, ErrorKind, SmbClient, Tree};
use std::future::Future;
use std::io::{Read, Write};
use std::sync::Arc;
use std::time::Duration;

const CONNECT: Duration = Duration::from_secs(20);
const CHUNK: usize = 256 * 1024;
const PORT: u16 = 445;

pub(crate) struct SmbBackend {
    connection: Connection,
    secret: Arc<Secret>,
    root: String,
    client: Option<SmbClient>,
    /// The share in use and its name.
    tree: Option<(String, Tree)>,
}

fn block_on<T>(work: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(work)
}

/// `nas.local`, `smb://nas.local`, `\\nas.local`.
pub(crate) fn parse_address(raw: &str) -> Result<(String, u16)> {
    parse_host(raw.trim().trim_start_matches('\\'), "smb", PORT)
}

/// `HOME\me` names the domain too.
fn account(user: &str) -> (&str, &str) {
    user.split_once('\\').unwrap_or(("", user))
}

fn failed(error: smb2::Error) -> PlaceError {
    match error.kind() {
        ErrorKind::NotFound => {
            PlaceError::NotFound("The server has nothing at this address.".into())
        }
        ErrorKind::AccessDenied => PlaceError::Denied,
        ErrorKind::DiskFull => PlaceError::Full,
        ErrorKind::TooLarge => PlaceError::TooLarge,
        ErrorKind::SharingViolation => {
            PlaceError::Invalid("The file is in use at the place.".into())
        }
        ErrorKind::InvalidName => {
            PlaceError::Invalid("The server does not accept this name.".into())
        }
        ErrorKind::AuthRequired | ErrorKind::GuestSessionRefused | ErrorKind::SigningRequired => {
            PlaceError::SignIn
        }
        ErrorKind::HostLookupFailed => {
            PlaceError::unreachable("no server with this name was found")
        }
        ErrorKind::TimedOut => PlaceError::unreachable("it did not answer in time"),
        ErrorKind::SignatureInvalid | ErrorKind::NegotiateValidationFailed => {
            PlaceError::unreachable("its answers were changed on the way or it is misconfigured")
        }
        ErrorKind::Unsupported => PlaceError::Unsupported("the file operation".into()),
        ErrorKind::AlreadyExists
        | ErrorKind::IsADirectory
        | ErrorKind::NotADirectory
        | ErrorKind::DfsReferral
        | ErrorKind::DfsTargetUnreachable
        | ErrorKind::DfsTargetNotAllowed => {
            PlaceError::Invalid("The server refused this file operation.".into())
        }
        _ if matches!(error, smb2::Error::Auth { .. }) => PlaceError::SignIn,
        ErrorKind::Other => PlaceError::Invalid("The server refused this file operation.".into()),
        _ => PlaceError::unreachable("the connection was interrupted"),
    }
}

fn cannot_encrypt(error: &smb2::Error) -> bool {
    matches!(
        error,
        smb2::Error::EncryptionRequired | smb2::Error::EncryptionUnavailable { .. }
    )
}

fn meta_of(size: u64, modified: smb2::pack::FileTime) -> Meta {
    Meta {
        size,
        token: format!("{size}:{}", modified.0),
    }
}

impl SmbBackend {
    pub(crate) fn connect(
        connection: &Connection,
        secret: &Arc<Secret>,
        root: &str,
    ) -> Result<Self> {
        let mut backend = Self {
            connection: connection.clone(),
            secret: Arc::clone(secret),
            root: check_server_folder(root)?,
            client: None,
            tree: None,
        };
        backend.reconnect()?;
        Ok(backend)
    }

    fn config(&self, require_encryption: bool) -> Result<ClientConfig> {
        let (host, port) = parse_address(&self.connection.address)?;
        let host = if host.contains(':') {
            format!("[{host}]")
        } else {
            host
        };
        let (domain, user) = account(&self.connection.user);
        Ok(ClientConfig {
            addr: format!("{host}:{port}"),
            timeout: CONNECT,
            username: user.to_owned(),
            password: self.secret.password().to_owned(),
            domain: domain.to_owned(),
            // Text is small, and compressing before encrypting can tell on it.
            compression: false,
            // Never sign in to another server because this one says so.
            dfs_enabled: false,
            require_encryption,
            ..ClientConfig::default()
        })
    }

    fn sign_in(&self) -> Result<SmbClient> {
        match block_on(SmbClient::connect(self.config(true)?)) {
            Ok(client) => Ok(client),
            Err(error) if cannot_encrypt(&error) => {
                if !self.connection.allow_insecure {
                    return Err(PlaceError::Insecure);
                }
                block_on(SmbClient::connect(self.config(false)?)).map_err(failed)
            }
            Err(error) => Err(failed(error)),
        }
    }

    /// The share, and the path inside it.
    fn split(&self, path: &RelPath) -> (String, String) {
        let whole = join_server(&self.root, path);
        let whole = whole.trim_start_matches('/');
        let (share, inside) = whole.split_once('/').unwrap_or((whole, ""));
        (share.to_owned(), inside.to_owned())
    }

    /// The open share for `path`, and the path inside it.
    fn open(&mut self, path: &RelPath) -> Result<(&mut SmbClient, &mut Tree, String)> {
        let (share, inside) = self.split(path);
        if share.is_empty() {
            return Err(PlaceError::Invalid(
                "Choose one of the shares first.".into(),
            ));
        }
        let client = self
            .client
            .as_mut()
            .ok_or_else(|| PlaceError::unreachable("not connected"))?;
        if self.tree.as_ref().is_none_or(|(name, _)| *name != share) {
            if let Some((_, old)) = self.tree.take() {
                let _ = block_on(client.disconnect_share(&old));
            }
            let tree =
                block_on(client.connect_share(&share)).map_err(|error| match failed(error) {
                    PlaceError::NotFound(_) => {
                        PlaceError::NotFound(format!("The server has no share called “{share}”."))
                    }
                    other => other,
                })?;
            self.tree = Some((share, tree));
        }
        let (_, tree) = self
            .tree
            .as_mut()
            .ok_or_else(|| PlaceError::unreachable("not connected"))?;
        Ok((client, tree, inside))
    }
}

impl Backend for SmbBackend {
    fn home(&mut self) -> Result<String> {
        Ok("/".into())
    }

    fn set_root(&mut self, root: &str) {
        root.clone_into(&mut self.root);
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        if self.split(folder).0.is_empty() {
            let client = self
                .client
                .as_mut()
                .ok_or_else(|| PlaceError::unreachable("not connected"))?;
            for share in block_on(client.list_shares()).map_err(failed)? {
                visit(Entry {
                    name: share.name,
                    kind: EntryKind::Folder,
                    meta: Meta::default(),
                })?;
            }
            return Ok(());
        }
        let (client, tree, inside) = self.open(folder)?;
        let entries = block_on(client.list_directory(tree, &inside)).map_err(failed)?;
        for entry in entries {
            if entry.name == "." || entry.name == ".." {
                continue;
            }
            let kind = if entry.is_link() {
                EntryKind::Other
            } else if entry.is_directory {
                EntryKind::Folder
            } else {
                EntryKind::File
            };
            visit(Entry {
                kind,
                meta: meta_of(entry.size, entry.modified),
                name: entry.name,
            })?;
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        let (client, tree, inside) = self.open(path)?;
        match block_on(client.stat(tree, &inside)) {
            Ok(info) => Ok(Some(meta_of(info.size, info.modified))),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(failed(error)),
        }
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let (client, tree, inside) = self.open(path)?;
        let mut download = block_on(client.download(tree, &inside)).map_err(failed)?;
        while let Some(chunk) = block_on(download.next_chunk()) {
            out.write_all(&chunk.map_err(failed)?)
                .map_err(super::local)?;
        }
        Ok(())
    }

    fn write(&mut self, path: &RelPath, mut bytes: Upload, _len: u64) -> Result<()> {
        let (client, tree, inside) = self.open(path)?;
        let mut writer =
            block_on(client.create_file_writer_exclusive(tree, &inside)).map_err(failed)?;
        let mut buffer = vec![0u8; CHUNK];
        loop {
            let count = match bytes.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) => {
                    // Closes the file, so that it can be removed.
                    let _ = block_on(writer.abort());
                    return Err(super::local(error));
                }
            };
            block_on(writer.write_chunk(&buffer[..count])).map_err(failed)?;
        }
        block_on(writer.finish()).map(|_| ()).map_err(failed)
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        let (client, tree, inside) = self.open(path)?;
        if inside.is_empty() {
            return Err(PlaceError::Invalid(
                "New shares are made in the settings of the server. Open one, then create a folder in it."
                    .into(),
            ));
        }
        match block_on(client.create_directory(tree, &inside)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                let info = block_on(client.stat(tree, &inside)).map_err(failed)?;
                if info.is_directory {
                    Ok(())
                } else {
                    Err(failed(error))
                }
            }
            Err(error) => Err(failed(error)),
        }
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        let target = self.split(to).1;
        let (client, tree, inside) = self.open(from)?;
        block_on(client.rename(tree, &inside, &target)).map_err(failed)
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        let (client, tree, inside) = self.open(path)?;
        block_on(client.delete_file(tree, &inside)).map_err(failed)
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        let (client, tree, inside) = self.open(path)?;
        block_on(client.delete_directory(tree, &inside)).map_err(failed)
    }

    fn reconnect(&mut self) -> Result<()> {
        self.tree = None;
        self.client = None;
        self.client = Some(self.sign_in()?);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_people_type_are_understood() {
        for raw in [
            "nas.local",
            "smb://nas.local",
            r"\\NAS.local",
            "nas.local:445",
        ] {
            assert_eq!(
                parse_address(raw).unwrap(),
                ("nas.local".into(), 445),
                "{raw}"
            );
        }
        // Tailscale names and numbers.
        assert_eq!(
            parse_address("100.101.102.103").unwrap().0,
            "100.101.102.103"
        );
        assert!(parse_address(r"\\nas\share").is_err());
        assert_eq!(account(r"HOME\me"), ("HOME", "me"));
        assert_eq!(account("me"), ("", "me"));
    }
}
