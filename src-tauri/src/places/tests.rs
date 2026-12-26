//! ./src-tauri/src/places/tests.rs
//! Whole runs against real folders and real (local) servers.

use super::backend::{Backend, Entry, Meta, Remote, Upload, connect, now_secs};
use super::engine::{Answer, Decision, Job, Outcome, Question, Stamp, Summary, restore, run};
use super::host::{Host, move_to_deleted_folder};
use super::manifest::Manifest;
use super::path::{MARKER, RelPath, VERSIONS};
use super::test_servers::{self as servers, FtpKind, PASSPHRASE, Server, USER, password};
use super::vault::Secret;
use super::{Connection, IdentityKind, Kind, Mode, Place, PlaceError, Protection, Result, Source};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct TestHost {
    editing: Mutex<HashSet<PathBuf>>,
    kept: Mutex<Vec<String>>,
}

impl Host for TestHost {
    fn is_being_edited(&self, path: &Path) -> bool {
        self.editing.lock().unwrap().contains(path)
    }
    fn lock(&self, path: &Path) -> Vec<crate::store::WriteLock> {
        vec![crate::store::acquire_write_lock(path)]
    }
    fn keep_version(&self, path: &Path) -> bool {
        if path.extension().is_none_or(|extension| extension != "md") {
            return false;
        }
        let text = fs::read_to_string(path).unwrap();
        self.kept.lock().unwrap().push(text);
        true
    }
    fn move_to_trash(&self, root: &Path, path: &Path) -> Result<()> {
        move_to_deleted_folder(root, path)
    }
}

/// One device with its documents and records.
struct Device {
    docs: tempfile::TempDir,
    _data: tempfile::TempDir,
    manifest: Manifest,
    host: TestHost,
    place: Place,
    cancel: Arc<AtomicBool>,
}

impl Device {
    fn new(mode: Mode, connection: Connection, folder: &str) -> Self {
        let (docs, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let manifest = Manifest::open(&data.path().join("places.db")).unwrap();
        let place = Place {
            id: "p".into(),
            name: "NAS".into(),
            connection,
            folder: folder.into(),
            mode,
            source: Source::Folder(docs.path().to_path_buf()),
            has_secret: false,
            auto: false,
            wifi_only: false,
        };
        manifest.save_place(&place).unwrap();
        Self {
            docs,
            _data: data,
            manifest,
            host: TestHost::default(),
            place,
            cancel: Arc::default(),
        }
    }

    fn at_folder(mode: Mode, there: &Path) -> Self {
        Self::new(mode, plain(Kind::Folder, ""), there.to_str().unwrap())
    }

    fn write(&self, path: &str, text: &str) {
        put(self.docs.path(), path, text);
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.docs.path().join(path)).unwrap()
    }

    fn remove(&self, path: &str) {
        fs::remove_file(self.docs.path().join(path)).unwrap();
    }

    fn run_with(
        &self,
        answer: Answer,
        wrap: impl FnOnce(Box<dyn Backend>) -> Box<dyn Backend>,
    ) -> Summary {
        let secret = Arc::new(Secret::with_password(password()));
        let backend = connect(&self.place.connection, &secret, &self.place.folder).unwrap();
        run(Job {
            place: &self.place,
            root: self.docs.path().canonicalize().unwrap(),
            manifest: &self.manifest,
            remote: Remote::new(wrap(backend), Arc::clone(&self.cancel)),
            host: &self.host,
            answer,
            utc_offset_minutes: 0,
            progress: &mut |_| {},
        })
    }

    fn answer(&self, answer: Answer) -> Summary {
        self.run_with(answer, |backend| backend)
    }

    /// A run that must work.
    fn run(&self) -> Summary {
        let summary = self.answer(Answer::Ask);
        assert_eq!(summary.outcome, Outcome::Done, "{summary:?}");
        summary
    }

    fn files(&self) -> BTreeMap<String, String> {
        files(self.docs.path())
    }
}

fn plain(kind: Kind, address: &str) -> Connection {
    Connection {
        kind,
        address: address.into(),
        user: USER.into(),
        protection: Protection::None,
        allow_insecure: true,
        trusted: None,
    }
}

fn put(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::File::create(&path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

/// Everything below `root`, without the note about the device.
fn files(root: &Path) -> BTreeMap<String, String> {
    walkdir::WalkDir::new(root)
        .into_iter()
        .map(|entry| entry.unwrap())
        .filter(|entry| entry.file_type().is_file() && entry.file_name() != MARKER)
        .map(|entry| {
            let path = entry.path().strip_prefix(root).unwrap();
            (
                path.to_string_lossy().replace('\\', "/"),
                String::from_utf8_lossy(&fs::read(entry.path()).unwrap()).into_owned(),
            )
        })
        .collect()
}

fn visible(root: &Path) -> BTreeMap<String, String> {
    let mut found = files(root);
    found.retain(|path, _| {
        !path.contains(".deltos-tmp-")
            && !path.starts_with(VERSIONS)
            && !path.starts_with("Recently deleted")
    });
    found
}

fn today() -> String {
    Stamp::at(now_secs(), 0).day
}

fn decision(summary: &Summary) -> &Decision {
    match &summary.outcome {
        Outcome::Decision(decision) => decision,
        other => panic!("{other:?}"),
    }
}

// ---- Backing up -----------------------------------------------------------

#[test]
fn a_backup_sends_documents_and_the_media_they_use() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "![x](img/used.png)");
    device.write("sub/b.slate", "bundle");
    device.write("img/used.png", "png");
    device.write("img/unused.png", "private photo");
    device.write("program.exe", "no");
    device.write(".git/config", "no");
    device.write(".git/x.md", "no");
    device.write("node_modules/m/readme.md", "no");
    device.write(".deltos/groups.json", r#"{"version":1,"groups":[]}"#);
    device.write(".deltos/other.md", "no");
    let summary = device.run();
    assert_eq!(summary.sent, 4);
    assert_eq!(summary.skipped_total, 0, "{:?}", summary.skipped);
    assert_eq!(
        files(there.path()).into_keys().collect::<Vec<_>>(),
        [".deltos/groups.json", "a.md", "img/used.png", "sub/b.slate"]
    );
    assert_eq!(device.run().sent, 0, "nothing changed");
}

#[test]
fn a_backup_keeps_older_versions_and_never_deletes() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("notes/a.md", "one");
    device.write("b.md", "stays");
    device.run();
    device.write("notes/a.md", "two!");
    device.remove("b.md");
    assert_eq!(device.run().sent, 1);
    let found = files(there.path());
    assert_eq!(found["notes/a.md"], "two!");
    assert_eq!(found["b.md"], "stays");
    let older: Vec<_> = found
        .iter()
        .filter(|(path, _)| path.starts_with(VERSIONS))
        .collect();
    assert_eq!(older.len(), 1);
    assert_eq!(older[0].1, "one");
    assert!(
        older[0]
            .0
            .starts_with(&format!("{VERSIONS}/{}/notes/a (", today()))
    );

    // Changed at the place by someone: theirs is kept as an older version.
    put(there.path(), "notes/a.md", "edited there");
    device.run();
    let found = files(there.path());
    assert_eq!(found["notes/a.md"], "two!");
    assert!(found.values().any(|text| text == "edited there"));
}

