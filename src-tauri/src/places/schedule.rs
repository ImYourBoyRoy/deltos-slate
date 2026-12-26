//! ./src-tauri/src/places/schedule.rs
//! When places run by themselves while the app is open (see
//! [`super::background`] for when it is closed): shortly after the
//! start, a few minutes after documents changed, and now and then to pick up
//! what other devices sent.

use super::commands::{Places, hold, open_manifest, plan_background, source_root};
use super::engine::{Answer, Outcome, Summary};
use super::path::{RelPath, classify_in, is_ignored_in};
use super::run::{is_running, launch};
use super::{Mode, vault};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_log::log;

const TICK: Duration = Duration::from_secs(15);
const AFTER_START: Duration = Duration::from_secs(20);
/// Quiet time after a change, and the longest wait while changes go on.
const AFTER_CHANGE: Duration = Duration::from_secs(3 * 60);
const LONGEST_WAIT: Duration = Duration::from_secs(15 * 60);
const LOOK_AGAIN: Duration = Duration::from_secs(15 * 60);
const FIRST_RETRY: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone)]
pub(crate) struct Timing {
    since: Instant,
    ran: Option<Instant>,
    first_change: Option<Instant>,
    last_change: Option<Instant>,
    failures: u32,
    waits_for_user: bool,
}

impl Timing {
    fn new(now: Instant, waits_for_user: bool) -> Self {
        Self {
            since: now,
            ran: None,
            first_change: None,
            last_change: None,
            failures: 0,
            waits_for_user,
        }
    }

    fn changed(&mut self, now: Instant) {
        self.first_change.get_or_insert(now);
        self.last_change = Some(now);
    }

    /// Changes from here on are for the next run. Files a run fetches count as
    /// changes too; that costs one more look, and misses nothing.
    pub(super) fn started(&mut self) {
        self.first_change = None;
        self.last_change = None;
    }

    pub(super) fn finished(&mut self, outcome: &Outcome) {
        self.ran = Some(Instant::now());
        self.waits_for_user = waits_for_user(outcome);
        self.failures = match outcome {
            Outcome::Failed { .. } => self.failures.saturating_add(1),
            _ => 0,
        };
    }

    fn is_due(&self, now: Instant, mode: Mode) -> bool {
        let passed = |since: Instant| now.saturating_duration_since(since);
        if self.waits_for_user {
            return false;
        }
        let Some(ran) = self.ran else {
            return passed(self.since) >= AFTER_START;
        };
        if self.failures > 0 {
            // 5, 10, 20, 40, then every 60 minutes.
            let wait = FIRST_RETRY * 2u32.pow(self.failures.min(5) - 1);
            return passed(ran) >= wait.min(Duration::from_secs(60 * 60));
        }
        self.last_change
            .is_some_and(|at| passed(at) >= AFTER_CHANGE)
            || self
                .first_change
                .is_some_and(|at| passed(at) >= LONGEST_WAIT)
            || (mode == Mode::Sync && passed(ran) >= LOOK_AGAIN)
    }
}

/// A refused password, an unknown server or an open question: trying again
/// without the user changes nothing, or gets the device locked out.
pub(super) fn waits_for_user(outcome: &Outcome) -> bool {
    matches!(
        outcome,
        Outcome::Decision(_)
            | Outcome::Failed {
                needs_user: true,
                ..
            }
    )
}

/// Whether a changed path is something a run would copy.
fn matters(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return true;
    };
    let mut folder = RelPath::root();
    let mut name = "";
    for part in relative {
        let Some(part) = part.to_str() else {
            return false;
        };
        if is_ignored_in(&folder, part) {
            return false;
        }
        name = part;
        let Ok(next) = folder.join(part) else {
            return false;
        };
        folder = next;
    }
    // Without an ending it is most likely a folder that was moved or deleted.
    classify_in(&folder.parent(), name).is_some() || !name.contains('.')
}

