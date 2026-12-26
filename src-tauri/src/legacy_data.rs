//! ./src-tauri/src/legacy_data.rs
//! Carry settings over from "Markdown Desktop", the app's former name.
//!
//! The data folder is named after the bundle identifier, which changed with the
//! name. On the first start under the new one, the old folder (settings, reading
//! positions, unsaved-edit recovery, search indexes) is **copied**: an older
//! version that is still installed keeps its own. The copy is made beside the
//! final folder and renamed into place, so an interrupted one starts over.
//!
//! The Windows setup does the same before it removes the old version
//! (`windows/hooks.nsh`), because that version's uninstaller deletes its data.

use std::fs;
use std::path::{Path, PathBuf};

const OLD_IDENTIFIER: &str = "com.markdownnative.desktop";
const IDENTIFIER: &str = "com.deltos.slate";

/// Folders that hold per-app data. These match Tauri's `app_data_dir` and
/// `app_config_dir`, which need a running app that already uses them.
fn data_roots() -> Vec<PathBuf> {
    let var = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    if cfg!(windows) {
        return var("APPDATA").into_iter().collect();
    }
    let Some(home) = var("HOME") else {
        return Vec::new();
    };
    if cfg!(target_os = "macos") {
        return vec![home.join("Library/Application Support")];
    }
    vec![
        var("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share")),
        var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")),
    ]
}

/// Best effort: without the old settings the app starts with its defaults.
pub fn adopt() {
    for root in data_roots() {
        let _ = adopt_in(&root);
    }
}

fn adopt_in(root: &Path) -> std::io::Result<bool> {
    let (old, new) = (root.join(OLD_IDENTIFIER), root.join(IDENTIFIER));
    if new.exists() || !old.is_dir() {
        return Ok(false);
    }
    let staging = root.join(format!("{IDENTIFIER}.importing-{}", std::process::id()));
    let copied = copy_tree(&old, &staging).and_then(|()| fs::rename(&staging, &new));
    if copied.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    copied.map(|()| true)
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_are_copied_once_and_left_in_place() {
        let root = tempfile::tempdir().unwrap();
        assert!(!adopt_in(root.path()).unwrap());

        let old = root.path().join(OLD_IDENTIFIER);
        fs::create_dir_all(old.join("recovery")).unwrap();
        fs::write(old.join("app-settings.json"), "old").unwrap();
        fs::write(old.join("recovery/draft.json"), "draft").unwrap();
        assert!(adopt_in(root.path()).unwrap());

        let new = root.path().join(IDENTIFIER);
        assert_eq!(
            fs::read_to_string(new.join("recovery/draft.json")).unwrap(),
            "draft"
        );
        assert!(old.join("app-settings.json").is_file());

        // Settings made under the new name are never replaced.
        fs::write(new.join("app-settings.json"), "new").unwrap();
        assert!(!adopt_in(root.path()).unwrap());
        assert_eq!(
            fs::read_to_string(new.join("app-settings.json")).unwrap(),
            "new"
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
    }

    #[test]
    fn the_identifier_matches_the_bundle() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["identifier"], IDENTIFIER);
    }
}