#[test]
fn versions_older_than_a_month_are_cleared_and_nothing_else() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "x");
    let day = |ago: u64| Stamp::at(now_secs() - ago * 86_400, 0).day;
    for name in [day(31), day(30), day(400), "my notes".into()] {
        put(there.path(), &format!("{VERSIONS}/{name}/x/old.md"), "old");
    }
    device.run();
    let mut left: Vec<_> = fs::read_dir(there.path().join(VERSIONS))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, [day(30), "my notes".into()]);
}

#[test]
fn an_existing_backup_is_recognised_without_sending_it_again() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "same");
    put(there.path(), "a.md", "same");
    assert_eq!(device.run().sent, 0);
    assert_eq!(files(there.path()).len(), 1);
}

#[test]
fn two_devices_do_not_back_up_over_each_other() {
    let there = tempfile::tempdir().unwrap();
    let first = Device::at_folder(Mode::Backup, there.path());
    first.write("a.md", "first");
    first.run();
    let second = Device::at_folder(Mode::Backup, there.path());
    second.write("a.md", "second");
    let summary = second.answer(Answer::Ask);
    assert_eq!(decision(&summary).question, Question::OtherDevice);
    assert_eq!(files(there.path())["a.md"], "first");
    // The user moved to a new device.
    assert_eq!(second.answer(Answer::BringBack).outcome, Outcome::Done);
    assert_eq!(files(there.path())["a.md"], "second");
    assert_eq!(second.run().sent, 0);
    assert_eq!(
        decision(&first.answer(Answer::Ask)).question,
        Question::OtherDevice
    );
}

/// A new user may have groups before the first document.
#[test]
fn groups_alone_do_not_make_a_place_look_emptied() {
    let there = tempfile::tempdir().unwrap();
    for mode in [Mode::Backup, Mode::Sync] {
        let folder = there.path().join(format!("{mode:?}"));
        fs::create_dir(&folder).unwrap();
        let device = Device::at_folder(mode, &folder);
        device.write(".deltos/groups.json", r#"{"version":1,"groups":[]}"#);
        assert_eq!(device.answer(Answer::Ask).outcome, Outcome::Done);
        device.write("first.md", "x");
        let summary = device.answer(Answer::Ask);
        assert_eq!((summary.outcome, summary.sent), (Outcome::Done, 1));
    }
}

#[test]
fn an_empty_place_is_not_filled_again_without_asking() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "x");
    device.run();
    fs::remove_file(there.path().join("a.md")).unwrap();
    assert_eq!(
        decision(&device.answer(Answer::Ask)).question,
        Question::EmptyThere
    );
    assert_eq!(device.answer(Answer::BringBack).sent, 1);
    assert_eq!(files(there.path())["a.md"], "x");
}

// ---- Keeping in sync --------------------------------------------------------

/// Two devices that sync through one folder.
fn pair(there: &Path) -> (Device, Device) {
    (
        Device::at_folder(Mode::Sync, there),
        Device::at_folder(Mode::Sync, there),
    )
}

#[test]
fn changes_travel_both_ways() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    one.write("a.md", "![](p.png)");
    one.write("p.png", "picture");
    two.write("deep/er/b.md", "from two");
    one.run();
    let summary = two.run();
    assert_eq!((summary.sent, summary.fetched), (1, 2));
    one.run();
    assert_eq!(one.files(), two.files());
    assert_eq!(one.files().len(), 3);

    two.write("a.md", "![](p.png) edited on two");
    two.run();
    assert_eq!(one.run().fetched, 1);
    assert_eq!(one.read("a.md"), "![](p.png) edited on two");
    assert_eq!(
        *one.host.kept.lock().unwrap(),
        ["![](p.png)"],
        "kept before replacing"
    );

    // A new picture replaces one: the old one is in "Recently deleted".
    two.write("p.png", "better picture");
    two.run();
    one.run();
    assert_eq!(one.read("p.png"), "better picture");
    assert_eq!(one.read("Recently deleted/p.png"), "picture");
    let summary = one.run();
    assert_eq!((summary.sent, summary.fetched), (0, 0));
}

#[test]
fn changes_on_both_sides_keep_both() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    one.write("n/a.md", "base");
    one.run();
    two.run();
    one.write("n/a.md", "from one");
    two.write("n/a.md", "from two!");
    one.run();
    let summary = two.run();
    let copy = format!("n/a (from NAS {}).md", today());
    assert_eq!(summary.conflicts, std::slice::from_ref(&copy));
    assert_eq!(two.read("n/a.md"), "from two!");
    assert_eq!(two.read(&copy), "from one");
    one.run();
    assert_eq!(one.read("n/a.md"), "from two!");
    assert_eq!(one.read(&copy), "from one");
    assert_eq!(visible(one.docs.path()), visible(two.docs.path()));
    assert_eq!(two.run().conflicts.len(), 0);

    // The same edit on both sides is no conflict.
    one.write("n/a.md", "equal");
    two.write("n/a.md", "equal");
    one.run();
    assert_eq!(two.run().conflicts.len(), 0);

    // A second conflict on the same day gets its own copy.
    one.write("n/a.md", "again one");
    two.write("n/a.md", "again two");
    one.run();
    two.run();
    assert_eq!(
        two.read(&format!("n/a (from NAS {} 2).md", today())),
        "again one"
    );
    assert_eq!(two.read(&copy), "from one");
}