fn watch(app: &AppHandle, id: &str, root: &Path) -> notify::Result<RecommendedWatcher> {
    let (app, id, base) = (app.clone(), id.to_owned(), root.to_path_buf());
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        // An error may mean that events were lost, so count it as a change.
        let counts = event.map_or(true, |event| {
            !event.kind.is_access() && event.paths.iter().any(|path| matters(&base, path))
        });
        if counts && let Some(timing) = hold(&app.state::<Places>().timing).get_mut(&id) {
            timing.changed(Instant::now());
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

pub(super) fn start(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("places".into())
        .spawn(move || {
            // Again at every start: an update or a restored phone forgets it.
            plan_background(&app);
            let mut watchers = HashMap::new();
            loop {
                std::thread::sleep(TICK);
                tick(&app, &mut watchers);
            }
        });
    if let Err(error) = spawned {
        log::error!("automatic backups could not be started: {error}");
    }
}

/// Watched folder per place. `None`: it could not be watched.
type Watchers = HashMap<String, (PathBuf, Option<RecommendedWatcher>)>;

fn tick(app: &AppHandle, watchers: &mut Watchers) {
    let state = app.state::<Places>();
    let places = match open_manifest(app).and_then(|manifest| manifest.places()) {
        Ok(places) => places,
        Err(error) => {
            log::warn!("places could not be read: {error}");
            return;
        }
    };
    watchers.retain(|id, _| {
        places
            .iter()
            .any(|(place, _)| place.auto && place.id == *id)
    });
    for (place, result) in places.iter().filter(|(place, _)| place.auto) {
        let now = Instant::now();
        hold(&state.timing)
            .entry(place.id.clone())
            .or_insert_with(|| {
                let last = result
                    .as_deref()
                    .and_then(|json| serde_json::from_str::<Summary>(json).ok());
                Timing::new(now, last.is_some_and(|last| waits_for_user(&last.outcome)))
            });
        let Ok(root) = source_root(app, &place.source) else {
            continue;
        };
        if root.is_dir()
            && watchers
                .get(&place.id)
                .is_none_or(|(watched, _)| *watched != root)
        {
            let watcher = watch(app, &place.id, &root)
                .inspect_err(|error| log::warn!("a documents folder is not watched: {error}"))
                .ok();
            watchers.insert(place.id.clone(), (root, watcher));
        }
        let unwatched = watchers
            .get(&place.id)
            .is_none_or(|(_, watcher)| watcher.is_none());
        // Without a watcher, look as often as for a synced folder.
        let mode = if unwatched { Mode::Sync } else { place.mode };
        let due = hold(&state.timing)
            .get(&place.id)
            .is_some_and(|timing| timing.is_due(now, mode));
        if due && !is_running(&place.id) && !(place.wifi_only && vault::is_metered(app)) {
            launch(app, &place.id, Answer::Ask);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minutes(count: u64) -> Duration {
        Duration::from_secs(count * 60)
    }

    fn failed(needs_user: bool) -> Outcome {
        Outcome::Failed {
            message: String::new(),
            needs_user,
            identity: false,
        }
    }

    #[test]
    fn runs_after_the_start_after_changes_and_now_and_then() {
        let start = Instant::now();
        let mut timing = Timing::new(start, false);
        assert!(!timing.is_due(start, Mode::Backup));
        assert!(timing.is_due(start + AFTER_START, Mode::Backup));

        timing.started();
        timing.finished(&Outcome::Done);
        let ran = timing.ran.unwrap();
        assert!(
            !timing.is_due(ran + minutes(600), Mode::Backup),
            "nothing changed"
        );
        assert!(timing.is_due(ran + minutes(15), Mode::Sync));

        timing.changed(ran);
        assert!(!timing.is_due(ran + minutes(2), Mode::Backup));
        assert!(timing.is_due(ran + minutes(3), Mode::Backup));
        for minute in 1..=15 {
            timing.changed(ran + minutes(minute));
        }
        assert!(
            timing.is_due(ran + minutes(15), Mode::Backup),
            "endless typing"
        );
    }

    #[test]
    fn waits_longer_after_failures_and_forever_for_the_user() {
        let mut timing = Timing::new(Instant::now(), false);
        for expected in [5, 10, 20, 40, 60, 60, 60] {
            timing.finished(&failed(false));
            let ran = timing.ran.unwrap();
            assert!(!timing.is_due(ran + minutes(expected) - TICK, Mode::Sync));
            assert!(timing.is_due(ran + minutes(expected), Mode::Sync));
        }
        timing.finished(&failed(true));
        assert!(!timing.is_due(Instant::now() + minutes(9999), Mode::Sync));
        timing.finished(&Outcome::Done);
        assert_eq!(timing.failures, 0);
        assert!(!Timing::new(Instant::now(), true).is_due(Instant::now() + minutes(9), Mode::Sync));
    }

    #[test]
    fn only_changes_to_documents_count() {
        let root = Path::new("/docs");
        for path in ["a.md", "x/b.png", "folder", ".deltos/groups.json"] {
            assert!(matters(root, &root.join(path)), "{path}");
        }
        for path in [
            ".git/HEAD",
            "x/.deltos-tmp-1-a",
            "a.exe",
            ".deltos/index.db",
            "Recently deleted/a.md",
        ] {
            assert!(!matters(root, &root.join(path)), "{path}");
        }
    }
}
