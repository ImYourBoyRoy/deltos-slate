//! ./src-tauri/src/places/background.rs
//! Backups while the app is closed. Android wakes the app without its window
//! (`src-tauri/mobile-android/BackupWorker.kt`) and calls in here: which places
//! are due, and run this one. Passwords come from the Kotlin side, which alone
//! can open the Keystore.

use super::engine::{Answer, Outcome, Summary};
use super::run::{self, Site, Slot};
use super::scan::newest_change;
use super::vault::Secret;
use super::{Kind, Mode, Place, Result};
use super::{backend::now_secs, schedule::waits_for_user};
use serde::Serialize;

/// Look at the place at least this often, even when nothing changed here.
const AT_LEAST_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Due {
    id: String,
    has_secret: bool,
    /// The account to ask Google for a token of.
    google: Option<String>,
    wifi_only: bool,
}

/// A backup without new documents has nothing to do. Syncing always has to
/// look, because the change may be on another device.
fn is_due(place: &Place, last: Option<&Summary>, changed_ms: u64, now_ms: u64) -> bool {
    if !place.auto || last.is_some_and(|last| waits_for_user(&last.outcome)) {
        return false;
    }
    let Some(last) = last else { return true };
    place.mode == Mode::Sync
        || last.outcome != Outcome::Done
        || last.succeeded_at.is_none_or(|at| {
            // A change during the run may have been missed: compare with its
            // start, which is not known, so allow for a long one.
            changed_ms + 10 * 60 * 1000 > at || now_ms.saturating_sub(at) > AT_LEAST_MS
        })
}

pub(super) fn due(site: &Site) -> Result<Vec<Due>> {
    let mut found = Vec::new();
    for (place, result) in site.manifest()?.places()? {
        let last: Option<Summary> = result.and_then(|json| serde_json::from_str(&json).ok());
        let changed = newest_change(&site.source(&place.source));
        if is_due(&place, last.as_ref(), changed, now_secs() * 1000) {
            found.push(Due {
                has_secret: place.has_secret,
                google: (place.connection.kind == Kind::GoogleDrive)
                    .then(|| place.connection.user.clone()),
                wifi_only: place.wifi_only,
                id: place.id,
            });
        }
    }
    Ok(found)
}