#[test]
fn deletions_travel_but_nothing_is_gone() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    for name in ["a.md", "b.md", "c.md"] {
        one.write(name, name);
    }
    one.run();
    two.run();
    one.remove("a.md");
    assert_eq!(one.run().deleted_there, 1);
    assert!(!there.path().join("a.md").exists());
    assert_eq!(files(there.path())["Recently deleted/a.md"], "a.md");
    assert_eq!(two.run().deleted_here, 1);
    assert_eq!(two.read("Recently deleted/a.md"), "a.md");
    let summary = two.run();
    assert_eq!(
        summary.sent + summary.fetched,
        0,
        "the trash does not travel"
    );

    // An edit beats a deletion, whichever side it is on.
    one.remove("b.md");
    two.write("b.md", "still needed");
    one.write("c.md", "also needed");
    two.remove("c.md");
    one.run();
    two.run();
    one.run();
    two.run();
    for device in [&one, &two] {
        assert_eq!(device.read("b.md"), "still needed");
        assert_eq!(device.read("c.md"), "also needed");
    }
}

#[test]
fn many_deletions_need_a_yes() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    for index in 0..60 {
        one.write(&format!("{index}.md"), &format!("text {index}"));
    }
    one.run();
    two.run();
    for index in 0..20 {
        one.remove(&format!("{index}.md"));
    }
    assert_eq!(one.run().deleted_there, 20, "20 are not many");
    for index in 20..45 {
        one.remove(&format!("{index}.md"));
    }
    let summary = one.answer(Answer::Ask);
    assert_eq!(
        *decision(&summary),
        Decision {
            question: Question::ManyDeletions,
            here: 0,
            there: 25,
            total: 40
        }
    );
    assert_eq!(visible(there.path()).len(), 40);
    let summary = one.answer(Answer::BringBack);
    assert_eq!(summary.fetched, 25);
    assert_eq!(one.read("30.md"), "text 30");

    for index in 20..45 {
        one.remove(&format!("{index}.md"));
    }
    assert_eq!(one.answer(Answer::Delete).deleted_there, 25);
    // The other device asks as well, and may disagree.
    assert_eq!(decision(&two.answer(Answer::Ask)).here, 45);
    assert_eq!(two.answer(Answer::BringBack).sent, 45);
    assert_eq!(visible(there.path()).len(), 60);
}

#[test]
fn moving_many_files_is_not_deleting_them() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    for index in 0..40 {
        one.write(&format!("old/{index}.md"), &format!("text {index}"));
    }
    one.run();
    two.run();
    fs::rename(one.docs.path().join("old"), one.docs.path().join("new")).unwrap();
    let summary = one.run();
    assert_eq!((summary.sent, summary.deleted_there), (40, 40));
    two.run();
    assert_eq!(two.read("new/7.md"), "text 7");
    assert!(!two.docs.path().join("old/7.md").exists());
}

#[test]
fn an_empty_side_is_never_taken_for_deleted() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Sync, there.path());
    device.write("a.md", "a");
    device.write("b.md", "b");
    device.run();
    device.remove("a.md");
    device.remove("b.md");
    // Something of ours that is left does not count.
    device.write(".deltos/groups.json", r#"{"version":1,"groups":[]}"#);
    let summary = device.answer(Answer::Ask);
    assert_eq!(decision(&summary).question, Question::EmptyHere);
    assert_eq!(visible(there.path()).len(), 2);
    device.answer(Answer::BringBack);
    assert_eq!(device.read("a.md"), "a");

    for name in ["a.md", "b.md"] {
        fs::remove_file(there.path().join(name)).unwrap();
    }
    device.write("a.md", "edited meanwhile");
    let summary = device.answer(Answer::Ask);
    assert_eq!(decision(&summary).question, Question::EmptyThere);
    assert!(
        !there.path().join("a.md").exists(),
        "asked before doing anything"
    );
    assert_eq!(device.read("b.md"), "b");
}

#[test]
fn a_missing_folder_is_an_error_and_never_created() {
    let base = tempfile::tempdir().unwrap();
    let there = base.path().join("disk");
    fs::create_dir(&there).unwrap();
    let device = Device::at_folder(Mode::Sync, &there);
    device.write("a.md", "a");
    device.run();
    fs::rename(&there, base.path().join("unplugged")).unwrap();
    let secret = Arc::new(Secret::default());
    assert!(matches!(
        connect(&device.place.connection, &secret, &device.place.folder),
        Err(PlaceError::Unreachable(_))
    ));
    // Unplugged in the middle of a run.
    fs::rename(base.path().join("unplugged"), &there).unwrap();
    device.write("b.md", "b");
    let gone = there.clone();
    let summary = device.run_with(Answer::Ask, move |inner| {
        Box::new(Watched {
            inner,
            before_write: Box::new(move || {
                let _ = fs::rename(&gone, gone.with_file_name("unplugged"));
            }),
        })
    });
    assert!(matches!(
        summary.outcome,
        Outcome::Failed {
            needs_user: false,
            ..
        }
    ));
    assert!(!there.exists());
    assert_eq!(device.files().len(), 2);

    // The documents went away instead.
    let missing = device.docs.path().join("nothing");
    assert!(super::scan::scan_local(&missing, || Ok(())).is_err());
}

