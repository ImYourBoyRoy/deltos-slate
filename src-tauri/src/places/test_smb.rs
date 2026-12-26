//! ./src-tauri/src/places/test_smb.rs
//! A small SMB2/3 server for the tests, on 127.0.0.1 and with a folder behind
//! it. It speaks just enough of the protocol for the `smb2` crate as client,
//! and answers the way Windows and Samba do. Messages, signing and encryption
//! come from that crate too; only the server's side of NTLM is written here.

use hmac::{Hmac, KeyInit, Mac};
use md4::{Digest, Md4};
use md5::Md5;
use smb2::auth::spnego;
use smb2::crypto::encryption::{Cipher, NonceGenerator, decrypt_message, encrypt_message};
use smb2::crypto::kdf::{DerivedKeys, PreauthHasher, derive_session_keys};
use smb2::crypto::signing::{
    SigningAlgorithm, algorithm_for_dialect, sign_message, verify_signature,
};
use smb2::msg::close::{CloseRequest, CloseResponse, SMB2_CLOSE_FLAG_POSTQUERY_ATTRIB};
use smb2::msg::create::{CreateAction, CreateDisposition, CreateRequest, CreateResponse};
use smb2::msg::directory_info::{DirectoryInfoEntry, pack_entries};
use smb2::msg::echo::EchoResponse;
use smb2::msg::flush::{FlushRequest, FlushResponse};
use smb2::msg::header::{ErrorResponse, Header};
use smb2::msg::ioctl::{
    FSCTL_DFS_GET_REFERRALS, FSCTL_VALIDATE_NEGOTIATE_INFO, IoctlRequest, IoctlResponse,
    ValidateNegotiateInfoResponse,
};
use smb2::msg::logoff::LogoffResponse;
use smb2::msg::negotiate::{
    CIPHER_AES_128_GCM, HASH_ALGORITHM_SHA512, NegotiateContext, NegotiateRequest,
    NegotiateResponse,
};
use smb2::msg::query_directory::{
    QueryDirectoryFlags, QueryDirectoryRequest, QueryDirectoryResponse,
};
use smb2::msg::query_info::{InfoType, QueryInfoRequest, QueryInfoResponse};
use smb2::msg::read::{ReadRequest, ReadResponse};
use smb2::msg::session_setup::{SessionFlags, SessionSetupRequest, SessionSetupResponse};
use smb2::msg::set_info::{SetInfoRequest, SetInfoResponse};
use smb2::msg::transform::{TRANSFORM_PROTOCOL_ID, TransformHeader};
use smb2::msg::tree_connect::{ShareType, TreeConnectRequest, TreeConnectResponse};
use smb2::msg::tree_disconnect::TreeDisconnectResponse;
use smb2::msg::write::{WriteRequest, WriteResponse};
use smb2::pack::{FileTime, Guid, Pack, ReadCursor, Unpack, WriteCursor};
use smb2::rpc::srvsvc::{STYPE_DISKTREE, STYPE_IPC, STYPE_SPECIAL};
use smb2::types::flags::{
    Capabilities, FileAccessMask, FileAttributes, HeaderFlags, SecurityMode, ShareCapabilities,
    ShareFlags,
};
use smb2::types::status::NtStatus;
use smb2::types::{Command, Dialect, FileId, OplockLevel, SessionId, TreeId};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, Metadata};
use std::hash::{BuildHasher, DefaultHasher, Hash, Hasher, RandomState};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

/// The disk shares. Both show the same folder.
pub const SHARES: [&str; 2] = ["docs", "media"];

const LARGEST_FRAME: usize = 4 << 20;
const CREDIT_WINDOW: u16 = 512;
const VOLUME_SERIAL: u32 = 0x5EED_CAFE;

const DIRECTORY_FILE: u32 = 0x0001;
const NON_DIRECTORY_FILE: u32 = 0x0040;
const DELETE_ON_CLOSE: u32 = 0x1000;

const WRITING: u32 = FileAccessMask::FILE_WRITE_DATA
    | FileAccessMask::FILE_APPEND_DATA
    | FileAccessMask::GENERIC_WRITE
    | FileAccessMask::GENERIC_ALL;

#[derive(Clone)]
pub struct Options {
    /// The one account. Its name is compared without case, as Windows does.
    pub user: String,
    pub password: String,
    /// Offers encryption (AES-128-GCM on 3.1.1, AES-128-CCM on 3.0 and 3.0.2).
    /// The client decides whether to use it.
    pub encryption: bool,
    /// Lets an empty user name in as anonymous, and `Guest` as a guest.
    pub anonymous: bool,
    pub dialect: Dialect,
}

impl Options {
    pub fn new(user: &str, password: &str) -> Self {
        Self {
            user: user.into(),
            password: password.into(),
            encryption: true,
            anonymous: false,
            dialect: Dialect::Smb3_1_1,
        }
    }
}

