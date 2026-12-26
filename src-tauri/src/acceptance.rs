// ./src-tauri/src/acceptance.rs
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::store::CommandError;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceContext {
    pub enabled: bool,
    pub output_path: Option<String>,
    pub latency_budget_ms: Option<f64>,
}

#[tauri::command]
pub fn acceptance_context() -> AcceptanceContext {
    AcceptanceContext {
        enabled: std::env::var("MARKDOWN_DESKTOP_ACCEPTANCE").ok().as_deref() == Some("1"),
        output_path: std::env::var("MARKDOWN_DESKTOP_ACCEPTANCE_OUT").ok(),
        latency_budget_ms: std::env::var("MARKDOWN_DESKTOP_ACCEPTANCE_LATENCY_BUDGET_MS")
            .ok()
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0),
    }
}

/// Largest acceptance report accepted from the webview.
const MAX_RESULT_BYTES: usize = 4 * 1024 * 1024;

/// The bridge is compiled into release builds because the packaged acceptance
/// gate (`pnpm smoke:packaged`) drives the real binary through it. It is inert
/// unless the launching process sets `MARKDOWN_DESKTOP_ACCEPTANCE=1`, and it
/// can write exactly one file: the path in `MARKDOWN_DESKTOP_ACCEPTANCE_OUT`.
/// Whether this process was launched by the packaged acceptance script.
pub(crate) fn is_enabled() -> bool {
    acceptance_enabled(std::env::var("MARKDOWN_DESKTOP_ACCEPTANCE").ok().as_deref())
}

fn acceptance_enabled(flag: Option<&str>) -> bool {
    flag == Some("1")
}

/// Check the requested path against the launcher-configured one. The
/// configured path must itself be absolute, traversal-free, and name a
/// `.json` file inside an existing directory, so a bad environment value
/// cannot widen what the webview may write.
fn validate_output_path(
    requested: &str,
    configured: Option<&str>,
) -> Result<PathBuf, CommandError> {
    let configured = configured.ok_or_else(|| {
        CommandError::Invalid("The acceptance output path is not configured.".into())
    })?;
    if requested != configured {
        return Err(CommandError::PathDenied(
            "The acceptance output path does not match the configured value.".into(),
        ));
    }
    let path = PathBuf::from(configured);
    let has_traversal = path
        .components()
        .any(|component| matches!(component, Component::ParentDir | Component::CurDir));
    if !path.is_absolute() || has_traversal {
        return Err(CommandError::PathDenied(
            "The acceptance output path must be absolute and free of traversal.".into(),
        ));
    }
    let is_json = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"));
    if !is_json || path.file_name().is_none() {
        return Err(CommandError::PathDenied(
            "The acceptance output must be a .json file.".into(),
        ));
    }
    let parent = path.parent().ok_or_else(|| {
        CommandError::PathDenied("The acceptance output needs a parent directory.".into())
    })?;
    if !parent.is_dir() {
        return Err(CommandError::PathDenied(
            "The acceptance output directory must already exist.".into(),
        ));
    }
    if fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err(CommandError::PathDenied(
            "The acceptance output must not be a symbolic link.".into(),
        ));
    }
    Ok(path)
}

fn write_result(path: &Path, payload: &str) -> Result<(), CommandError> {
    if payload.len() > MAX_RESULT_BYTES {
        return Err(CommandError::TooLarge(
            "The acceptance report is too large.".into(),
        ));
    }
    let temp = path.with_extension("acceptance-tmp");
    fs::write(&temp, payload.as_bytes())?;
    fs::rename(&temp, path)?;
    Ok(())
}

#[tauri::command]
pub fn write_acceptance_result(output_path: String, payload: String) -> Result<(), CommandError> {
    if !is_enabled() {
        return Err(CommandError::PathDenied(
            "The acceptance bridge is not enabled for this process.".into(),
        ));
    }
    let configured = std::env::var("MARKDOWN_DESKTOP_ACCEPTANCE_OUT").ok();
    let path = validate_output_path(&output_path, configured.as_deref())?;
    write_result(&path, &payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bridge_is_enabled_only_by_an_exact_flag() {
        assert!(acceptance_enabled(Some("1")));
        for flag in [
            None,
            Some(""),
            Some("0"),
            Some("true"),
            Some("1 "),
            Some("yes"),
        ] {
            assert!(!acceptance_enabled(flag), "{flag:?}");
        }
    }

    #[test]
    fn only_the_configured_absolute_json_path_is_writable() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("result.json");
        let good_text = good.to_string_lossy().into_owned();
        assert_eq!(
            validate_output_path(&good_text, Some(&good_text)).unwrap(),
            good
        );
        // Mismatch and missing configuration.
        let other = dir.path().join("other.json").to_string_lossy().into_owned();
        assert!(validate_output_path(&other, Some(&good_text)).is_err());
        assert!(validate_output_path(&good_text, None).is_err());
        // Relative path, traversal, wrong extension, missing directory.
        assert!(validate_output_path("result.json", Some("result.json")).is_err());
        let traversal = format!("{}/../escape.json", dir.path().display());
        assert!(validate_output_path(&traversal, Some(&traversal)).is_err());
        let text = dir.path().join("result.txt").to_string_lossy().into_owned();
        assert!(validate_output_path(&text, Some(&text)).is_err());
        let missing = dir
            .path()
            .join("missing")
            .join("result.json")
            .to_string_lossy()
            .into_owned();
        assert!(validate_output_path(&missing, Some(&missing)).is_err());
    }

    #[test]
    fn results_are_written_atomically_and_size_capped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.json");
        write_result(&path, "{\"ok\":true}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"ok\":true}");
        assert!(!dir.path().join("result.acceptance-tmp").exists());
        let huge = "x".repeat(MAX_RESULT_BYTES + 1);
        assert!(matches!(
            write_result(&path, &huge),
            Err(CommandError::TooLarge(_))
        ));
    }
}