#[test]
fn a_document_being_edited_is_left_for_the_next_run() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    one.write("a.md", "base");
    one.write("b.md", "base");
    one.run();
    two.run();
    one.write("a.md", "new from one");
    one.remove("b.md");
    one.run();
    let root = two.docs.path().canonicalize().unwrap();
    two.host
        .editing
        .lock()
        .unwrap()
        .extend([root.join("a.md"), root.join("b.md")]);
    let summary = two.run();
    assert_eq!(summary.skipped_total, 2);
    assert_eq!(two.read("a.md"), "base");
    assert_eq!(two.read("b.md"), "base");
    // Saved meanwhile: now both changed, and both are kept.
    two.host.editing.lock().unwrap().clear();
    two.write("a.md", "typed on two");
    let summary = two.run();
    assert_eq!((summary.conflicts.len(), summary.deleted_here), (1, 1));
    assert_eq!(two.read("a.md"), "typed on two");
}

#[test]
fn groups_are_merged_and_not_copied() {
    let there = tempfile::tempdir().unwrap();
    let (one, two) = pair(there.path());
    let groups = |id: &str, file: &str| {
        format!(r#"{{"version":1,"groups":[{{"id":"{id}","name":"{id}","files":["{file}"]}}]}}"#)
    };
    let path = ".deltos/groups.json";
    one.write("a.md", "a");
    two.write("b.md", "b");
    one.write(path, &groups("Work", "a.md"));
    two.write(path, &groups("Home", "b.md"));
    one.run();
    let summary = two.run();
    assert_eq!(
        (summary.conflicts.len(), summary.skipped_total),
        (0, 0),
        "{summary:?}"
    );
    one.run();
    for device in [&one, &two] {
        let text = device.read(path);
        assert!(text.contains("Work") && text.contains("Home"), "{text}");
        assert_eq!(
            fs::read_dir(device.docs.path().join(".deltos"))
                .unwrap()
                .count(),
            1
        );
    }
    assert_eq!(one.read(path), two.read(path));

    // Damaged on one side: neither is touched, and it is reported.
    one.write(path, &groups("More", "a.md"));
    one.run();
    two.write(path, "{ damaged");
    let summary = two.run();
    assert_eq!(summary.skipped[0].path, path);
    assert_eq!(two.read(path), "{ damaged");
    assert!(files(there.path())[path].contains("More"));

    // Gone is not deleted.
    one.remove(path);
    one.run();
    assert!(one.read(path).contains("More"));
}

#[test]
fn a_changed_mode_does_not_turn_old_deletions_into_new_ones() {
    let there = tempfile::tempdir().unwrap();
    let mut device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "a");
    device.write("b.md", "b");
    device.run();
    device.remove("b.md");
    device.run();
    device.place.mode = Mode::Sync;
    device.manifest.forget_files("p").unwrap(); // what `places_save` does
    device.run();
    assert_eq!(device.read("b.md"), "b");
}

#[test]
fn restoring_fills_a_new_folder() {
    let there = tempfile::tempdir().unwrap();
    put(there.path(), "a.md", "a");
    put(there.path(), "x/y.png", "y");
    put(there.path(), &format!("{VERSIONS}/2026-01-01/a.md"), "old");
    let connection = plain(Kind::Folder, "");
    let open = || {
        let secret = Arc::new(Secret::default());
        let backend = connect(&connection, &secret, there.path().to_str().unwrap()).unwrap();
        Remote::new(backend, Arc::default())
    };
    let base = tempfile::tempdir().unwrap();
    let target = base.path().join("Restored");
    let summary = restore(&mut open(), &target, &mut |_| {});
    assert_eq!((summary.outcome, summary.fetched), (Outcome::Done, 2));
    assert_eq!(files(&target)["x/y.png"], "y");
    // Never into an existing folder.
    let summary = restore(&mut open(), &target, &mut |_| {});
    assert!(matches!(summary.outcome, Outcome::Failed { .. }));
}

// ---- Trouble ---------------------------------------------------------------

struct Watched {
    inner: Box<dyn Backend>,
    before_write: Box<dyn FnMut() + Send>,
}

/// Loses the connection every `every` operations: before doing it, or after,
/// when only the answer is lost.
struct Flaky {
    inner: Box<dyn Backend>,
    count: Arc<AtomicUsize>,
    every: usize,
    comes_back: bool,
    broken: bool,
}

impl Flaky {
    fn hit<T>(&mut self, work: impl FnOnce(&mut Box<dyn Backend>) -> Result<T>) -> Result<T> {
        let lost = || PlaceError::unreachable("test");
        if self.broken {
            return Err(lost());
        }
        let count = self.count.fetch_add(1, Ordering::SeqCst) + 1;
        if !count.is_multiple_of(self.every) {
            return work(&mut self.inner);
        }
        self.broken = true;
        if (count / self.every).is_multiple_of(2) {
            let _ = work(&mut self.inner);
        }
        Err(lost())
    }
}

macro_rules! forward {
    ($name:ident, $self:ident, $call:expr, $write:expr, $again:expr) => {
        impl Backend for $name {
            fn home(&mut self) -> Result<String> {
                self.inner.home()
            }
            fn set_root(&mut self, root: &str) {
                self.inner.set_root(root);
            }
            fn list(
                &mut self,
                folder: &RelPath,
                visit: &mut dyn FnMut(Entry) -> Result<()>,
            ) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| {
                    inner.list(folder, visit)
                })
            }
            fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
                $call(self, |inner: &mut Box<dyn Backend>| inner.stat(path))
            }
            fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| inner.read(path, out))
            }
            fn write(&mut self, path: &RelPath, bytes: Upload, len: u64) -> Result<()> {
                $write(self);
                $call(self, |inner: &mut Box<dyn Backend>| {
                    inner.write(path, bytes, len)
                })
            }
            fn mkdir(&mut self, path: &RelPath) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| inner.mkdir(path))
            }
            fn rename(&mut self, from: &RelPath, to: &RelPath) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| inner.rename(from, to))
            }
            fn remove_file(&mut self, path: &RelPath) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| inner.remove_file(path))
            }
            fn remove_folder(&mut self, path: &RelPath) -> Result<()> {
                $call(self, |inner: &mut Box<dyn Backend>| {
                    inner.remove_folder(path)
                })
            }
            fn reconnect(&mut self) -> Result<()> {
                $again(self)
            }
        }
    };
}

