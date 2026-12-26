//! Groups: named sets of documents that can cut across folders.
//!
//! They live in `.deltos/groups.json` inside the folder they describe, so they
//! travel with it to a backup, another computer or a synced drive, and no
//! document is ever changed to be in a group. The file holds workspace-relative
//! paths with `/`; moves and renames made in the app rewrite them.

use crate::store::CommandError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) const FOLDER: &str = ".deltos";
const FILE: &str = "groups.json";
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_GROUPS: usize = 500;
const MAX_NAME: usize = 80;
const MAX_FILES: usize = 100_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub files: BTreeSet<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Groups {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    pub groups: Vec<Group>,
}

/// One change from the library screen.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GroupChange {
    Create { name: String, files: Vec<String> },
    Rename { id: String, name: String },
    Delete { id: String },
    Add { id: String, files: Vec<String> },
    Remove { id: String, files: Vec<String> },
}

fn invalid(message: &str) -> CommandError {
    CommandError::Invalid(message.into())
}

fn path_of(root: &Path) -> PathBuf {
    root.join(FOLDER).join(FILE)
}

/// Paths are only ever compared with the listing, but keep nonsense out of the file.
fn sane(relative: &str) -> bool {
    !relative.is_empty()
        && relative.len() <= 4096
        && !relative.starts_with('/')
        && !relative.contains(['\\', '\0'])
        && relative
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".."))
}

fn checked_name(name: &str) -> Result<String, CommandError> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(invalid("Enter a name for the group."));
    }
    if name.chars().count() > MAX_NAME {
        return Err(invalid("That name is too long."));
    }
    Ok(name)
}

/// The groups of a folder. No file means no groups; a damaged one is an error,
/// so that a later change cannot silently replace it.
pub(crate) fn load(root: &Path) -> Result<Groups, CommandError> {
    let path = path_of(root);
    let size = match fs::metadata(&path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Groups::default());
        }
        Err(error) => return Err(error.into()),
    };
    if size > MAX_BYTES {
        return Err(invalid("The groups file is too large to read."));
    }
    parse(&fs::read(&path)?)
}

fn parse(bytes: &[u8]) -> Result<Groups, CommandError> {
    let mut found: Groups = serde_json::from_slice(bytes).map_err(|_| {
        invalid("The groups file (.deltos/groups.json) is damaged, so groups are not shown.")
    })?;
    found.groups.truncate(MAX_GROUPS);
    for group in &mut found.groups {
        group.files.retain(|file| sane(file));
    }
    Ok(found)
}

fn save(root: &Path, groups: &Groups) -> Result<(), CommandError> {
    let folder = root.join(FOLDER);
    // A link here would write outside the folder the person chose.
    if fs::symlink_metadata(&folder).is_ok_and(|found| !found.is_dir()) {
        return Err(invalid("Groups cannot be saved in this folder."));
    }
    fs::create_dir_all(&folder)?;
    let bytes = serde_json::to_vec_pretty(&Groups {
        version: 1,
        groups: groups.groups.clone(),
    })
    .map_err(|error| CommandError::Message(error.to_string()))?;
    let path = path_of(root);
    let _lock = crate::store::acquire_write_lock(&path);
    crate::store::atomic_write_locked(&path, &bytes)
        .map_err(|error| CommandError::Io(format!("The groups could not be saved: {error}")))
}

impl Groups {
    fn named(&self, name: &str, except: &str) -> bool {
        let wanted = name.to_lowercase();
        self.groups
            .iter()
            .any(|group| group.id != except && group.name.to_lowercase() == wanted)
    }

    fn get(&mut self, id: &str) -> Result<&mut Group, CommandError> {
        self.groups
            .iter_mut()
            .find(|group| group.id == id)
            .ok_or_else(|| invalid("That group no longer exists."))
    }

    fn apply(&mut self, change: GroupChange) -> Result<(), CommandError> {
        match change {
            GroupChange::Create { name, files } => {
                let name = checked_name(&name)?;
                if self.named(&name, "") {
                    return Err(invalid("There is already a group with that name."));
                }
                if self.groups.len() >= MAX_GROUPS {
                    return Err(invalid("There are too many groups already."));
                }
                self.groups.push(Group {
                    id: uuid::Uuid::new_v4().to_string(),
                    name,
                    files: files.into_iter().filter(|file| sane(file)).collect(),
                });
            }
            GroupChange::Rename { id, name } => {
                let name = checked_name(&name)?;
                if self.named(&name, &id) {
                    return Err(invalid("There is already a group with that name."));
                }
                self.get(&id)?.name = name;
            }
            GroupChange::Delete { id } => self.groups.retain(|group| group.id != id),
            GroupChange::Add { id, files } => {
                let group = self.get(&id)?;
                group
                    .files
                    .extend(files.into_iter().filter(|file| sane(file)));
                if group.files.len() > MAX_FILES {
                    return Err(invalid("That group is full."));
                }
            }
            GroupChange::Remove { id, files } => {
                let group = self.get(&id)?;
                for file in &files {
                    group.files.remove(file);
                }
            }
        }
        Ok(())
    }

