//! ./src-tauri/src/places/run.rs
//! One run of a place: from the app's window, from the timer, or in the
//! background on a phone, when there is no window and Tauri was never started.
//! That is why nothing here needs an `AppHandle`; one is used if it is there.

use super::backend::{Remote, connect, now_secs};
use super::commands::{Places, hold};
use super::engine::{self, Answer, Job, Outcome, Phase, Progress, Summary};
use super::host::{AppHost, BackgroundHost, Host};
use super::manifest::Manifest;
use super::vault::Secret;
use super::{Place, PlaceError, Result, Source};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_log::log;

struct Running {
    cancel: Arc<AtomicBool>,
    /// Stopped by the phone, not by the person.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    paused: Arc<AtomicBool>,
    progress: Progress,
}

/// One run at a time per place, whoever started it.
static RUNNING: LazyLock<Mutex<HashMap<String, Running>>> = LazyLock::new(Mutex::default);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(super) fn app_started(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

pub(super) fn is_running(id: &str) -> bool {
    hold(&RUNNING).contains_key(id)
}

pub(super) fn progress(id: &str) -> Option<Progress> {
    hold(&RUNNING).get(id).map(|running| running.progress)
}

pub(super) fn stop(id: &str) {
    if let Some(running) = hold(&RUNNING).get(id) {
        running.cancel.store(true, Ordering::Relaxed);
    }
}

/// The phone wants its time back. It is not a result: the next run goes on.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(super) fn pause(id: &str) {
    if let Some(running) = hold(&RUNNING).get(id) {
        running.paused.store(true, Ordering::Relaxed);
        running.cancel.store(true, Ordering::Relaxed);
    }
}

/// Where the app keeps its data and the phone's own documents.
#[derive(Clone)]
pub(super) struct Site {
    data: PathBuf,
    library: PathBuf,
}

impl Site {
    pub(super) fn of(app: &AppHandle) -> Result<Self> {
        let local = |error: &dyn std::fmt::Display| PlaceError::Local(error.to_string());
        Ok(Self {
            data: app.path().app_data_dir().map_err(|error| local(&error))?,
            library: crate::mobile_library::library_root(app).map_err(|error| local(&error))?,
        })
    }

    /// Without Tauri: Android hands us the app's data folder.
    #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
    pub(super) fn at(data: PathBuf) -> Self {
        Self {
            library: data.join(crate::mobile_library::FOLDER),
            data,
        }
    }

    pub(super) fn manifest(&self) -> Result<Manifest> {
        Manifest::open(&self.data.join("places").join("places.db"))
    }

    pub(super) fn source(&self, source: &Source) -> PathBuf {
        match source {
            Source::Library => self.library.clone(),
            Source::Folder(path) => path.clone(),
        }
    }