fn direct<T>(
    this: &mut Watched,
    work: impl FnOnce(&mut Box<dyn Backend>) -> Result<T>,
) -> Result<T> {
    work(&mut this.inner)
}

fn flaky<T>(this: &mut Flaky, work: impl FnOnce(&mut Box<dyn Backend>) -> Result<T>) -> Result<T> {
    this.hit(work)
}

forward!(
    Watched,
    self,
    direct,
    |this: &mut Watched| (this.before_write)(),
    |this: &mut Watched| { this.inner.reconnect() }
);
forward!(
    Flaky,
    self,
    flaky,
    |_: &mut Flaky| (),
    |this: &mut Flaky| {
        if this.comes_back {
            this.broken = false;
            Ok(())
        } else {
            Err(PlaceError::unreachable("test"))
        }
    }
);

#[test]
fn a_shaky_connection_loses_and_doubles_nothing() {
    for every in [13, 17, 23, 29] {
        let there = tempfile::tempdir().unwrap();
        let (one, two) = pair(there.path());
        let shaky = |inner| -> Box<dyn Backend> {
            Box::new(Flaky {
                inner,
                count: Arc::default(),
                every,
                comes_back: true,
                broken: false,
            })
        };
        for index in 0..12 {
            one.write(
                &format!("d{}/{index}.md", index % 3),
                &format!("one {index}"),
            );
        }
        for round in 0..3 {
            for device in [&one, &two] {
                device.write("d0/0.md", &format!("round {round}"));
                let summary = device.run_with(Answer::Ask, shaky);
                assert_eq!(summary.outcome, Outcome::Done, "{every} {summary:?}");
            }
        }
        one.run();
        two.run();
        one.run();
        assert_eq!(
            visible(one.docs.path()),
            visible(two.docs.path()),
            "{every}"
        );
        assert_eq!(visible(one.docs.path()), visible(there.path()), "{every}");
        for index in 1..12 {
            assert_eq!(
                one.read(&format!("d{}/{index}.md", index % 3)),
                format!("one {index}")
            );
        }
    }
}

#[test]
fn an_interrupted_run_goes_on_where_it_stopped() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    for index in 0..30 {
        device.write(&format!("{index:02}.md"), &format!("text {index}"));
    }
    let summary = device.run_with(Answer::Ask, |inner| {
        Box::new(Flaky {
            inner,
            count: Arc::default(),
            every: 61,
            comes_back: false,
            broken: false,
        })
    });
    assert!(matches!(
        summary.outcome,
        Outcome::Failed {
            needs_user: false,
            ..
        }
    ));
    let first = summary.sent;
    assert!(first > 3 && first < 30, "{first}");
    let second = device.run().sent;
    // The one whose answer was lost may be recognised instead of sent.
    assert!(
        first + second == 30 || first + second == 29,
        "{first} {second}"
    );
    assert_eq!(visible(there.path()).len(), 30);
}

#[test]
fn stopping_works_at_once_and_leaves_whole_files() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    for index in 0..10 {
        device.write(&format!("{index}.md"), "text");
    }
    let (cancel, mut writes) = (Arc::clone(&device.cancel), 0);
    let summary = device.run_with(Answer::Ask, move |inner| {
        Box::new(Watched {
            inner,
            before_write: Box::new(move || {
                writes += 1;
                // The first is the note about the device.
                cancel.store(writes == 5, Ordering::SeqCst);
            }),
        })
    });
    assert_eq!((summary.outcome, summary.sent), (Outcome::Stopped, 3));
    assert!(
        visible(there.path())
            .values()
            .filter(|text| *text == "text")
            .count()
            == 3
    );
    device.cancel.store(false, Ordering::SeqCst);
    assert_eq!(device.run().sent, 7);
}

#[test]
fn a_file_changed_while_it_is_sent_is_not_mixed_up() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Backup, there.path());
    device.write("a.md", "first version");
    let path = device.docs.path().join("a.md");
    let mut writes = 0;
    let summary = device.run_with(Answer::Ask, move |inner| {
        Box::new(Watched {
            inner,
            before_write: Box::new(move || {
                writes += 1;
                if writes == 2 {
                    fs::write(&path, "other version").unwrap();
                }
            }),
        })
    });
    assert_eq!((summary.sent, summary.skipped_total), (0, 1), "{summary:?}");
    assert!(!there.path().join("a.md").exists());
    device.run();
    assert_eq!(files(there.path())["a.md"], "other version");
}

