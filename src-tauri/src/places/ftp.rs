//! ./src-tauri/src/places/ftp.rs
//! FTP and FTPS. TLS is the default; without it the user must have agreed that
//! the password and the documents travel in the open.

use super::backend::{Backend, Entry, EntryKind, Meta, Upload, pump};
use super::path::{RelPath, check_server_folder, join_server};
use super::sftp::parse_host;
use super::vault::Secret;
use super::{Connection, PlaceError, Protection, Result, tls};
use std::io::Write;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};
use suppaftp::list::{File, ListParser};
use suppaftp::types::FileType;
use suppaftp::{FtpError, Mode, RustlsConnector, RustlsFtpStream, Status};

const CONNECT: Duration = Duration::from_secs(20);
const ANSWER: Duration = Duration::from_secs(60);

pub(crate) struct FtpBackend {
    connection: Connection,
    secret: Arc<Secret>,
    root: String,
    session: Option<Session>,
}

struct Session {
    ftp: RustlsFtpStream,
    /// Exact listings (`MLSD`). Without them times are only good to the minute.
    exact: bool,
}

fn failed(error: FtpError) -> PlaceError {
    match error {
        FtpError::UnexpectedResponse(response) => match response.status {
            Status::NotLoggedIn => PlaceError::SignIn,
            Status::ExceededStorage => PlaceError::Full,
            Status::BadFilename => PlaceError::Invalid("The name can't be used there.".into()),
            Status::FileUnavailable => {
                let text = String::from_utf8_lossy(&response.body).to_lowercase();
                if text.contains("permission") || text.contains("denied") {
                    PlaceError::Denied
                } else {
                    PlaceError::NotFound("The server has nothing at this address.".into())
                }
            }
            Status::BadCommand | Status::NotImplemented | Status::NotImplementedParameter => {
                PlaceError::Unsupported("the file operation".into())
            }
            _ => PlaceError::unreachable("it refused the request"),
        },
        FtpError::ConnectionError(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ) =>
        {
            PlaceError::unreachable("it did not answer in time")
        }
        _ => PlaceError::unreachable("the connection was interrupted"),
    }
}

fn dial(address: SocketAddr) -> std::io::Result<TcpStream> {
    let stream = TcpStream::connect_timeout(&address, CONNECT)?;
    stream.set_read_timeout(Some(ANSWER))?;
    stream.set_write_timeout(Some(ANSWER))?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

fn meta_of(file: &File) -> Meta {
    let secs = file
        .modified()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    Meta {
        size: file.size() as u64,
        token: format!("{}:{secs}", file.size()),
    }
}

fn entry_of(file: &File) -> Entry {
    Entry {
        name: file.name().to_owned(),
        kind: if file.is_symlink() {
            EntryKind::Other
        } else if file.is_directory() {
            EntryKind::Folder
        } else {
            EntryKind::File
        },
        meta: meta_of(file),
    }
}

impl FtpBackend {
    pub(crate) fn connect(
        connection: &Connection,
        secret: &Arc<Secret>,
        root: &str,
    ) -> Result<Self> {
        if connection.protection == Protection::None && !connection.allow_insecure {
            return Err(PlaceError::Insecure);
        }
        let mut backend = Self {
            connection: connection.clone(),
            secret: Arc::clone(secret),
            root: check_server_folder(root)?,
            session: None,
        };
        backend.reconnect()?;
        Ok(backend)
    }

    fn open(&self) -> Result<Session> {
        let protection = self.connection.protection;
        let default_port = if protection == Protection::EncryptedImplicit {
            990
        } else {
            21
        };
        let (host, port) = parse_host(&self.connection.address, "ftp", default_port)?;
        let nowhere = || PlaceError::unreachable("no connection to this address");
        let addresses = (host.as_str(), port)
            .to_socket_addrs()
            .map_err(|_| nowhere())?;
        let stream = addresses
            .into_iter()
            .find_map(|address| dial(address).ok())
            .ok_or_else(nowhere)?;
        let is_v6 = stream.peer_addr().is_ok_and(|address| address.is_ipv6());

        let trusted = self.connection.trusted.as_ref();
        let mut ftp = match protection {
            Protection::None => RustlsFtpStream::connect_with_stream(stream).map_err(failed)?,
            Protection::Encrypted | Protection::EncryptedImplicit => {
                let (config, refused) = tls::client_config(trusted)?;
                let connector = RustlsConnector::from(Arc::new(config));
                let secured = if protection == Protection::Encrypted {
                    RustlsFtpStream::connect_with_stream(stream)
                        .and_then(|plain| plain.into_secure(connector, &host))
                } else {
                    RustlsFtpStream::connect_secure_implicit_with_stream(stream, connector, &host)
                };
                // Never go on without encryption because the server has none.
                secured.map_err(|error| {
                    let shown = match failed(error) {
                        PlaceError::Unsupported(_) | PlaceError::SignIn => PlaceError::Unsupported(
                            "it offers no encrypted connection. Look for “FTPS” or “TLS” in its settings"
                                .into(),
                        ),
                        other => other,
                    };
                    refused.explain(trusted, shown)
                })?
            }
        };
        ftp =
            ftp.passive_stream_builder(|address| dial(address).map_err(FtpError::ConnectionError));
        // The data connection always goes to the server itself, whatever
        // address it announces.
        ftp.set_passive_nat_workaround(true);
        if is_v6 {
            ftp.set_mode(Mode::ExtendedPassive);
        }
        ftp.login(self.connection.user.as_str(), self.secret.password())
            .map_err(failed)?;
        if protection == Protection::EncryptedImplicit {
            // The client encrypts the data connections anyway. Some servers only
            // do when told; those that refuse to be told do so on their own.
            for command in ["PBSZ 0", "PROT P"] {
                let _ = ftp.custom_command(command, &[Status::CommandOk]);
            }
        }
        ftp.transfer_type(FileType::Binary).map_err(failed)?;
        let features = ftp.feat().unwrap_or_default();
        if features
            .keys()
            .any(|name| name.eq_ignore_ascii_case("UTF8"))
        {
            // Most servers use UTF-8 anyway and some refuse the command.
            let _ = ftp.opts("UTF8", Some("ON"));
        }
        let exact = features
            .keys()
            .any(|name| name.to_ascii_uppercase().starts_with("MLST"));
        Ok(Session { ftp, exact })
    }

    fn at(&self, path: &RelPath) -> String {
        join_server(&self.root, path)
    }

    /// Run one command. After a network error the connection's state is unknown,
    /// so it is not used again.
    fn run<T>(
        &mut self,
        work: impl FnOnce(&mut Session) -> std::result::Result<T, FtpError>,
    ) -> Result<T> {
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| PlaceError::unreachable("not connected"))?;
        let result = work(session).map_err(failed);
        if matches!(result, Err(PlaceError::Unreachable(_))) {
            self.session = None;
        }
        result
    }

    fn files(&mut self, folder: &str) -> Result<Vec<File>> {
        self.run(|session| {
            // Changing into the folder first avoids servers that read a name
            // with spaces or a leading dash as options of `LIST`.
            session.ftp.cwd(folder)?;
            let lines = if session.exact {
                session.ftp.mlsd(None)?
            } else {
                session.ftp.list(None)?
            };
            let exact = session.exact;
            lines
                .iter()
                .map(|line| line.trim_end_matches(['\r', '\n']))
                .filter(|line| !line.is_empty() && !(line.starts_with("total ") && !exact))
                .map(|line| {
                    if exact {
                        ListParser::parse_mlsd(line)
                    } else {
                        ListParser::parse_posix(line).or_else(|_| ListParser::parse_dos(line))
                    }
                    // A line left out would look like a deleted file.
                    .map_err(|_| FtpError::BadResponse)
                })
                .collect()
        })
    }
}