pub struct SmbServer {
    /// `127.0.0.1:port`
    pub address: String,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for SmbServer {
    /// Ends every connection and waits until no file is open any more.
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wakes the accept loop.
        let _ = TcpStream::connect(&self.address);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub fn start(root: PathBuf, options: Options) -> SmbServer {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = Arc::clone(&stop);
    let thread = std::thread::spawn(move || {
        std::thread::scope(|scope| {
            for stream in listener.incoming() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let _ = stream.set_nodelay(true);
                // How often a connection looks whether the server has stopped.
                let _ = stream.set_read_timeout(Some(Duration::from_millis(20)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
                let (root, options, stopped) = (&root, &options, &stopped);
                scope.spawn(move || Connection::new(root, options).serve(stream, stopped));
            }
        });
    });
    SmbServer {
        address,
        stop,
        thread: Some(thread),
    }
}

/// What a command answers: a status with a body, or an error without one.
type Answer = Result<(NtStatus, Box<dyn Pack>), NtStatus>;

fn done(body: impl Pack + 'static) -> Answer {
    Ok((NtStatus::SUCCESS, Box::new(body)))
}

fn parse<T: Unpack>(body: &[u8]) -> Result<T, NtStatus> {
    T::unpack(&mut ReadCursor::new(body)).map_err(|_| NtStatus::INVALID_PARAMETER)
}

fn status(error: std::io::Error) -> NtStatus {
    match error.kind() {
        ErrorKind::NotFound => NtStatus::OBJECT_NAME_NOT_FOUND,
        ErrorKind::AlreadyExists => NtStatus::OBJECT_NAME_COLLISION,
        ErrorKind::DirectoryNotEmpty => NtStatus::DIRECTORY_NOT_EMPTY,
        ErrorKind::PermissionDenied => NtStatus::ACCESS_DENIED,
        ErrorKind::InvalidFilename => NtStatus::OBJECT_NAME_INVALID,
        ErrorKind::StorageFull => NtStatus::DISK_FULL,
        _ => NtStatus::UNSUCCESSFUL,
    }
}

fn random() -> u64 {
    RandomState::new().build_hasher().finish()
}

struct Session {
    /// None for a guest: nothing is signed or encrypted then.
    keys: Option<DerivedKeys>,
    nonces: NonceGenerator,
}

struct Open {
    path: PathBuf,
    kind: Kind,
    tree: u32,
    delete: bool,
}

enum Kind {
    File(File),
    /// What is left to list, once the listing has begun.
    Folder(Option<VecDeque<DirectoryInfoEntry>>),
    /// The answer to the last request written to the pipe.
    Pipe(Vec<u8>),
}

impl Open {
    fn close(self) -> Result<(), NtStatus> {
        drop(self.kind);
        match self.delete {
            true if self.path.is_dir() => fs::remove_dir(&self.path).map_err(status),
            true => fs::remove_file(&self.path).map_err(status),
            false => Ok(()),
        }
    }
}

struct Connection<'a> {
    root: &'a Path,
    options: &'a Options,
    server: Guid,
    /// Credits the client holds.
    credits: u16,
    /// Hash of the negotiation, and of it plus the login that is under way.
    negotiated: PreauthHasher,
    login: PreauthHasher,
    challenge: Option<[u8; 8]>,
    session_id: u64,
    session: Option<Session>,
    logged_off: bool,
    trees: HashMap<u32, ShareType>,
    opens: HashMap<u64, Open>,
    last_id: u32,
    /// What related requests of a compound go on with: the tree, the file and
    /// the reason why there is no file.
    tree: u32,
    file: u64,
    failed: Option<NtStatus>,
}

impl<'a> Connection<'a> {
    fn new(root: &'a Path, options: &'a Options) -> Self {
        Self {
            root,
            options,
            server: Guid {
                data1: random() as u32,
                data4: random().to_le_bytes(),
                ..Guid::ZERO
            },
            credits: 1,
            negotiated: PreauthHasher::new(),
            login: PreauthHasher::new(),
            challenge: None,
            session_id: (random() >> 1) | 1,
            session: None,
            logged_off: false,
            trees: HashMap::new(),
            opens: HashMap::new(),
            last_id: 0,
            tree: 0,
            file: 0,
            failed: None,
        }
    }

    fn serve(mut self, mut stream: TcpStream, stopped: &AtomicBool) {
        while let Some(frame) = read_frame(&mut stream, stopped) {
            let Some(reply) = self.receive(&frame) else {
                break;
            };
            if !reply.is_empty() {
                let mut frame = (reply.len() as u32).to_be_bytes().to_vec();
                frame.extend(reply);
                if stream.write_all(&frame).is_err() {
                    break;
                }
            }
        }
        self.close_opens(None);
        let _ = stream.shutdown(Shutdown::Both);
    }

    /// Answers one frame. None ends the connection.
    fn receive(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        let reply = if frame.starts_with(&TRANSFORM_PROTOCOL_ID) {
            let cipher = self.cipher()?;
            let (header, sealed) = frame.split_at_checked(TransformHeader::SIZE)?;
            let key = &self.keys()?.encryption_key;
            let message = decrypt_message(header, sealed, key, cipher).ok()?;
            let reply = self.answer(&message, true)?;
            let session = self.session.as_mut()?;
            let nonce = session.nonces.next(cipher);
            let key = &session.keys.as_ref()?.decryption_key;
            let (mut header, sealed) =
                encrypt_message(&reply, key, cipher, &nonce, self.session_id).ok()?;
            header.extend(sealed);
            header
        } else {
            self.answer(frame, false)?
        };
        if std::mem::take(&mut self.logged_off) {
            self.close_opens(None);
            self.trees.clear();
            self.session = None;
        }
        Some(reply)
    }

    /// Answers a plain message, which can be a compound of several requests.
    fn answer(&mut self, message: &[u8], encrypted: bool) -> Option<Vec<u8>> {
        let mut replies = Vec::new();
        let mut rest = message;
        loop {
            let header = Header::unpack(&mut ReadCursor::new(rest)).ok()?;
            let last = header.next_command == 0;
            let length = if last {
                rest.len()
            } else {
                header.next_command as usize
            };
            let (request, following) = rest.split_at_checked(length)?;
            // A cancelled request has been answered long ago.
            if header.command != Command::Cancel {
                let body = request.get(Header::SIZE..)?;
                let answer = self.command(&header, request, body, encrypted);
                replies.extend(self.reply(&header, answer, last, encrypted));
            }
            if last {
                return Some(replies);
            }
            rest = following;
        }
    }

    fn reply(&mut self, request: &Header, answer: Answer, last: bool, encrypted: bool) -> Vec<u8> {
        let (status, body) = answer.unwrap_or_else(|status| {
            let body = ErrorResponse {
                error_context_count: 0,
                error_data: Vec::new(),
            };
            (status, Box::new(body))
        });
        self.credits = self.credits.saturating_sub(request.credit_charge.0.max(1));
        let granted = request.credits.clamp(1, CREDIT_WINDOW - self.credits);
        self.credits += granted;

        let mut header = Header::new_request(request.command);
        header.flags.set_response();
        if request.flags.is_related() {
            header.flags.set_related();
        }
        header.credit_charge = request.credit_charge;
        header.credits = granted;
        header.status = status;
        header.message_id = request.message_id;
        header.tree_id = Some(TreeId(self.tree));
        if request.command != Command::Negotiate {
            header.session_id = SessionId(self.session_id);
        }
        let signer = self.keys().filter(|_| !encrypted);
        if signer.is_some() {
            header.flags.set_signed();
        }

        let mut cursor = WriteCursor::new();
        header.pack(&mut cursor);
        body.pack(&mut cursor);
        if !last {
            cursor.align_to(8);
        }
        let mut reply = cursor.into_inner();
        if !last {
            let next = (reply.len() as u32).to_le_bytes();
            reply[20..24].copy_from_slice(&next);
        }
        if let Some(keys) = signer {
            let id = request.message_id.0;
            sign_message(&mut reply, &keys.signing_key, self.signing(), id, false).unwrap();
        }
        if request.command == Command::Negotiate {
            self.negotiated.update(&reply);
        } else if status == NtStatus::MORE_PROCESSING_REQUIRED {
            self.login.update(&reply);
        }
        reply
    }

    fn command(&mut self, header: &Header, request: &[u8], body: &[u8], encrypted: bool) -> Answer {
        match header.command {
            Command::Negotiate => return self.negotiate(request, body),
            Command::SessionSetup => return self.log_in(request, body),
            Command::Echo if self.session.is_none() => return done(EchoResponse),
            _ => {}
        }
        if self.session.is_none() {
            return Err(NtStatus::USER_SESSION_DELETED);
        }
        if let Some(keys) = self.keys().filter(|_| !encrypted) {
            let id = header.message_id.0;
            if !header.flags.contains(HeaderFlags::SIGNED)
                || verify_signature(request, &keys.signing_key, self.signing(), id, false).is_err()
            {
                return Err(NtStatus::ACCESS_DENIED);
            }
        }
        if header.flags.is_related() {
            if let Some(reason) = self.failed {
                return Err(reason);
            }
        } else {
            if header.session_id.0 != self.session_id {
                return Err(NtStatus::USER_SESSION_DELETED);
            }
            self.tree = header.tree_id.unwrap_or_default().0;
            self.failed = None;
        }
        match header.command {
            Command::Echo => return done(EchoResponse),
            Command::Logoff => {
                self.logged_off = true;
                return done(LogoffResponse);
            }
            Command::TreeConnect => return self.connect_tree(&parse(body)?),
            _ => {}
        }
        let share = *self
            .trees
            .get(&self.tree)
            .ok_or(NtStatus::NETWORK_NAME_DELETED)?;
        match header.command {
            Command::TreeDisconnect => {
                self.close_opens(Some(self.tree));
                self.trees.remove(&self.tree);
                done(TreeDisconnectResponse)
            }
            Command::Create => {
                let request = parse(body)?;
                let answer = match share {
                    ShareType::Pipe => self.open_pipe(&request),
                    _ => self.create(&request),
                };
                self.failed = answer.as_ref().err().copied();
                answer
            }
            Command::Close => self.close(&parse(body)?),
            Command::Read => self.read(&parse(body)?),
            Command::Write => self.write(&parse(body)?),
            Command::Flush => {
                let request: FlushRequest = parse(body)?;
                if let Kind::File(file) = &mut self.open(request.file_id)?.kind {
                    file.flush().map_err(status)?;
                }
                done(FlushResponse)
            }
            Command::QueryDirectory => self.list(&parse(body)?),
            Command::QueryInfo => self.query(&parse(body)?),
            Command::SetInfo => self.set(&parse(body)?),
            Command::Ioctl => self.control(&parse(body)?),
            _ => Err(NtStatus::NOT_SUPPORTED),
        }
    }

    // ---- Negotiation and login ------------------------------------------

    fn keys(&self) -> Option<&DerivedKeys> {
        self.session.as_ref()?.keys.as_ref()
    }

    fn signing(&self) -> SigningAlgorithm {
        algorithm_for_dialect(self.options.dialect, None)
    }

    fn cipher(&self) -> Option<Cipher> {
        match self.options.dialect {
            _ if !self.options.encryption => None,
            Dialect::Smb2_0_2 | Dialect::Smb2_1 => None,
            Dialect::Smb3_0 | Dialect::Smb3_0_2 => Some(Cipher::Aes128Ccm),
            Dialect::Smb3_1_1 => Some(Cipher::Aes128Gcm),
        }
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities(match self.options.dialect {
            Dialect::Smb2_0_2 => 0,
            Dialect::Smb3_0 | Dialect::Smb3_0_2 if self.options.encryption => {
                Capabilities::LARGE_MTU | Capabilities::ENCRYPTION
            }
            _ => Capabilities::LARGE_MTU,
        })
    }

    fn largest_transfer(&self) -> u32 {
        match self.options.dialect {
            Dialect::Smb2_0_2 => 1 << 16,
            _ => 1 << 20,
        }
    }

    fn negotiate(&mut self, request: &[u8], body: &[u8]) -> Answer {
        let offer: NegotiateRequest = parse(body)?;
        let dialect = self.options.dialect;
        if !offer.dialects.contains(&dialect) {
            return Err(NtStatus::NOT_SUPPORTED);
        }
        self.negotiated.update(request);
        // Only packed for 3.1.1. Without a word on signing, it is AES-CMAC.
        let mut negotiate_contexts = vec![NegotiateContext::PreauthIntegrity {
            hash_algorithms: vec![HASH_ALGORITHM_SHA512],
            salt: random().to_le_bytes().to_vec(),
        }];
        if self.options.encryption {
            negotiate_contexts.push(NegotiateContext::Encryption {
                ciphers: vec![CIPHER_AES_128_GCM],
            });
        }
        done(NegotiateResponse {
            security_mode: SecurityMode(SecurityMode::SIGNING_ENABLED),
            dialect_revision: dialect,
            server_guid: self.server,
            capabilities: self.capabilities(),
            max_transact_size: self.largest_transfer(),
            max_read_size: self.largest_transfer(),
            max_write_size: self.largest_transfer(),
            system_time: FileTime::from_system_time(SystemTime::now()).0,
            server_start_time: 0,
            security_buffer: spnego::wrap_neg_token_init(&[spnego::OID_NTLMSSP], &[]),
            negotiate_contexts,
        })
    }

    fn log_in(&mut self, request: &[u8], body: &[u8]) -> Answer {
        let setup: SessionSetupRequest = parse(body)?;
        if self.session.is_some() {
            return Err(NtStatus::REQUEST_NOT_ACCEPTED);
        }
        // The NTLM message can come as it is, or inside SPNEGO.
        let start = setup
            .security_buffer
            .windows(8)
            .position(|part| part == b"NTLMSSP\0")
            .ok_or(NtStatus::INVALID_PARAMETER)?;
        let message = &setup.security_buffer[start..];

        if message.get(8) == Some(&1) {
            self.login = self.negotiated.clone();
            self.login.update(request);
            let challenge = random().to_le_bytes();
            self.challenge = Some(challenge);
            let mut security_buffer = ntlm_challenge(challenge);
            if start > 0 {
                security_buffer = spnego::wrap_neg_token_resp(&security_buffer);
            }
            let response = SessionSetupResponse {
                session_flags: SessionFlags(0),
                security_buffer,
            };
            return Ok((NtStatus::MORE_PROCESSING_REQUIRED, Box::new(response)));
        }

        self.login.update(request);
        let challenge = self.challenge.take().ok_or(NtStatus::INVALID_PARAMETER)?;
        let user = ntlm_field(message, 36).map(text).unwrap_or_default();
        let (flags, keys) = if self.options.anonymous && user.is_empty() {
            (SessionFlags::IS_NULL, None)
        } else if self.options.anonymous && user.eq_ignore_ascii_case("guest") {
            (SessionFlags::IS_GUEST, None)
        } else {
            let key =
                ntlm_check(message, &challenge, self.options).ok_or(NtStatus::LOGON_FAILURE)?;
            (0, Some(self.derive(&key)))
        };
        self.session = Some(Session {
            keys,
            nonces: NonceGenerator::new(),
        });
        done(SessionSetupResponse {
            session_flags: SessionFlags(flags),
            security_buffer: Vec::new(),
        })
    }

    fn derive(&self, key: &[u8]) -> DerivedKeys {
        match self.options.dialect {
            Dialect::Smb2_0_2 | Dialect::Smb2_1 => DerivedKeys {
                signing_key: key.to_vec(),
                encryption_key: Vec::new(),
                decryption_key: Vec::new(),
            },
            dialect => derive_session_keys(key, dialect, Some(self.login.value()), self.cipher()),
        }
    }

    // ---- Shares ---------------------------------------------------------

    fn next_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    fn connect_tree(&mut self, request: &TreeConnectRequest) -> Answer {
        let name = request.path.rsplit('\\').next().unwrap_or_default();
        let share_type = if name.eq_ignore_ascii_case("IPC$") {
            ShareType::Pipe
        } else if SHARES.iter().any(|share| name.eq_ignore_ascii_case(share)) {
            ShareType::Disk
        } else {
            return Err(NtStatus::BAD_NETWORK_NAME);
        };
        self.tree = self.next_id();
        self.trees.insert(self.tree, share_type);
        done(TreeConnectResponse {
            share_type,
            share_flags: ShareFlags(0),
            capabilities: ShareCapabilities(0),
            maximal_access: 0x001F_01FF,
        })
    }

    fn control(&mut self, request: &IoctlRequest) -> Answer {
        match request.ctl_code {
            FSCTL_VALIDATE_NEGOTIATE_INFO => {
                let mut output = WriteCursor::new();
                ValidateNegotiateInfoResponse {
                    capabilities: self.capabilities(),
                    guid: self.server,
                    security_mode: SecurityMode(SecurityMode::SIGNING_ENABLED),
                    dialect: self.options.dialect.into(),
                }
                .pack(&mut output);
                done(IoctlResponse {
                    ctl_code: request.ctl_code,
                    file_id: request.file_id,
                    flags: 0,
                    output_data: output.into_inner(),
                })
            }
            FSCTL_DFS_GET_REFERRALS => Err(NtStatus::NOT_FOUND),
            _ => Err(NtStatus::INVALID_DEVICE_REQUEST),
        }
    }

    fn open_pipe(&mut self, request: &CreateRequest) -> Answer {
        if !request.name.eq_ignore_ascii_case("srvsvc") {
            return Err(NtStatus::OBJECT_NAME_NOT_FOUND);
        }
        let facts = DirectoryInfoEntry {
            file_attributes: FileAttributes::NORMAL,
            ..Default::default()
        };
        let kind = Kind::Pipe(Vec::new());
        self.opened(PathBuf::new(), kind, false, CreateAction::FileOpened, facts)
    }

    // ---- Files and folders ----------------------------------------------

    /// The path behind a name in the share. Names that Windows would bend, such
    /// as `..` or `a.`, are refused, and so are links: nothing leaves the root.
    fn path(&self, name: &str) -> Result<PathBuf, NtStatus> {
        let mut path = self.root.to_path_buf();
        if name.is_empty() {
            return Ok(path);
        }
        for (depth, part) in name.split('\\').enumerate() {
            let odd = |c: char| c < ' ' || "/:*?\"<>|".contains(c);
            if part.is_empty() || part.ends_with(['.', ' ']) || part.contains(odd) {
                return Err(NtStatus::OBJECT_NAME_INVALID);
            }
            if depth > 0 && !path.is_dir() {
                return Err(NtStatus::OBJECT_PATH_NOT_FOUND);
            }
            path.push(part);
            if path.is_symlink() {
                return Err(NtStatus::ACCESS_DENIED);
            }
        }
        Ok(path)
    }

    fn create(&mut self, request: &CreateRequest) -> Answer {
        use CreateDisposition::*;
        let path = self.path(&request.name)?;
        let option = |flag| request.create_options & flag != 0;
        let write = request.desired_access.0 & WRITING != 0;
        let found = fs::symlink_metadata(&path).ok();
        let folder = found
            .as_ref()
            .map_or(option(DIRECTORY_FILE), Metadata::is_dir);
        let replace = matches!(
            request.create_disposition,
            FileSupersede | FileOverwrite | FileOverwriteIf
        );
        match (&found, request.create_disposition) {
            (Some(_), FileCreate) => return Err(NtStatus::OBJECT_NAME_COLLISION),
            (None, FileOpen | FileOverwrite) => return Err(NtStatus::OBJECT_NAME_NOT_FOUND),
            _ if folder && (option(NON_DIRECTORY_FILE) || replace) => {
                return Err(NtStatus::FILE_IS_A_DIRECTORY);
            }
            _ if !folder && option(DIRECTORY_FILE) => return Err(NtStatus::NOT_A_DIRECTORY),
            _ => {}
        }
        let kind = if folder {
            if found.is_none() {
                fs::create_dir(&path).map_err(status)?;
            }
            Kind::Folder(None)
        } else {
            let new = found.is_none();
            let file = fs::OpenOptions::new()
                .read(true)
                .write(write || new || replace)
                .create_new(new)
                .truncate(replace)
                .open(&path);
            Kind::File(file.map_err(status)?)
        };
        let action = match (found, replace) {
            (None, _) => CreateAction::FileCreated,
            (Some(_), true) => CreateAction::FileOverwritten,
            (Some(_), false) => CreateAction::FileOpened,
        };
        let delete = option(DELETE_ON_CLOSE);
        if delete {
            self.may_delete(&path)?;
        }
        let facts = facts(&path)?;
        self.opened(path, kind, delete, action, facts)
    }

    fn opened(
        &mut self,
        path: PathBuf,
        kind: Kind,
        delete: bool,
        create_action: CreateAction,
        facts: DirectoryInfoEntry,
    ) -> Answer {
        self.file = self.next_id().into();
        let open = Open {
            path,
            kind,
            tree: self.tree,
            delete,
        };
        self.opens.insert(self.file, open);
        done(CreateResponse {
            oplock_level: OplockLevel::None,
            flags: 0,
            create_action,
            creation_time: facts.creation_time,
            last_access_time: facts.last_access_time,
            last_write_time: facts.last_write_time,
            change_time: facts.change_time,
            allocation_size: facts.allocation_size,
            end_of_file: facts.end_of_file,
            file_attributes: facts.file_attributes,
            file_id: FileId {
                persistent: self.file,
                volatile: self.file,
            },
            create_contexts: Vec::new(),
        })
    }

    /// The number of an open file, or of the last one in this compound.
    fn number(&self, id: FileId) -> u64 {
        if id == FileId::SENTINEL {
            self.file
        } else {
            id.volatile
        }
    }

    fn open(&mut self, id: FileId) -> Result<&mut Open, NtStatus> {
        let number = self.number(id);
        self.opens.get_mut(&number).ok_or(NtStatus::FILE_CLOSED)
    }

    fn close(&mut self, request: &CloseRequest) -> Answer {
        let number = self.number(request.file_id);
        let open = self.opens.remove(&number).ok_or(NtStatus::FILE_CLOSED)?;
        let flags = request.flags & SMB2_CLOSE_FLAG_POSTQUERY_ATTRIB;
        let facts = match flags {
            0 => DirectoryInfoEntry::default(),
            _ => facts(&open.path).unwrap_or_default(),
        };
        open.close()?;
        done(CloseResponse {
            flags,
            creation_time: facts.creation_time,
            last_access_time: facts.last_access_time,
            last_write_time: facts.last_write_time,
            change_time: facts.change_time,
            allocation_size: facts.allocation_size,
            end_of_file: facts.end_of_file,
            file_attributes: facts.file_attributes,
        })
    }

    /// Closes everything, or what was opened through one tree.
    fn close_opens(&mut self, tree: Option<u32>) {
        let chosen = |open: &Open| tree.is_none_or(|tree| tree == open.tree);
        for (_, open) in self.opens.extract_if(|_, open| chosen(open)) {
            let _ = open.close();
        }
    }

    fn read(&mut self, request: &ReadRequest) -> Answer {
        if request.length > self.largest_transfer() {
            return Err(NtStatus::INVALID_PARAMETER);
        }
        let mut data = Vec::new();
        match &mut self.open(request.file_id)?.kind {
            Kind::Folder(_) => return Err(NtStatus::INVALID_DEVICE_REQUEST),
            Kind::Pipe(answer) => data.append(answer),
            Kind::File(file) => {
                file.seek(SeekFrom::Start(request.offset))
                    .and_then(|_| file.take(request.length.into()).read_to_end(&mut data))
                    .map_err(status)?;
                if data.is_empty() && request.length > 0 {
                    return Err(NtStatus::END_OF_FILE);
                }
            }
        }
        done(ReadResponse {
            data_offset: 80,
            data_remaining: 0,
            flags: 0,
            data,
        })
    }

    fn write(&mut self, request: &WriteRequest) -> Answer {
        if request.data.len() > self.largest_transfer() as usize {
            return Err(NtStatus::INVALID_PARAMETER);
        }
        match &mut self.open(request.file_id)?.kind {
            Kind::Folder(_) => return Err(NtStatus::INVALID_DEVICE_REQUEST),
            Kind::Pipe(answer) => {
                *answer = rpc_answer(&request.data).ok_or(NtStatus::INVALID_PARAMETER)?;
            }
            Kind::File(file) => file
                .seek(SeekFrom::Start(request.offset))
                .and_then(|_| file.write_all(&request.data))
                .map_err(status)?,
        }
        done(WriteResponse {
            count: request.data.len() as u32,
            remaining: 0,
            write_channel_info_offset: 0,
            write_channel_info_length: 0,
        })
    }

    fn list(&mut self, request: &QueryDirectoryRequest) -> Answer {
        let open = self.open(request.file_id)?;
        let Kind::Folder(listing) = &mut open.kind else {
            return Err(NtStatus::INVALID_PARAMETER);
        };
        let flag = |flag| request.flags.0 & flag != 0;
        if flag(QueryDirectoryFlags::RESTART_SCANS | QueryDirectoryFlags::REOPEN) {
            *listing = None;
        }
        let first = listing.is_none();
        let left = match listing {
            Some(left) => left,
            None => listing.insert(entries(&open.path, &request.file_name)?),
        };

        let class = request.file_information_class;
        let room = request.output_buffer_length as usize;
        let most = if flag(QueryDirectoryFlags::RETURN_SINGLE_ENTRY) {
            1
        } else {
            left.len()
        };
        let (mut size, mut count) = (0_usize, 0);
        for entry in left.iter().take(most) {
            let entry = pack_entries(class, std::slice::from_ref(entry))
                .map_err(|_| NtStatus::INVALID_INFO_CLASS)?;
            size = size.next_multiple_of(8) + entry.len();
            if size > room {
                break;
            }
            count += 1;
        }
        if count == 0 {
            return Err(match (left.is_empty(), first) {
                (true, true) => NtStatus::NO_SUCH_FILE,
                (true, false) => NtStatus::NO_MORE_FILES,
                (false, _) => NtStatus::BUFFER_TOO_SMALL,
            });
        }
        let now: Vec<_> = left.drain(..count).collect();
        let output_buffer = pack_entries(class, &now).map_err(|_| NtStatus::INVALID_INFO_CLASS)?;
        done(QueryDirectoryResponse { output_buffer })
    }

    fn query(&mut self, request: &QueryInfoRequest) -> Answer {
        let root = self.root;
        let open = self.open(request.file_id)?;
        if matches!(open.kind, Kind::Pipe(_)) {
            return Err(NtStatus::INVALID_DEVICE_REQUEST);
        }
        let facts = facts(&open.path)?;
        let mut out = WriteCursor::new();
        match (request.info_type, request.file_info_class) {
            // FileBasicInformation
            (InfoType::File, 4) => {
                facts.creation_time.pack(&mut out);
                facts.last_access_time.pack(&mut out);
                facts.last_write_time.pack(&mut out);
                facts.change_time.pack(&mut out);
                out.write_u32_le(facts.file_attributes);
                out.write_u32_le(0);
            }
            // FileStandardInformation
            (InfoType::File, 5) => {
                out.write_u64_le(facts.allocation_size);
                out.write_u64_le(facts.end_of_file);
                out.write_u32_le(1); // Links
                out.write_u8(open.delete.into());
                out.write_u8(matches!(open.kind, Kind::Folder(_)).into());
                out.write_u16_le(0);
            }
            // FileInternalInformation
            (InfoType::File, 6) => out.write_u64_le(facts.file_id.unwrap_or_default()),
            // FileAttributeTagInformation
            (InfoType::File, 35) => {
                out.write_u32_le(facts.file_attributes);
                out.write_u32_le(0);
            }
            // FileNormalizedNameInformation
            (InfoType::File, 48) => {
                let inside = open.path.strip_prefix(root).unwrap_or(&open.path);
                let name = inside.to_string_lossy().replace('/', "\\");
                out.write_u32_le(name.encode_utf16().count() as u32 * 2);
                out.write_utf16_le(&name);
            }
            // FileFsVolumeInformation
            (InfoType::Filesystem, 1) => {
                let label = "Test";
                out.write_u64_le(0);
                out.write_u32_le(VOLUME_SERIAL);
                out.write_u32_le(label.len() as u32 * 2);
                out.write_u16_le(0);
                out.write_utf16_le(label);
            }
            // FileFsAttributeInformation: keeps the case of names, and Unicode
            (InfoType::Filesystem, 5) => {
                let name = "NTFS";
                out.write_u32_le(0x0000_0006);
                out.write_u32_le(255);
                out.write_u32_le(name.len() as u32 * 2);
                out.write_utf16_le(name);
            }
            // FileFsFullSizeInformation: made up, 1 TiB with half of it free
            (InfoType::Filesystem, 7) => {
                out.write_u64_le(1 << 28);
                out.write_u64_le(1 << 27);
                out.write_u64_le(1 << 27);
                out.write_u32_le(8);
                out.write_u32_le(512);
            }
            _ => return Err(NtStatus::INVALID_INFO_CLASS),
        }
        let output_buffer = out.into_inner();
        if output_buffer.len() > request.output_buffer_length as usize {
            return Err(NtStatus::BUFFER_TOO_SMALL);
        }
        done(QueryInfoResponse { output_buffer })
    }

    fn set(&mut self, request: &SetInfoRequest) -> Answer {
        let mut buffer = ReadCursor::new(&request.buffer);
        let bad = |_| NtStatus::INVALID_PARAMETER;
        let from = self.open(request.file_id)?.path.clone();
        match (request.info_type, request.file_info_class) {
            // FileRenameInformation
            (InfoType::File, 10) => {
                let replace = buffer.read_u8().map_err(bad)? != 0;
                buffer.skip(15).map_err(bad)?;
                let length = buffer.read_u32_le().map_err(bad)? as usize;
                let to = self.path(&buffer.read_utf16_le(length).map_err(bad)?)?;
                if from == self.root || to == self.root {
                    return Err(NtStatus::ACCESS_DENIED);
                }
                // A new spelling of the same name finds the file itself.
                let same = || fs::canonicalize(&to).ok() == fs::canonicalize(&from).ok();
                if to.exists() && !(replace && to.is_file()) && !same() {
                    return Err(NtStatus::OBJECT_NAME_COLLISION);
                }
                fs::rename(&from, &to).map_err(status)?;
                self.open(request.file_id)?.path = to;
            }
            // FileDispositionInformation
            (InfoType::File, 13) => {
                let delete = buffer.read_u8().map_err(bad)? != 0;
                if delete {
                    self.may_delete(&from)?;
                }
                self.open(request.file_id)?.delete = delete;
            }
            // FileEndOfFileInformation
            (InfoType::File, 20) => {
                let length = buffer.read_u64_le().map_err(bad)?;
                match &self.open(request.file_id)?.kind {
                    Kind::File(file) => file.set_len(length).map_err(status)?,
                    _ => return Err(NtStatus::INVALID_PARAMETER),
                }
            }
            _ => return Err(NtStatus::INVALID_INFO_CLASS),
        }
        done(SetInfoResponse)
    }

    fn may_delete(&self, path: &Path) -> Result<(), NtStatus> {
        if path == self.root {
            return Err(NtStatus::ACCESS_DENIED);
        }
        if path.is_dir() {
            return match fs::read_dir(path).map_err(status)?.next() {
                Some(_) => Err(NtStatus::DIRECTORY_NOT_EMPTY),
                None => Ok(()),
            };
        }
        match facts(path)?.file_attributes & FileAttributes::READONLY {
            0 => Ok(()),
            _ => Err(NtStatus::CANNOT_DELETE),
        }
    }
}

fn read_frame(stream: &mut TcpStream, stopped: &AtomicBool) -> Option<Vec<u8>> {
    let mut length = [0; 4];
    fill(stream, &mut length, stopped)?;
    let length = u32::from_be_bytes(length) as usize;
    if length > LARGEST_FRAME {
        return None;
    }
    let mut frame = vec![0; length];
    fill(stream, &mut frame, stopped)?;
    Some(frame)
}

/// Like `read_exact`, but gives up when the server stops.
fn fill(stream: &mut TcpStream, mut buffer: &mut [u8], stopped: &AtomicBool) -> Option<()> {
    while !buffer.is_empty() {
        match stream.read(buffer) {
            Ok(0) => return None,
            Ok(count) => buffer = &mut buffer[count..],
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
                ) =>
            {
                if stopped.load(Ordering::SeqCst) {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
    Some(())
}

fn facts(path: &Path) -> Result<DirectoryInfoEntry, NtStatus> {
    let metadata = fs::symlink_metadata(path).map_err(status)?;
    Ok(describe(String::new(), path, &metadata))
}

fn describe(file_name: String, path: &Path, metadata: &Metadata) -> DirectoryInfoEntry {
    let time = |time: std::io::Result<SystemTime>| {
        time.map(FileTime::from_system_time).unwrap_or_default()
    };
    let modified = time(metadata.modified());
    let folder = metadata.is_dir();
    let size = if folder { 0 } else { metadata.len() };
    // No real file number: it changes when the file is renamed.
    let mut id = DefaultHasher::new();
    (path, metadata.created().ok()).hash(&mut id);
    DirectoryInfoEntry {
        file_index: 0,
        creation_time: metadata.created().map_or(modified, |at| time(Ok(at))),
        last_access_time: time(metadata.accessed()),
        last_write_time: modified,
        change_time: modified,
        end_of_file: size,
        allocation_size: size.next_multiple_of(4096),
        file_attributes: match folder {
            true => FileAttributes::DIRECTORY,
            false if metadata.permissions().readonly() => {
                FileAttributes::ARCHIVE | FileAttributes::READONLY
            }
            false => FileAttributes::ARCHIVE,
        },
        ea_size: 0,
        file_id: Some(id.finish() | 1),
        file_name,
    }
}

/// What a folder holds, with `.` and `..` as real servers send them, or the
/// one entry with this name. Links are left out, since they can't be opened.
fn entries(folder: &Path, pattern: &str) -> Result<VecDeque<DirectoryInfoEntry>, NtStatus> {
    let mut found = VecDeque::new();
    let all = matches!(pattern, "" | "*");
    if all {
        for name in [".", ".."] {
            let mut entry = facts(folder)?;
            entry.file_name = name.into();
            found.push_back(entry);
        }
    }
    for entry in fs::read_dir(folder).map_err(status)? {
        let entry = entry.map_err(status)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(metadata) = entry.metadata() else {
            continue; // Gone in the meantime.
        };
        if !metadata.is_symlink() && (all || name.to_lowercase() == pattern.to_lowercase()) {
            found.push_back(describe(name, &entry.path(), &metadata));
        }
    }
    Ok(found)
}

// ---- NTLM (MS-NLMP) -------------------------------------------------------

fn wide(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn text(wide: &[u8]) -> String {
    let units: Vec<u16> = wide
        .as_chunks()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    String::from_utf16_lossy(&units)
}

/// The CHALLENGE_MESSAGE. It doesn't offer a key exchange, so the session key
/// follows from the password alone and RC4 isn't needed.
fn ntlm_challenge(challenge: [u8; 8]) -> Vec<u8> {
    const FLAGS: u32 = 0x0000_0001 // Unicode
        | 0x0000_0004 // Target name requested
        | 0x0000_0010 // Sign
        | 0x0000_0200 // NTLM
        | 0x0000_8000 // Always sign
        | 0x0008_0000 // Extended session security
        | 0x0080_0000 // Target info
        | 0x2000_0000; // 128 bits
    let mut target = Vec::new();
    // NetBIOS names of the domain and the computer, then the end.
    for (id, name) in [(2_u16, "TEST"), (1, "TEST"), (0, "")] {
        target.extend(id.to_le_bytes());
        target.extend((name.len() as u16 * 2).to_le_bytes());
        target.extend(wide(name));
    }
    let mut out = WriteCursor::new();
    out.write_bytes(b"NTLMSSP\0");
    out.write_u32_le(2);
    out.write_u32_le(0); // No target name
    out.write_u32_le(56);
    out.write_u32_le(FLAGS);
    out.write_bytes(&challenge);
    out.write_zeros(8);
    out.write_u16_le(target.len() as u16);
    out.write_u16_le(target.len() as u16);
    out.write_u32_le(56);
    out.write_zeros(8); // Version
    out.write_bytes(&target);
    out.into_inner()
}

/// A field of the AUTHENTICATE_MESSAGE, whose length and offset are at `at`.
fn ntlm_field(message: &[u8], at: usize) -> Option<&[u8]> {
    let mut cursor = ReadCursor::new(message.get(at..)?);
    let length = cursor.read_u16_le().ok()?.into();
    cursor.skip(2).ok()?;
    let offset = cursor.read_u32_le().ok()? as usize;
    message.get(offset..)?.get(..length)
}

/// Checks an NTLMv2 answer. Gives the session key when the password is right.
fn ntlm_check(message: &[u8], challenge: &[u8], options: &Options) -> Option<Vec<u8>> {
    let hmac = |key: &[u8], parts: [&[u8]; 2]| {
        let mut mac = Hmac::<Md5>::new_from_slice(key).unwrap();
        parts.iter().for_each(|part| mac.update(part));
        mac.finalize().into_bytes().to_vec()
    };
    let user = text(ntlm_field(message, 36)?).to_uppercase();
    if user != options.user.to_uppercase() {
        return None;
    }
    let (proof, blob) = ntlm_field(message, 20)?.split_at_checked(16)?;
    let password = Md4::digest(wide(&options.password));
    let secret = hmac(&password, [&wide(&user), ntlm_field(message, 28)?]);
    (hmac(&secret, [challenge, blob]) == proof).then(|| hmac(&secret, [proof, &[]]))
}

// ---- The list of shares (MS-RPCE, MS-SRVS) ----------------------------------

/// Answers a BIND, or any request with the list of shares.
fn rpc_answer(request: &[u8]) -> Option<Vec<u8>> {
    const BIND: u8 = 11;
    const REQUEST: u8 = 0;
    const NET_SHARE_ENUM_ALL: [u8; 2] = [15, 0];
    let call = request.get(12..16)?;
    let (kind, body) = match *request.get(2)? {
        BIND => (12, bind_answer(request.get(52..72)?)),
        REQUEST if request.get(22..24)? == NET_SHARE_ENUM_ALL => (2, share_list()),
        _ => return None,
    };
    let mut out = WriteCursor::new();
    out.write_bytes(&[5, 0, kind, 3]); // Version 5.0, first and last fragment
    out.write_bytes(&[0x10, 0, 0, 0]); // Little-endian
    out.write_u16_le(16 + body.len() as u16);
    out.write_u16_le(0);
    out.write_bytes(call);
    out.write_bytes(&body);
    Some(out.into_inner())
}

/// Accepts the one transfer syntax the client offers.
fn bind_answer(syntax: &[u8]) -> Vec<u8> {
    let pipe = b"\\pipe\\srvsvc\0";
    let mut out = WriteCursor::new();
    out.write_u16_le(4280);
    out.write_u16_le(4280);
    out.write_u32_le(1);
    out.write_u16_le(pipe.len() as u16);
    out.write_bytes(pipe);
    out.align_to(4);
    out.write_u32_le(1); // One result
    out.write_u32_le(0); // Accepted
    out.write_bytes(syntax);
    out.into_inner()
}

/// The answer to NetShareEnumAll at level 1.
fn share_list() -> Vec<u8> {
    let mut shares = SHARES.map(|name| (name, STYPE_DISKTREE)).to_vec();
    shares.push(("IPC$", STYPE_IPC | STYPE_SPECIAL));
    let count = shares.len() as u32;
    let mut out = WriteCursor::new();
    out.write_u32_le(count * 32); // Size hint, with context 0 after it
    out.write_u32_le(0);
    // Level, union, pointer, count, pointer, count. Pointers only mustn't be 0.
    for value in [1, 1, 1, count, 2, count] {
        out.write_u32_le(value);
    }
    for (index, (_, kind)) in (0..).zip(&shares) {
        out.write_u32_le(10 + index);
        out.write_u32_le(*kind);
        out.write_u32_le(100 + index);
    }
    for (name, _) in shares {
        for text in [name, ""] {
            let length = text.len() as u32 + 1;
            for value in [length, 0, length] {
                out.write_u32_le(value);
            }
            out.write_utf16_le(text);
            out.write_u16_le(0);
            out.align_to(4);
        }
    }
    out.write_u32_le(count);
    out.write_u32_le(0); // No resume handle
    out.write_u32_le(0); // Success
    out.into_inner()
}