/// Lists names that a hostile server could send.
struct Hostile(Vec<&'static str>);

impl Backend for Hostile {
    fn home(&mut self) -> Result<String> {
        Ok("/".into())
    }
    fn set_root(&mut self, _: &str) {}
    fn list(&mut self, folder: &RelPath, visit: &mut dyn FnMut(Entry) -> Result<()>) -> Result<()> {
        if folder.is_root() {
            for name in &self.0 {
                visit(Entry {
                    name: (*name).into(),
                    kind: super::backend::EntryKind::File,
                    meta: Meta {
                        size: 4,
                        token: "t".into(),
                    },
                })?;
            }
        }
        Ok(())
    }
    fn stat(&mut self, path: &RelPath) -> Result<Option<Meta>> {
        Ok(self.0.contains(&path.as_str()).then(|| Meta {
            size: 4,
            token: "t".into(),
        }))
    }
    fn read(&mut self, path: &RelPath, out: &mut dyn Write) -> Result<()> {
        let bytes: &[u8] = if path.as_str() == "long.md" {
            &[b'x'; 5000]
        } else {
            b"evil"
        };
        out.write_all(bytes)
            .map_err(|_| PlaceError::ChangedMeanwhile)
    }
    fn write(&mut self, _: &RelPath, _: Upload, _: u64) -> Result<()> {
        Ok(())
    }
    fn mkdir(&mut self, _: &RelPath) -> Result<()> {
        Ok(())
    }
    fn rename(&mut self, _: &RelPath, _: &RelPath) -> Result<()> {
        Ok(())
    }
    fn remove_file(&mut self, _: &RelPath) -> Result<()> {
        Ok(())
    }
    fn remove_folder(&mut self, _: &RelPath) -> Result<()> {
        Ok(())
    }
    fn reconnect(&mut self) -> Result<()> {
        Ok(())
    }
}

#[test]
fn hostile_names_and_sizes_stay_outside() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Sync, there.path());
    let bad = [
        "/etc/x.md",
        "C:\\x.md",
        "a:b.md",
        "CON.md",
        "x\n.md",
        "sub/x.md",
    ];
    // Hidden names are left out without a word.
    let hidden = ["../up.md", "..\\up.md"];
    let names = bad
        .into_iter()
        .chain(hidden)
        .chain(["ok.md", "long.md"])
        .collect();
    let summary = device.run_with(Answer::Ask, |_| Box::new(Hostile(names)));
    assert_eq!(summary.outcome, Outcome::Done, "{summary:?}");
    assert_eq!(
        summary.skipped_total,
        bad.len() + 1,
        "{:?}",
        summary.skipped
    );
    assert!(summary.skipped.iter().all(|item| !item.path.contains('\n')));
    assert_eq!(device.files().into_keys().collect::<Vec<_>>(), ["ok.md"]);
}

// ---- Servers ----------------------------------------------------------------

/// The same story on every kind of place.
fn whole_story(server: &Server, connection: &Connection, folder: &str) {
    whole_story_in(server.root.path(), connection, folder);
}

fn whole_story_in(root: &Path, connection: &Connection, folder: &str) {
    let base = root.join("base");
    fs::create_dir_all(&base).unwrap();
    let one = Device::new(Mode::Sync, connection.clone(), folder);
    let two = Device::new(Mode::Sync, connection.clone(), folder);
    let big = "0123456789abcdef".repeat(60_000); // larger than any buffer
    one.write("Ordner ü/Größe & 100% #1 + [x].md", "![](<my pic.png>)");
    one.write("Ordner ü/my pic.png", &big);
    one.write("empty.md", "");
    one.write("plain.md", "one");
    let summary = one.run();
    assert_eq!((summary.sent, summary.skipped_total), (4, 0), "{summary:?}");
    assert_eq!(visible(&base), one.files());
    let again = one.run();
    assert_eq!((again.sent, again.fetched, again.skipped_total), (0, 0, 0));
    assert_eq!(two.run().fetched, 4);
    assert_eq!(two.files(), one.files());

    two.write("plain.md", "two, and longer");
    two.write("new/deep/x.md", "x");
    two.remove("empty.md");
    let summary = two.run();
    assert_eq!((summary.sent, summary.deleted_there), (2, 1), "{summary:?}");
    let summary = one.run();
    assert_eq!(
        (summary.fetched, summary.deleted_here),
        (2, 1),
        "{summary:?}"
    );
    assert_eq!(visible(one.docs.path()), visible(two.docs.path()));
    let found = files(&base);
    assert_eq!(found["Recently deleted/empty.md"], "");
    assert!(
        found
            .iter()
            .any(|(path, text)| path.starts_with(VERSIONS) && text == "one")
    );
    assert!(
        !found.keys().any(|path| path.contains(".deltos-tmp-")),
        "{found:?}"
    );

    one.write("plain.md", "this is the conflict of one");
    two.write("plain.md", "and conflict of two");
    one.run();
    assert_eq!(two.run().conflicts.len(), 1);

    let secret = Arc::new(Secret::with_password(password()));
    // Old copies can be cleared, which needs folders to be removable.
    let backend = connect(connection, &secret, folder).unwrap();
    let mut remote = Remote::new(backend, Arc::default());
    let day = RelPath::parse(&format!("{VERSIONS}/{}", today())).unwrap();
    remote.remove_versions_of(&day).unwrap();
    assert!(!base.join(day.as_str()).exists());
    assert!(
        remote
            .remove_versions_of(&RelPath::parse("new").unwrap())
            .is_err()
    );

    // A wrong password is recognised as one, not as a broken connection.
    let wrong = Arc::new(Secret::with_password("wrong"));
    if connection.kind != Kind::Folder {
        assert_eq!(
            connect(connection, &wrong, folder).err(),
            Some(PlaceError::SignIn)
        );
    }
    // A missing folder is an error, not an empty place.
    let backend = connect(connection, &secret, &format!("{folder}/missing"));
    let result = backend.and_then(|backend| {
        super::scan::scan_remote(&mut Remote::new(backend, Arc::default()), |_| {})
    });
    assert!(result.is_err());
}

fn untrusted(result: Result<Box<dyn Backend>>) -> super::Untrusted {
    match result.err() {
        Some(PlaceError::Untrusted(server)) => *server,
        other => panic!("{other:?}"),
    }
}

/// Nothing is sent to a server the user has not accepted, nor to a changed one.
fn needs_trust(server: &Server, connection: &mut Connection, kind: IdentityKind) {
    let secret = Arc::new(Secret::with_password(password()));
    let shown = untrusted(connect(connection, &secret, "/base"));
    assert_eq!((shown.kind, &shown.previous), (kind, &None));
    assert_eq!(shown.fingerprint, server.fingerprint);
    connection.trusted = Some("AA:BB".into());
    let shown = untrusted(connect(connection, &secret, "/base"));
    assert_eq!(shown.previous.as_deref(), Some("AA:BB"));
    let error = PlaceError::Untrusted(Box::new(shown));
    assert!(error.to_string().contains("changed") && error.needs_user());
    connection.trusted = Some(server.fingerprint.clone());
}

