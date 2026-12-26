//! Collect the images a document uses and pack them with it (Slate and TextPack).
//!
//! The source on disk is never touched: destinations are rewritten in a copy,
//! by byte range, so everything that is not an image path stays identical.

use crate::asset_ops::{image_target_byte_range, local_asset_candidate, safe_asset_stem};
use crate::markdown;
use crate::store::{self, CommandError, PathGrantKind, SharedState, StoredDocument};
use crate::textpack;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

const IMAGES_FOLDER: &str = "assets";
/// Bound on the images of one bundle; they are assembled in memory.
const MAX_BUNDLE_IMAGE_BYTES: usize = 256 * 1024 * 1024;
const MAX_REMOTE_IMAGES: usize = 200;

/// What went into a bundle, and what could not.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BundleReport {
    pub embedded: usize,
    /// `target (reason)` for every image that stayed a plain link.
    pub skipped: Vec<String>,
}

enum Origin {
    Local(PathBuf),
    Remote(String),
}

struct ImageUse {
    target: String,
    /// Where the destination is written, or `None` when it cannot be patched.
    range: Option<(usize, usize)>,
    origin: Origin,
}

pub(crate) struct Bundle {
    pub(crate) source: String,
    pub(crate) assets: Vec<(String, Vec<u8>)>,
    pub(crate) report: BundleReport,
}

fn is_remote(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

/// Byte range of a link or image destination: inline Markdown, a raw HTML tag,
/// or the definition a reference-style link points at.
pub(crate) fn destination_range(
    source: &str,
    span: &crate::model::MappedSpan,
    target: &str,
) -> Option<(usize, usize)> {
    let raw = source.get(span.source_byte_start..span.source_byte_end)?;
    if span.kind == "link" {
        // The label may hold an image with a destination of its own, so the
        // link's destination is the one after the last `](`.
        let tail = raw.rfind("](").map(|at| at + 2);
        if let Some(at) = tail.and_then(|at| Some(at + raw[at..].find(target)?)) {
            let start = span.source_byte_start + at;
            return Some((start, start + target.len()));
        }
    } else if let Some(range) = image_target_byte_range(source, span, target) {
        return Some(range);
    }
    if raw.trim_start().starts_with('<') {
        return ['"', '\'']
            .iter()
            .find_map(|quote| raw.find(&format!("{quote}{target}{quote}")))
            .map(|at| {
                let start = span.source_byte_start + at + 1;
                (start, start + target.len())
            });
    }
    // Reference definition: `[label]: target "title"` on a line of its own.
    let mut offset = 0;
    for line in source.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let indent = line.len() - trimmed.len();
        if indent <= 3
            && trimmed.starts_with('[')
            && let Some(close) = trimmed.find("]:")
        {
            let rest = &trimmed[close + 2..];
            let value = rest.trim_start().trim_start_matches('<');
            let ends_cleanly = value.strip_prefix(target).is_some_and(|tail| {
                tail.is_empty() || tail.starts_with([' ', '\t', '\r', '\n', '>'])
            });
            if ends_cleanly {
                let start = offset + line.len() - value.len();
                return Some((start, start + target.len()));
            }
        }
        offset += line.len();
    }
    None
}

fn image_uses(
    record: &StoredDocument,
    source: &str,
    profile: &str,
    workspace_root: Option<&Path>,
    report: &mut BundleReport,
) -> Vec<ImageUse> {
    let document_dir = record.path.parent().unwrap_or(Path::new("."));
    let rendered = markdown::render(source, profile);
    let mut uses = Vec::new();
    let mut ranges = HashSet::new();
    for span in rendered
        .source_map
        .spans
        .iter()
        .filter(|span| matches!(span.kind.as_str(), "image" | "html_image"))
    {
        let Some(raw) = span.attrs.get("src").and_then(|value| value.as_str()) else {
            continue;
        };
        let origin = if is_remote(raw) {
            Origin::Remote(raw.to_owned())
        } else if store::is_non_local_reference(raw) {
            continue; // Already inline (`data:`) or not an image location.
        } else {
            match local_asset_candidate(document_dir, workspace_root, raw) {
                Some(path) => Origin::Local(path),
                None => {
                    report
                        .skipped
                        .push(format!("{raw} (outside the opened folder)"));
                    continue;
                }
            }
        };
        let target = match origin {
            Origin::Remote(_) => raw,
            Origin::Local(_) => raw.split(['#', '?']).next().unwrap_or(raw).trim(),
        };
        let range = destination_range(source, span, target);
        // Two images can share one reference definition: patch it once.
        if range.is_none_or(|range| ranges.insert(range)) {
            uses.push(ImageUse {
                target: target.to_owned(),
                range,
                origin,
            });
        }
    }
    uses
}

fn extension_for_mime(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" | "image/apng" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        _ => return None,
    })
}