    fn host(&self) -> Box<dyn Host> {
        match APP.get() {
            Some(app) => Box::new(AppHost(app.clone())),
            None => Box::new(BackgroundHost {
                data: self.data.clone(),
                app: || APP.get().cloned(),
            }),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent<'a> {
    id: &'a str,
    #[serde(flatten)]
    progress: Progress,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangedEvent<'a> {
    id: &'a str,
}

/// Tell the window, if there is one.
pub(super) fn emit(event: &str, payload: impl Serialize + Clone) {
    if let Some(app) = APP.get()
        && let Err(error) = app.emit(event, payload)
    {
        log::warn!("emit {event} failed: {error}");
    }
}

pub(super) fn changed(id: &str) {
    emit("place-changed", ChangedEvent { id });
}

/// Frees the place even when the run panics.
pub(super) struct Slot {
    site: Site,
    pub(super) id: String,
    cancel: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
}

impl Slot {
    /// `None` when the place is busy: one run at a time.
    pub(super) fn take(site: Site, id: &str) -> Option<Self> {
        let mut running = hold(&RUNNING);
        if running.contains_key(id) {
            return None;
        }
        let (cancel, paused) = (Arc::<AtomicBool>::default(), Arc::<AtomicBool>::default());
        running.insert(
            id.to_owned(),
            Running {
                cancel: Arc::clone(&cancel),
                paused: Arc::clone(&paused),
                progress: Progress {
                    phase: Phase::Looking,
                    done: 0,
                    total: 0,
                },
            },
        );
        Some(Self {
            site,
            id: id.to_owned(),
            cancel,
            paused,
        })
    }

    pub(super) fn reporter(&self) -> impl FnMut(Progress) + use<> {
        let id = self.id.clone();
        let mut last: Option<(Instant, Phase)> = None;
        move |progress| {
            if last.is_some_and(|(at, phase)| {
                phase == progress.phase && at.elapsed() < Duration::from_millis(250)
            }) {
                return;
            }
            last = Some((Instant::now(), progress.phase));
            if let Some(running) = hold(&RUNNING).get_mut(&id) {
                running.progress = progress;
            }
            emit("place-progress", ProgressEvent { id: &id, progress });
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        hold(&RUNNING).remove(&self.id);
        changed(&self.id);
    }
}

pub(super) fn spawn(slot: Slot, work: impl FnOnce(&Slot) + Send + 'static) {
    let spawned = std::thread::Builder::new()
        .name("place".into())
        .spawn(move || work(&slot));
    if let Err(error) = spawned {
        log::error!("a place could not be started: {error}");
    }
}

/// Start a run in the background, unless one is under way.
pub(super) fn launch(app: &AppHandle, id: &str, answer: Answer) {
    let slot = match Site::of(app) {
        Ok(site) => Slot::take(site, id),
        Err(error) => {
            log::error!("a place could not be started: {error}");
            None
        }
    };
    if let Some(slot) = slot {
        started(id);
        spawn(slot, move |slot| {
            finish(slot, answer, None);
        });
    }
}

/// Tell the timer and the window that a run begins.
pub(super) fn started(id: &str) {
    changed(id);
    if let Some(app) = APP.get()
        && let Some(places) = app.try_state::<Places>()
        && let Some(timing) = hold(&places.timing).get_mut(id)
    {
        timing.started();
    }
}

/// Run to the end and write down how it went. `secret` is given when it can't
/// be fetched from here.
pub(super) fn finish(slot: &Slot, answer: Answer, secret: Option<Secret>) -> Outcome {
    let mut summary = run_once(slot, answer, secret).unwrap_or_else(|error| {
        let mut summary = Summary {
            finished_at: now_secs() * 1000,
            ..Summary::default()
        };
        summary.fail(&error);
        summary
    });
    let paused = summary.outcome == Outcome::Stopped && slot.paused.load(Ordering::Relaxed);
    let mut save = || {
        let manifest = slot.site.manifest()?;
        if summary.succeeded_at.is_none() {
            summary.succeeded_at =
                last_result(&manifest, &slot.id)?.and_then(|last| last.succeeded_at);
        }
        let json = serde_json::to_string(&summary)
            .map_err(|error| PlaceError::Local(error.to_string()))?;
        manifest.set_result(&slot.id, &json)
    };
    let saved = if paused { Ok(()) } else { save() };
    if let Err(error) = saved {
        log::warn!("the result of a place was not saved: {error}");
    }
    if let Some(app) = APP.get()
        && let Some(places) = app.try_state::<Places>()
        && let Some(timing) = hold(&places.timing).get_mut(&slot.id)
    {
        timing.finished(&summary.outcome);
    }
    summary.outcome
}

pub(super) fn last_result(manifest: &Manifest, id: &str) -> Result<Option<Summary>> {
    Ok(manifest
        .places()?
        .into_iter()
        .find(|(place, _)| place.id == id)
        .and_then(|(_, result)| result)
        .and_then(|json| serde_json::from_str(&json).ok()))
}

pub(super) fn open_remote(slot: &Slot, place: &Place, secret: Option<Secret>) -> Result<Remote> {
    let secret = match secret {
        Some(secret) => secret,
        None if place.has_secret => APP
            .get()
            .and_then(|app| app.try_state::<Places>())
            .ok_or(PlaceError::SecretMissing)?
            .vault
            .get(&place.id)?
            .ok_or(PlaceError::SecretMissing)?,
        None => Secret::default(),
    };
    let backend = connect(&place.connection, &Arc::new(secret), &place.folder)?;
    Ok(Remote::new(backend, Arc::clone(&slot.cancel)))
}

pub(super) fn utc_offset(manifest: &Manifest) -> i32 {
    manifest
        .meta("utcOffset")
        .ok()
        .flatten()
        .and_then(|text| text.parse().ok())
        .unwrap_or_default()
}

fn run_once(slot: &Slot, answer: Answer, secret: Option<Secret>) -> Result<Summary> {
    let manifest = slot.site.manifest()?;
    let place = manifest.place(&slot.id)?;
    let root = slot.site.source(&place.source);
    if !root.is_dir() {
        return Err(super::scan::root_missing());
    }
    let mut report = slot.reporter();
    report(Progress {
        phase: Phase::Looking,
        done: 0,
        total: 0,
    });
    let remote = open_remote(slot, &place, secret)?;
    let host = slot.site.host();
    Ok(engine::run(Job {
        place: &place,
        root,
        remote,
        host: host.as_ref(),
        answer,
        utc_offset_minutes: utc_offset(&manifest),
        manifest: &manifest,
        progress: &mut report,
    }))
}