#[test]
fn places_webdav() {
    let server = servers::webdav(false);
    let mut connection = plain(
        Kind::Webdav,
        &format!("http://127.0.0.1:{}/dav", server.port),
    );
    whole_story(&server, &connection, "/base");

    // Nextcloud: people enter the address of the web page.
    connection.address = format!("http://127.0.0.1:{}", server.port);
    let secret = Arc::new(Secret::with_password(password()));
    let mut found = connect(&connection, &secret, "/base").unwrap();
    assert!(
        found
            .stat(&RelPath::parse("plain.md").unwrap())
            .unwrap()
            .is_some()
    );

    connection.address = format!("http://127.0.0.1:{}/moved", server.port);
    let error = connect(&connection, &secret, "/").err().unwrap();
    assert!(error.to_string().contains("another address"), "{error}");
    connection.allow_insecure = false;
    assert_eq!(
        connect(&connection, &secret, "/").err(),
        Some(PlaceError::Insecure)
    );
}

#[test]
fn places_samba() {
    let root = tempfile::tempdir().unwrap();
    let mut options = super::test_smb::Options::new(USER, password());
    let server = super::test_smb::start(root.path().to_path_buf(), options.clone());
    let connection = plain(Kind::Smb, &server.address);
    whole_story_in(root.path(), &connection, "/docs/base");

    // The top shows the shares, and nothing can be put there.
    let secret = Arc::new(Secret::with_password(password()));
    let mut top = connect(&connection, &secret, "/").unwrap();
    let mut names = Vec::new();
    top.list(&RelPath::root(), &mut |entry| {
        names.push(entry.name);
        Ok(())
    })
    .unwrap();
    names.sort();
    assert_eq!(names, super::test_smb::SHARES);
    assert!(top.mkdir(&RelPath::parse("new").unwrap()).is_err());
    drop((top, server));

    // A server that can't encrypt is used only after the person agreed.
    options.encryption = false;
    let server = super::test_smb::start(root.path().to_path_buf(), options);
    let mut connection = plain(Kind::Smb, &server.address);
    connection.allow_insecure = false;
    let refused = connect(&connection, &secret, "/docs").err();
    assert_eq!(refused, Some(PlaceError::Insecure));
    connection.allow_insecure = true;
    let mut open = connect(&connection, &secret, "/docs/base").unwrap();
    let bytes = open.stat(&RelPath::parse("plain.md").unwrap()).unwrap();
    assert!(bytes.is_some());
}

#[test]
fn places_google_drive() {
    // Two folders of one name count as one.
    let server = super::test_drive::drive(&["base", "Base", "base"]);
    let connection = plain(
        Kind::GoogleDrive,
        &format!("http://127.0.0.1:{}/", server.port),
    );
    whole_story(&server, &connection, "/base");

    let token = super::google::Access::Once(password().into());
    let mut drive = super::gdrive::DriveBackend::at(&connection.address, token, "/").unwrap();
    assert_eq!(drive.account().unwrap(), "me@example.com");
    assert_eq!(drive.home().unwrap(), "/Deltos Slate");
    assert_eq!(drive.home().unwrap(), "/Deltos Slate");
    let mut names = Vec::new();
    drive.set_root("/");
    drive
        .list(&RelPath::root(), &mut |entry| {
            names.push(entry.name);
            Ok(())
        })
        .unwrap();
    names.sort();
    assert_eq!(names, ["Base", "Deltos Slate", "base"]);
    // Larger than what goes up in a single request.
    let bytes = vec![7u8; 5 * 1024 * 1024 + 3];
    let path = RelPath::parse("Deltos Slate/large's.png").unwrap();
    let upload: Upload = Box::new(std::io::Cursor::new(bytes.clone()));
    drive.write(&path, upload, bytes.len() as u64).unwrap();
    let mut back = Vec::new();
    drive.reconnect().unwrap();
    drive.read(&path, &mut back).unwrap();
    assert!(back == bytes);
}

#[test]
fn places_webdav_with_a_home_made_certificate() {
    let server = servers::webdav(true);
    let mut connection = plain(
        Kind::Webdav,
        &format!("https://127.0.0.1:{}/dav", server.port),
    );
    connection.allow_insecure = false;
    needs_trust(&server, &mut connection, IdentityKind::Certificate);
    whole_story(&server, &connection, "/base");
}

#[test]
fn places_webdav_server_going_away_mid_run() {
    let server = servers::webdav(false);
    fs::create_dir(server.root.path().join("base")).unwrap();
    let connection = plain(
        Kind::Webdav,
        &format!("http://127.0.0.1:{}/dav", server.port),
    );
    let device = Device::new(Mode::Sync, connection, "/base");
    for index in 0..20 {
        device.write(&format!("{index}.md"), &format!("text {index}"));
    }
    server.patience.store(60, Ordering::SeqCst);
    let summary = device.answer(Answer::Ask);
    assert!(
        matches!(
            summary.outcome,
            Outcome::Failed {
                needs_user: false,
                ..
            }
        ),
        "{summary:?}"
    );
    assert!(summary.sent > 0 && summary.sent < 20);
    assert_eq!(device.files().len(), 20);
    server.patience.store(-1, Ordering::SeqCst);
    device.run();
    assert_eq!(visible(&server.root.path().join("base")), device.files());
}

#[test]
fn places_sftp() {
    let ssh = servers::sftp(false);
    let mut connection = plain(Kind::Sftp, &format!("127.0.0.1:{}", ssh.server.port));
    connection.allow_insecure = false;
    needs_trust(&ssh.server, &mut connection, IdentityKind::SshHostKey);
    whole_story(&ssh.server, &connection, "/base");

    let sign_in = |key: &str, passphrase| {
        let secret = Arc::new(Secret::with_key(key, passphrase));
        connect(&connection, &secret, "/base").map(|_| ())
    };
    sign_in(&ssh.key, None).unwrap();
    sign_in(&ssh.key_with_passphrase, Some(PASSPHRASE)).unwrap();
    let error = sign_in(&ssh.key_with_passphrase, None).unwrap_err();
    assert!(error.to_string().contains("passphrase"));
    assert!(sign_in(&ssh.key_with_passphrase, Some("wrong")).is_err());
    let stranger = servers::sftp(false);
    assert_eq!(sign_in(&stranger.key, None), Err(PlaceError::SignIn));
}