fn read_local(path: &Path, authorized: &Path) -> Result<(String, Vec<u8>), String> {
    let canonical = fs::canonicalize(path).map_err(|_| "file not found".to_owned())?;
    let root = fs::canonicalize(authorized).map_err(|error| error.to_string())?;
    if !canonical.starts_with(root) {
        return Err("outside the opened folder".into());
    }
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif" | "svg"
    ) {
        return Err("not a supported image type".into());
    }
    let length = fs::metadata(&canonical)
        .map_err(|error| error.to_string())?
        .len();
    if length > crate::asset_ops::MAX_IMAGE_BYTES {
        return Err("larger than 20 MB".into());
    }
    let bytes = fs::read(&canonical).map_err(|error| error.to_string())?;
    Ok((extension, bytes))
}

fn unique_name(stem: &str, extension: &str, taken: &mut HashSet<String>) -> String {
    let stem = safe_asset_stem(stem);
    let mut name = format!("{IMAGES_FOLDER}/{stem}.{extension}");
    let mut suffix = 2;
    while !taken.insert(name.to_lowercase()) {
        name = format!("{IMAGES_FOLDER}/{stem}-{suffix}.{extension}");
        suffix += 1;
    }
    name
}

/// Build the bundle. `remote` holds the images already downloaded, by URL; a
/// URL that is not in it stays a link and is reported.
pub(crate) fn collect(
    record: &StoredDocument,
    source: &str,
    profile: &str,
    workspace_root: Option<&Path>,
    remote: &HashMap<String, Result<(String, Vec<u8>), String>>,
) -> Bundle {
    let mut report = BundleReport::default();
    let document_dir = record.path.parent().unwrap_or(Path::new("."));
    let authorized = workspace_root.unwrap_or(document_dir);
    let mut assets: Vec<(String, Vec<u8>)> = Vec::new();
    let mut taken = HashSet::new();
    let mut names: HashMap<String, String> = HashMap::new();
    let mut total = 0;
    let mut replacements = Vec::new();
    for image in image_uses(record, source, profile, workspace_root, &mut report) {
        let (key, stem) = match &image.origin {
            Origin::Local(path) => (
                path.to_string_lossy().into_owned(),
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            ),
            Origin::Remote(url) => (url.clone(), remote_stem(url)),
        };
        let name = if let Some(name) = names.get(&key) {
            name.clone()
        } else {
            let loaded = match &image.origin {
                Origin::Local(path) => read_local(path, authorized),
                Origin::Remote(url) => remote
                    .get(url)
                    .cloned()
                    .unwrap_or_else(|| Err("still online".into())),
            };
            let (extension, bytes) = match loaded {
                Ok(loaded) => loaded,
                Err(reason) => {
                    report.skipped.push(format!("{} ({reason})", image.target));
                    continue;
                }
            };
            total += bytes.len();
            if total > MAX_BUNDLE_IMAGE_BYTES {
                report
                    .skipped
                    .push(format!("{} (bundle would exceed 256 MB)", image.target));
                total -= bytes.len();
                continue;
            }
            if image.range.is_none() {
                report
                    .skipped
                    .push(format!("{} (link could not be rewritten)", image.target));
                continue;
            }
            let name = unique_name(&stem, &extension, &mut taken);
            assets.push((name.clone(), bytes));
            names.insert(key, name.clone());
            name
        };
        if let Some((from, to)) = image.range {
            replacements.push((from, to, store::markdown_destination_path(&name)));
        }
    }
    let mut packed = source.to_owned();
    replacements.sort_by_key(|(from, _, _)| std::cmp::Reverse(*from));
    for (from, to, name) in replacements {
        packed.replace_range(from..to, &name);
    }
    report.embedded = assets.len();
    Bundle {
        source: packed,
        assets,
        report,
    }
}

fn remote_stem(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|url| {
            let last = url.path_segments()?.next_back()?.to_owned();
            Some(
                last.rsplit_once('.')
                    .map_or(last.clone(), |(stem, _)| stem.to_owned()),
            )
        })
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "image".into())
}

/// Encode a document and its images for `target` (`.slate` or `.textpack`). The text is UTF-8.
pub(crate) fn pack_bytes(target: &Path, bundle: &Bundle) -> Result<Vec<u8>, CommandError> {
    textpack::build_for(target, bundle.source.as_bytes(), &bundle.assets)
}