/// Run one place now. `false` when it makes sense to try again soon.
pub(super) fn run_place(site: Site, id: &str, secret: Option<Secret>) -> bool {
    let Some(slot) = Slot::take(site, id) else {
        return true;
    };
    run::started(id);
    match run::finish(&slot, Answer::Ask, secret) {
        Outcome::Failed { needs_user, .. } => needs_user,
        Outcome::Stopped => false,
        Outcome::Done | Outcome::Decision(_) => true,
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use jni::objects::{JClass, JString};
    use jni::sys::jboolean;
    use jni::{Env, EnvUnowned};
    use std::path::PathBuf;
    use tauri_plugin_log::log;

    fn guarded<'local, T: Default>(
        mut env: EnvUnowned<'local>,
        work: impl FnOnce(&mut Env<'local>) -> jni::errors::Result<T>,
    ) -> T {
        env.with_env(work)
            .resolve::<jni::errors::LogErrorAndDefault>()
    }

    /// A list of [`Due`] as JSON.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_deltos_slate_BackupNative_due<'local>(
        env: EnvUnowned<'local>,
        _: JClass<'local>,
        data: JString<'local>,
    ) -> JString<'local> {
        guarded(env, |env| {
            let data = PathBuf::from(data.try_to_string(env)?);
            let found = due(&Site::at(data)).unwrap_or_else(|error| {
                log::warn!("places could not be read: {error}");
                Vec::new()
            });
            env.new_string(serde_json::to_string(&found).unwrap_or_else(|_| "[]".into()))
        })
    }

    /// `secret` is what the vault holds for the place; `token` is Google's.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_deltos_slate_BackupNative_run<'local>(
        env: EnvUnowned<'local>,
        _: JClass<'local>,
        data: JString<'local>,
        id: JString<'local>,
        secret: JString<'local>,
        token: JString<'local>,
    ) -> jboolean {
        guarded(env, |env| {
            let data = PathBuf::from(data.try_to_string(env)?);
            let id = id.try_to_string(env)?;
            let secret = if !token.is_null() {
                Some(Secret::with_access(token.try_to_string(env)?))
            } else if !secret.is_null() {
                STANDARD
                    .decode(zeroize::Zeroizing::new(secret.try_to_string(env)?).as_bytes())
                    .ok()
                    .map(zeroize::Zeroizing::new)
                    .and_then(|bytes| super::super::vault::decode(&bytes))
            } else {
                None
            };
            Ok(run_place(Site::at(data), &id, secret))
        })
    }

    /// Android wants its time back. What was copied so far stays copied.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_deltos_slate_BackupNative_stop<'local>(
        env: EnvUnowned<'local>,
        _: JClass<'local>,
        id: JString<'local>,
    ) {
        guarded(env, |env| {
            run::pause(&id.try_to_string(env)?);
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Connection, Protection, Source};
    use super::*;

    const HOUR: u64 = 60 * 60 * 1000;

    fn place(mode: Mode) -> Place {
        Place {
            id: "p".into(),
            name: "P".into(),
            connection: Connection {
                kind: Kind::Folder,
                address: String::new(),
                user: String::new(),
                protection: Protection::None,
                allow_insecure: false,
                trusted: None,
            },
            folder: String::new(),
            mode,
            source: Source::Library,
            has_secret: false,
            auto: true,
            wifi_only: false,
        }
    }

    #[test]
    fn a_backup_runs_after_changes_and_once_a_day() {
        let now = 1000 * HOUR;
        let done = Summary {
            outcome: Outcome::Done,
            succeeded_at: Some(now - 2 * HOUR),
            ..Summary::default()
        };
        let backup = place(Mode::Backup);
        assert!(is_due(&backup, None, 0, now));
        assert!(!is_due(&backup, Some(&done), now - 5 * HOUR, now));
        assert!(is_due(&backup, Some(&done), now - HOUR, now));
        assert!(is_due(&backup, Some(&done), 0, now + 23 * HOUR));
        assert!(is_due(&place(Mode::Sync), Some(&done), 0, now));
        let failed = |needs_user| Summary {
            outcome: Outcome::Failed {
                message: String::new(),
                needs_user,
                identity: false,
            },
            ..done.clone()
        };
        assert!(is_due(&backup, Some(&failed(false)), 0, now));
        // A refused password is not tried again and again.
        assert!(!is_due(&backup, Some(&failed(true)), now, now));
        let off = Place {
            auto: false,
            ..backup
        };
        assert!(!is_due(&off, None, now, now));
    }

    /// The whole way without Tauri, as Android starts it.
    #[test]
    fn runs_without_the_app() {
        let (data, there) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let site = Site::at(data.path().to_path_buf());
        let library = site.source(&Source::Library);
        std::fs::create_dir_all(&library).unwrap();
        std::fs::write(library.join("note.md"), "text").unwrap();
        let mut backup = place(Mode::Backup);
        backup.id = uuid::Uuid::new_v4().to_string();
        backup.folder = there.path().to_string_lossy().into_owned();
        site.manifest().unwrap().save_place(&backup).unwrap();
        assert_eq!(due(&site).unwrap().len(), 1);
        assert!(run_place(site.clone(), &backup.id, None));
        let copied = std::fs::read_to_string(there.path().join("note.md")).unwrap();
        assert_eq!(copied, "text");
        let last = run::last_result(&site.manifest().unwrap(), &backup.id).unwrap();
        assert_eq!(last.unwrap().outcome, Outcome::Done);
    }
}