    /// Follow entries (files or whole folders) that moved. True when anything changed.
    fn follow(&mut self, moves: &[(String, String)]) -> bool {
        let mut changed = false;
        for group in &mut self.groups {
            let next: BTreeSet<String> = group
                .files
                .iter()
                .map(|file| {
                    moves
                        .iter()
                        .find_map(|(from, to)| {
                            let rest = file.strip_prefix(from.as_str())?;
                            (rest.is_empty() || rest.starts_with('/'))
                                .then(|| format!("{to}{rest}"))
                        })
                        .unwrap_or_else(|| file.clone())
                })
                .collect();
            if next != group.files {
                group.files = next;
                changed = true;
            }
        }
        changed
    }
}

pub(crate) fn change(root: &Path, change: GroupChange) -> Result<Vec<Group>, CommandError> {
    let mut groups = load(root)?;
    groups.apply(change)?;
    save(root, &groups)?;
    Ok(groups.groups)
}

/// Keep documents in their groups after a move. Never fails the move itself.
pub(crate) fn follow_moves(root: &Path, moves: &[(String, String)]) {
    let result = load(root).and_then(|mut groups| {
        if groups.follow(moves) {
            save(root, &groups)
        } else {
            Ok(())
        }
    });
    if let Err(error) = result {
        tauri_plugin_log::log::warn!("groups did not follow a move: {error}");
    }
}

/// Two devices changed the groups: keep every group and every membership of both.
/// `ours` wins a name. Used by sync instead of keeping two copies of the file.
pub(crate) fn merge(ours: &[u8], theirs: &[u8]) -> Result<Vec<u8>, CommandError> {
    let mut merged = parse(ours)?;
    for group in parse(theirs)?.groups {
        if let Some(same) = merged.groups.iter_mut().find(|own| own.id == group.id) {
            same.files.extend(group.files);
        } else if let Some(same) = merged
            .groups
            .iter_mut()
            .find(|own| own.name.to_lowercase() == group.name.to_lowercase())
        {
            same.files.extend(group.files);
        } else {
            merged.groups.push(group);
        }
    }
    merged.version = 1;
    serde_json::to_vec_pretty(&merged).map_err(|error| CommandError::Message(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create(root: &Path, name: &str, files: &[&str]) -> Vec<Group> {
        change(
            root,
            GroupChange::Create {
                name: name.into(),
                files: files.iter().map(|file| (*file).to_owned()).collect(),
            },
        )
        .unwrap()
    }

    #[test]
    fn groups_are_kept_beside_the_documents_and_follow_moves() {
        let root = tempfile::tempdir().unwrap();
        assert!(load(root.path()).unwrap().groups.is_empty());
        create(
            root.path(),
            "  Work   trips ",
            &["a.md", "trip/b.md", "../x.md", "/etc/passwd"],
        );
        let groups = load(root.path()).unwrap().groups;
        assert_eq!(groups[0].name, "Work trips");
        assert_eq!(groups[0].files.len(), 2, "outside paths are refused");
        follow_moves(
            root.path(),
            &[
                ("trip".into(), "old/trip".into()),
                ("a.md".into(), "c.md".into()),
            ],
        );
        let files = &load(root.path()).unwrap().groups[0].files;
        assert!(
            files.contains("old/trip/b.md") && files.contains("c.md"),
            "{files:?}"
        );
        // A name that merely starts the same did not move.
        create(root.path(), "Two", &["trip2/b.md"]);
        follow_moves(root.path(), &[("trip".into(), "z".into())]);
        assert!(
            load(root.path()).unwrap().groups[1]
                .files
                .contains("trip2/b.md")
        );
    }

    #[test]
    fn names_are_unique_and_a_damaged_file_is_not_replaced() {
        let root = tempfile::tempdir().unwrap();
        create(root.path(), "Ideas", &[]);
        let again = GroupChange::Create {
            name: "ideas".into(),
            files: vec![],
        };
        assert!(change(root.path(), again.clone()).is_err());
        fs::write(path_of(root.path()), "{broken").unwrap();
        assert!(change(root.path(), again).is_err());
        assert_eq!(fs::read_to_string(path_of(root.path())).unwrap(), "{broken");
    }

    #[test]
    fn merging_loses_nothing() {
        let one = tempfile::tempdir().unwrap();
        let two = tempfile::tempdir().unwrap();
        create(one.path(), "Shared", &["a.md"]);
        create(two.path(), "shared", &["b.md"]);
        create(two.path(), "Other", &["c.md"]);
        let merged = merge(
            &fs::read(path_of(one.path())).unwrap(),
            &fs::read(path_of(two.path())).unwrap(),
        )
        .unwrap();
        let merged = parse(&merged).unwrap().groups;
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].files.len(), 2);
    }
}