/// `DELTOS_SFTP_SERVER=.../sftp-server cargo test places_openssh -- --ignored`, on Windows with the
/// one that comes with Git, which writes `C:\x` as `/c/x`.
#[test]
#[ignore = "needs OpenSSH's sftp-server"]
fn places_openssh() {
    assert!(std::env::var_os(servers::REAL_SFTP_SERVER).is_some());
    let ssh = servers::sftp(false);
    let mut connection = plain(Kind::Sftp, &format!("127.0.0.1:{}", ssh.server.port));
    connection.trusted = Some(ssh.server.fingerprint.clone());
    let root = ssh.server.root.path().to_string_lossy().replace('\\', "/");
    let root = match root.split_once(":/") {
        Some((drive, rest)) => format!("/{}/{rest}", drive.to_lowercase()),
        None => root,
    };
    whole_story(&ssh.server, &connection, &format!("{root}/base"));
}

/// SFTP and Samba servers (one folder) to try the app with, on a phone after `adb reverse tcp:PORT tcp:PORT`:
/// `DELTOS_SERVE_MINUTES=10 cargo test places_serve -- --ignored --nocapture`
#[test]
#[ignore = "serves until its time is up"]
fn places_serve() {
    let minutes: u64 = std::env::var("DELTOS_SERVE_MINUTES")
        .unwrap()
        .parse()
        .unwrap();
    let ssh = servers::sftp(false);
    fs::create_dir_all(ssh.server.root.path().join("Backups")).unwrap();
    let options = super::test_smb::Options::new(USER, password());
    let samba = super::test_smb::start(ssh.server.root.path().to_path_buf(), options);
    println!("samba {}", samba.address);
    println!("address 127.0.0.1:{}", ssh.server.port);
    println!("user {} password {}", servers::USER, password());
    println!("fingerprint {}", ssh.server.fingerprint);
    println!("folder {}", ssh.server.root.path().display());
    std::thread::sleep(std::time::Duration::from_secs(minutes * 60));
}

#[test]
fn places_sftp_that_asks_for_the_password() {
    let ssh = servers::sftp(true);
    let mut connection = plain(Kind::Sftp, &format!("127.0.0.1:{}", ssh.server.port));
    connection.trusted = Some(ssh.server.fingerprint.clone());
    let sign_in =
        |word: &str| connect(&connection, &Arc::new(Secret::with_password(word)), "/").map(|_| ());
    sign_in(password()).unwrap();
    assert_eq!(sign_in("wrong"), Err(PlaceError::SignIn));
}

#[test]
fn places_ftp() {
    let server = servers::ftp(FtpKind::Plain);
    let mut connection = plain(Kind::Ftp, &format!("127.0.0.1:{}", server.port));
    whole_story(&server, &connection, "/base");
    connection.allow_insecure = false;
    let secret = Arc::new(Secret::with_password(password()));
    assert_eq!(
        connect(&connection, &secret, "/").err(),
        Some(PlaceError::Insecure)
    );
    // Asking for encryption never falls back to none.
    connection.protection = Protection::Encrypted;
    let error = connect(&connection, &secret, "/").err().unwrap();
    assert!(matches!(error, PlaceError::Unsupported(_)), "{error}");
}

#[test]
fn places_ftp_with_old_listings() {
    let server = servers::ftp(FtpKind::PlainOld);
    let connection = plain(Kind::Ftp, &format!("127.0.0.1:{}", server.port));
    whole_story(&server, &connection, "/base");
}

#[test]
fn places_ftps() {
    for (kind, protection) in [
        (FtpKind::Explicit, Protection::Encrypted),
        (FtpKind::Implicit, Protection::EncryptedImplicit),
    ] {
        let server = servers::ftp(kind);
        let mut connection = plain(Kind::Ftp, &format!("127.0.0.1:{}", server.port));
        connection.protection = protection;
        connection.allow_insecure = false;
        needs_trust(&server, &mut connection, IdentityKind::Certificate);
        whole_story(&server, &connection, "/base");
    }
}

#[test]
fn places_nothing_is_listening() {
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let secret = Arc::new(Secret::with_password(password()));
    for (kind, address) in [
        (Kind::Webdav, format!("http://127.0.0.1:{port}")),
        (Kind::Sftp, format!("127.0.0.1:{port}")),
        (Kind::Ftp, format!("127.0.0.1:{port}")),
    ] {
        let error = connect(&plain(kind, &address), &secret, "/").err().unwrap();
        assert!(
            matches!(error, PlaceError::Unreachable(_)),
            "{kind:?} {error:?}"
        );
        assert!(!error.to_string().contains(password()));
    }
}

/// `cargo test --release places_ten_thousand -- --ignored --nocapture`
#[test]
#[ignore = "takes a while"]
fn places_ten_thousand_files() {
    let there = tempfile::tempdir().unwrap();
    let device = Device::at_folder(Mode::Sync, there.path());
    for index in 0..10_000 {
        device.write(
            &format!("{}/{}/{index}.md", index % 10, index % 97),
            &format!("# Note {index}\n\n![](a.png)\n"),
        );
    }
    for what in ["first", "nothing new", "one change"] {
        if what == "one change" {
            device.write("0/0/0.md", "changed");
        }
        let started = std::time::Instant::now();
        let summary = device.run();
        println!("{what}: {} sent in {:?}", summary.sent, started.elapsed());
    }
    let server = servers::webdav(false);
    fs::create_dir(server.root.path().join("base")).unwrap();
    let connection = plain(
        Kind::Webdav,
        &format!("http://127.0.0.1:{}/dav", server.port),
    );
    let mut other = Device::new(Mode::Sync, connection, "/base");
    std::mem::swap(&mut other.docs, &mut { device }.docs);
    for what in ["webdav first", "webdav nothing new"] {
        let started = std::time::Instant::now();
        let summary = other.run();
        println!("{what}: {} sent in {:?}", summary.sent, started.elapsed());
    }
}