impl Backend for FtpBackend {
    fn home(&mut self) -> Result<String> {
        let home = self.run(|session| session.ftp.pwd())?;
        check_server_folder(&home).or_else(|_| Ok("/".into()))
    }

    fn set_root(&mut self, root: &str) {
        root.clone_into(&mut self.root);
    }

    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        let folder = self.at(folder);
        for file in self.files(&folder)? {
            // Servers name the folder itself and its parent as `.` and `..`, or
            // by their full path.
            if matches!(file.name(), "." | "..") || file.name().starts_with('/') {
                continue;
            }
            visit(entry_of(&file))?;
        }
        Ok(())
    }

    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        let target = self.at(path);
        let exact = self.session.as_ref().is_some_and(|session| session.exact);
        if exact {
            return match self.run(|session| session.ftp.mlst(Some(&target))) {
                Ok(line) => ListParser::parse_mlst(&line)
                    .map(|file| Some(meta_of(&file)))
                    .map_err(|_| PlaceError::unreachable("its answer could not be read")),
                Err(PlaceError::NotFound(_)) => Ok(None),
                Err(error) => Err(error),
            };
        }
        // Take it from the listing, so that both always give the same token.
        let folder = self.at(&path.parent());
        match self.files(&folder) {
            Ok(files) => Ok(files
                .iter()
                .find(|file| file.name() == path.name())
                .map(meta_of)),
            Err(PlaceError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let target = self.at(path);
        let mut stream = self.run(|session| session.ftp.retr_as_stream(&target))?;
        let copied = pump(
            &mut stream,
            out,
            |_| PlaceError::unreachable("the connection was interrupted"),
            super::local,
        );
        if copied.is_err() {
            // The rest of the file is still on its way; start afresh.
            self.session = None;
            return copied.map(|_| ());
        }
        self.run(|_| stream.finish()).map(|_| ())
    }

    fn write(&mut self, path: &RelPath, mut bytes: Upload, _len: u64) -> Result<()> {
        let target = self.at(path);
        let mut stream = self.run(|session| session.ftp.put_with_stream(&target))?;
        let lost = |_| PlaceError::unreachable("the connection was interrupted");
        // An empty write makes the TLS handshake happen even for an empty file,
        // and has the client close the connection the way uploads need it.
        let copied = stream
            .write(&[])
            .map_err(lost)
            .and_then(|_| pump(&mut bytes, &mut stream, super::local, lost));
        if copied.is_err() {
            self.session = None;
            return copied.map(|_| ());
        }
        self.run(|_| stream.finish()).map(|_| ())
    }

    fn mkdir(&mut self, path: &RelPath) -> Result<()> {
        let target = self.at(path);
        match self.run(|session| session.ftp.mkdir(&target)) {
            Ok(()) => Ok(()),
            Err(error @ PlaceError::Unreachable(_)) => Err(error),
            // It may exist already: then changing into it works.
            Err(error) => self
                .run(|session| session.ftp.cwd(&target))
                .map_err(|_| error),
        }
    }

    fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
        let (from, to) = (self.at(from), self.at(to));
        self.run(|session| session.ftp.rename(&from, &to))
    }

    fn remove_file(&mut self, path: &RelPath) -> Result<()> {
        let target = self.at(path);
        self.run(|session| session.ftp.rm(&target))
    }

    fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
        let target = self.at(path);
        self.run(|session| {
            // Some servers refuse to remove the folder they are in.
            session.ftp.cwd("/")?;
            session.ftp.rmdir(&target)
        })
    }

    fn reconnect(&mut self) -> Result<()> {
        self.session = None;
        self.session = Some(self.open()?);
        Ok(())
    }
}