/// Export the current text and its images as one `.slate` or `.textpack` file. The open
/// document keeps its own path; this writes a copy.
#[tauri::command]
pub async fn export_textpack(
    app: AppHandle,
    state: State<'_, SharedState>,
    document_id: String,
    path_grant: String,
    source: String,
    include_remote: bool,
    profile: Option<String>,
) -> Result<BundleReport, CommandError> {
    let target = store::take_path_grant(state.inner(), path_grant, PathGrantKind::Export)?;
    let record = store::document_record(state.inner(), &document_id)?;
    let root = store::explicit_workspace_root(state.inner(), &record);
    let profile = profile.unwrap_or_else(|| "github".into());
    let mut remote = HashMap::new();
    if include_remote {
        let urls = {
            let (record, source, profile, root) = (
                record.clone(),
                source.clone(),
                profile.clone(),
                root.clone(),
            );
            store::run_blocking(move || {
                let mut seen = HashSet::new();
                let uses = image_uses(
                    &record,
                    &source,
                    &profile,
                    root.as_deref(),
                    &mut BundleReport::default(),
                );
                Ok(uses
                    .into_iter()
                    .filter_map(|image| match image.origin {
                        Origin::Remote(url) if seen.insert(url.clone()) => Some(url),
                        _ => None,
                    })
                    .take(MAX_REMOTE_IMAGES)
                    .collect::<Vec<_>>())
            })
            .await?
        };
        // A few at a time: quick for badge-heavy READMEs, gentle on hosts.
        for batch in urls.chunks(6) {
            let tasks: Vec<_> = batch
                .iter()
                .map(|url| {
                    let url = url.clone();
                    tauri::async_runtime::spawn(async move {
                        let fetched = store::fetch_remote_image(url.clone()).await;
                        let image =
                            fetched
                                .map_err(|error| error.to_string())
                                .and_then(|(mime, bytes)| {
                                    extension_for_mime(&mime)
                                        .map(|extension| (extension.to_owned(), bytes))
                                        .ok_or_else(|| "unsupported image type".to_owned())
                                });
                        (url, image)
                    })
                })
                .collect();
            for task in tasks {
                if let Ok((url, image)) = task.await {
                    remote.insert(url, image);
                }
            }
        }
    }
    store::run_blocking(move || {
        let bundle = collect(&record, &source, &profile, root.as_deref(), &remote);
        let bytes = pack_bytes(&target, &bundle)?;
        store::write_export_target(&app, &target, &bytes)?;
        Ok(bundle.report)
    })
    .await
}

/// Write a finished text export (HTML) to a location the user picked.
#[tauri::command]
pub async fn write_text_export(
    app: AppHandle,
    path_grant: String,
    contents: String,
) -> Result<(), CommandError> {
    store::run_blocking(move || {
        let state = app.state::<SharedState>();
        let target = store::take_path_grant(state.inner(), path_grant, PathGrantKind::Export)?;
        store::write_export_target(&app, &target, contents.as_bytes())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn record(path: PathBuf) -> StoredDocument {
        StoredDocument {
            id: "doc".into(),
            path,
            workspace_id: None,
            encoding: "UTF-8".into(),
            bom: false,
            line_ending: "LF".into(),
            final_newline: true,
            newline_sequences: vec![],
        }
    }

    #[test]
    fn every_way_to_write_an_image_is_embedded_and_nothing_else_changes() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("pics/deep")).unwrap();
        for name in [
            "pics/a one.png",
            "pics/b.png",
            "pics/deep/b.png",
            "pics/c.svg",
        ] {
            fs::write(dir.path().join(name), name.as_bytes()).unwrap();
        }
        let source = "# T\n\npics/b.png stays text\n\n\
            ![a](pics/a%20one.png \"title\") ![again](<pics/a%20one.png>)\n\n\
            <img src=\"pics/b.png\" width=\"40\">\n\n\
            ![deep][ref]\n\n![c](pics/c.svg)\n\n\
            ![gone](pics/missing.png) ![net](https://example.com/logo.png)\n\n\
            [ref]: pics/deep/b.png \"t\"\n";
        let bundle = collect(
            &record(dir.path().join("t.md")),
            source,
            "github",
            None,
            &HashMap::new(),
        );
        assert_eq!(
            bundle.source,
            "# T\n\npics/b.png stays text\n\n\
            ![a](assets/a%20one.png \"title\") ![again](<assets/a%20one.png>)\n\n\
            <img src=\"assets/b-2.png\" width=\"40\">\n\n\
            ![deep][ref]\n\n![c](assets/c.svg)\n\n\
            ![gone](pics/missing.png) ![net](https://example.com/logo.png)\n\n\
            [ref]: assets/b.png \"t\"\n"
        );
        assert_eq!(bundle.report.embedded, 4, "{:?}", bundle.report);
        assert_eq!(bundle.report.skipped.len(), 2, "{:?}", bundle.report);
    }

    #[test]
    fn downloaded_images_become_local_and_images_outside_the_folder_do_not() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("docs")).unwrap();
        fs::write(dir.path().join("secret.png"), b"no").unwrap();
        let url = "https://example.com/i/logo.png?x=1";
        let remote = HashMap::from([(url.to_owned(), Ok(("png".to_owned(), b"net".to_vec())))]);
        let bundle = collect(
            &record(dir.path().join("docs/t.md")),
            &format!("![l]({url}) ![s](../secret.png)\n"),
            "github",
            None,
            &remote,
        );
        assert_eq!(bundle.source, "![l](assets/logo.png) ![s](../secret.png)\n");
        assert_eq!(
            bundle.assets,
            [("assets/logo.png".to_owned(), b"net".to_vec())]
        );
        assert_eq!(bundle.report.skipped.len(), 1);
    }
}
