//! Filesystem-only diagnostics. Never format HTML or mutate render caches.
use crate::model::{Issue, SourceMap};
use crate::store::{CommandError, SharedState, lint_context};
use tauri::State;

/// Upper bound on link/image spans accepted for one reference lint.
const MAX_REFERENCE_SPANS: usize = 250_000;

#[tauri::command]
pub async fn lint_document_references(
    state: State<'_, SharedState>,
    document_id: String,
    source_map: SourceMap,
    profile: String,
    compatibility_target: String,
) -> Result<Vec<Issue>, CommandError> {
    let context = lint_context(state.inner(), &document_id)
        .ok_or_else(|| CommandError::NotOpen("Document is no longer open".into()))?;
    // The webview sends only the link and image spans (see `lintDocumentReferences`
    // in ipc.ts), so this bound counts references, not every mapped node. It used
    // to cap the whole map (about 2 MiB of Markdown); now it takes a quarter of
    // a million links and images before the lint is skipped.
    if source_map.version != 1 || source_map.spans.len() > MAX_REFERENCE_SPANS {
        return Err(CommandError::Message(
            "Invalid or oversized reference map".into(),
        ));
    }
    let target =
        crate::markdown::normalize_compatibility_target(Some(&compatibility_target)).to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        crate::markdown::lint_local_references(
            &context.0,
            &source_map,
            &profile,
            &target,
            context.1.as_deref(),
        )
    })
    .await
    .map_err(|_| CommandError::Message("Reference diagnostics worker stopped".into()))
}
