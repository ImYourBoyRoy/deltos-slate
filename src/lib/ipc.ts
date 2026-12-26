import type { BulkChange, GroupChange, LibraryGroup, LibraryListing } from './library-manager';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { decodeOpenedDocumentFrame, decodeRenderedSourceFrame, isFrameBuffer } from './rendered-frame';
import { spanTableFor } from './span-table';
import type {
  AssetResult,
  ConsolidateAssetsResult,
  DroppedImageInfo,
  StagedAssetResult,
  ConflictResult,
  OpenedDocument,
  PathGrant,
  RecoveryInfo,
  RecoverySnapshot,
  RenderedSource,
  SourceMap,
  Issue,
  SaveResult,
  SearchResult,
  WorkspaceInfo,
  CompatibilityTarget,
  OllamaDiscovery,
  OllamaFeedback,
  OllamaGenerationOptions,
  OllamaModelTest,
  BundleReport,
  FileChange,
  StorageLocation,
} from './types';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function completeShutdown() { return invoke<void>('complete_shutdown'); }
export function setUpdateShutdownApproval(approved: boolean) { return invoke<void>('set_update_shutdown_approval', { approved }); }

export function validateReferenceEdit(source: string, edit: { occurrenceFrom: number; occurrenceTo: number; definitionFrom: number; definitionTo: number; label: string }) {
  return invoke<boolean>('validate_reference_edit', { source, edit });
}

/**
 * Native render commands answer with one binary `MDRF` frame (see
 * rendered-frame.ts). A plain object is accepted too: simulated IPC in browser
 * fixtures and older native builds hand back JSON-shaped values, and those
 * keep working through the same call sites.
 */
function openedFrom(result: unknown): OpenedDocument {
  return isFrameBuffer(result) ? decodeOpenedDocumentFrame(result) : result as OpenedDocument;
}

function renderedFrom(result: unknown): RenderedSource {
  return isFrameBuffer(result) ? decodeRenderedSourceFrame(result) : result as RenderedSource;
}

/** Only link and image spans matter to the native reference lint; send just those. */
function referenceSpans(sourceMap: SourceMap) {
  const table = spanTableFor(sourceMap);
  const spans = [];
  for (const kind of ['link', 'image']) {
    for (const index of table.indicesOfKind(kind)) {
      const span = table.spanAt(index);
      spans.push({ mapId: span.mapId, kind: span.kind, sourceByteStart: span.sourceByteStart, sourceByteEnd: span.sourceByteEnd, attrs: span.attrs });
    }
  }
  return spans;
}

export function lintDocumentReferences(documentId: string, sourceMap: SourceMap, profile: string, compatibilityTarget: CompatibilityTarget) {
  return invoke<Issue[]>('lint_document_references', {
    documentId,
    sourceMap: { version: sourceMap.version, sourceHash: sourceMap.sourceHash, spans: referenceSpans(sourceMap) },
    profile,
    compatibilityTarget,
  });
}

/** `location` (from `listStorageLocations`) is where the dialog starts. */
export function pickMarkdownPath(location?: string) {
  return invoke<PathGrant | null>('pick_markdown_path', { location });
}

export function pickWorkspacePath(location?: string) {
  return invoke<PathGrant | null>('pick_workspace_path', { location });
}

/** Folders of installed cloud storage apps. Phones reach theirs through the system picker. */
export function listStorageLocations() {
  return invoke<StorageLocation[]>('list_storage_locations');
}

/** Creates the document, and its folder when that does not exist yet. */
export function createWorkspaceFile(workspaceId: string, folder: string, name: string, source: string) {
  return invoke<FileChange>('create_workspace_file', { workspaceId, folder, name, source });
}

export function duplicateWorkspaceFile(workspaceId: string, relativePath: string) {
  return invoke<FileChange>('duplicate_workspace_file', { workspaceId, relativePath });
}

/** Rename or move; links in the workspace follow. Unsaved documents are never rewritten on disk. */
export function moveWorkspaceEntry(workspaceId: string, relativePath: string, target: { newName?: string; newFolder?: string }, unsavedDocumentIds: string[]) {
  return invoke<FileChange>('move_workspace_entry', { workspaceId, relativePath, ...target, unsavedDocumentIds });
}

export function moveWorkspaceEntries(workspaceId: string, relativePaths: string[], newFolder: string, unsavedDocumentIds: string[]) {
  return invoke<BulkChange>('move_workspace_entries', { workspaceId, relativePaths, newFolder, unsavedDocumentIds });
}

export function trashWorkspaceEntries(workspaceId: string, relativePaths: string[]) {
  return invoke<BulkChange>('trash_workspace_entries', { workspaceId, relativePaths });
}

export function createWorkspaceFolder(workspaceId: string, folder: string) {
  return invoke<string>('create_workspace_folder', { workspaceId, folder });
}

/** True once when the app was opened with "New note" on its icon (Android). */
export function takeQuickNote() {
  return invoke<boolean>('take_quick_note');
}

/** Bring up the on-screen keyboard for the field that has the focus. */
export function showKeyboard() {
  return invoke<void>('show_keyboard');
}

/** Every document of the folder with its title, first words, tags and groups. */
export function listLibrary(workspaceId: string) {
  return invoke<LibraryListing>('list_library', { workspaceId });
}

/** Workspace-relative paths of documents whose text matches, best first. */
export function matchLibrary(workspaceId: string, query: string) {
  return invoke<string[]>('match_library', { workspaceId, query });
}

export function changeGroups(workspaceId: string, change: GroupChange) {
  return invoke<LibraryGroup[]>('change_groups', { workspaceId, change });
}

export function trashWorkspaceEntry(workspaceId: string, relativePath: string) {
  return invoke<void>('trash_workspace_entry', { workspaceId, relativePath });
}

export function revealWorkspaceEntry(workspaceId: string, relativePath: string) {
  return invoke<void>('reveal_workspace_entry', { workspaceId, relativePath });
}

export function pickExportPath(fileName: string, format: 'slate' | 'textpack' | 'html') {
  return invoke<PathGrant | null>('pick_export_path', { fileName, format });
}

export function exportTextpack(documentId: string, pathGrant: string, source: string, includeRemote: boolean, profile: string) {
  return invoke<BundleReport>('export_textpack', { documentId, pathGrant, source, includeRemote, profile });
}

export function writeTextExport(pathGrant: string, contents: string) {
  return invoke<void>('write_text_export', { pathGrant, contents });
}

export function pickImportPath(kind: 'html' | 'docx') {
  return invoke<PathGrant | null>('pick_import_path', { kind });
}

export interface ConvertedInfo {
  /** An unsaved document that holds the converted pictures. */
  documentId: string;
  name: string;
  kind: string;
  title: string;
  markdown: string;
  /** What could not be carried over, in plain words. */
  notes: string[];
}

export type ImportedFile =
  | ({ type: 'document' } & ConvertedInfo)
  | { type: 'html'; name: string; html: string }
  | { type: 'google'; name: string; link: string };

/** Read and convert the file behind an `import` grant. Contacts nothing on the network. */
export function convertImport(token: string) {
  return invoke<ImportedFile>('convert_import', { token });
}

/** Download a Google document shared by link. Only for the button that says so. */
export function convertGoogleLink(link: string) {
  return invoke<ConvertedInfo>('convert_google_link', { link });
}

export function stageConvertedHtml(name: string, markdown: string, images: { name: string; base64: string }[], notes: string[]) {
  return invoke<ConvertedInfo>('stage_converted_html', { name, markdown, images, notes });
}

export function openConverted(documentId: string, profile: string, compatibilityTarget: CompatibilityTarget) {
  return invoke<ArrayBuffer | OpenedDocument>('open_converted', { documentId, profile, compatibilityTarget }).then(openedFrom);
}

/** `null` when the user cancelled. */
export function saveConverted(documentId: string, format: 'slate' | 'md') {
  return invoke<PathGrant | null>('save_converted', { documentId, format });
}

export function discardConverted(documentId: string) {
  return invoke<void>('discard_converted', { documentId });
}

export function pickImagePath() {
  return invoke<PathGrant | null>('pick_image_path');
}

export function pickSavePath(fileName: string) {
  return invoke<PathGrant | null>('pick_save_path', { fileName });
}

export function validateRecentDocumentPaths(paths: string[]) {
  return invoke<string[]>('validate_recent_document_paths', { paths });
}

export function issueRecentDocumentGrant(path: string) {
  return invoke<PathGrant | null>('issue_recent_document_grant', { path });
}

/** Phones: the grant for the document the reader was in before the app process ended, or null. */
export function resumeLastDocumentGrant() {
  return invoke<PathGrant | null>('resume_last_document');
}

/** Point "resume on launch" at a remembered document, or clear it (the reader closed the last one). */
export function setResumeDocument(path: string | null) {
  return invoke<void>('set_resume_document', { path });
}

export function openDocumentGrant(token: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('open_document_grant', { token, profile, compatibilityTarget }).then(openedFrom);
}

export function createUntitledDocument(profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme', source?: string) {
  return invoke<ArrayBuffer | OpenedDocument>('create_untitled_document', { profile, compatibilityTarget, source }).then(openedFrom);
}

export function readDocument(documentId: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('read_document', { documentId, profile, compatibilityTarget }).then(openedFrom);
}

export function openWorkspaceDocument(workspaceId: string, relativePath: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('open_workspace_document', { workspaceId, relativePath, profile, compatibilityTarget }).then(openedFrom);
}

export function openDocumentLink(documentId: string, target: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('open_document_link', { documentId, target, profile, compatibilityTarget }).then(openedFrom);
}

export interface RenderSourceOptions {
  /** Skip filesystem metadata checks while the user is typing. */
  skipFilesystemLint?: boolean;
}

export function renderSource(
  source: string,
  profile = 'github',
  documentId?: string,
  compatibilityTarget: CompatibilityTarget = 'githubReadme',
  options?: RenderSourceOptions,
) {
  return invoke<ArrayBuffer | RenderedSource>('render_source', {
    source,
    profile,
    documentId,
    compatibilityTarget,
    skipFilesystemLint: options?.skipFilesystemLint ?? false,
  }).then(renderedFrom);
}

export function saveDocument(documentId: string, expectedRevision: string, source: string) {
  return invoke<SaveResult>('save_document', { documentId, expectedRevision, source });
}

/** An earlier text of a saved document; `savedAt` (milliseconds) is also its id. */
export interface VersionInfo { savedAt: number; bytes: number }

export function listVersions(documentId: string) {
  return invoke<VersionInfo[]>('list_versions', { documentId });
}

export function readVersion(documentId: string, savedAt: number) {
  return invoke<string>('read_version', { documentId, savedAt });
}

export function keepVersion(documentId: string, source: string) {
  return invoke<void>('keep_version', { documentId, source });
}

export function deleteVersions(documentId: string) {
  return invoke<void>('delete_versions', { documentId });
}

export function openWorkspaceGrant(token: string, maxDepth = 3) {
  return invoke<WorkspaceInfo>('open_workspace_grant', { token, maxDepth });
}

export function refreshWorkspace(workspaceId: string, maxDepth: number) {
  return invoke<WorkspaceInfo>('refresh_workspace', { workspaceId, maxDepth });
}

export function searchWorkspace(workspaceId: string, query: string) {
  return invoke<SearchResult[]>('search_workspace', { workspaceId, query });
}

export function resolveAsset(documentId: string, target: string) {
  return invoke<AssetResult>('resolve_asset', { documentId, target });
}

export function documentBacklinks(workspaceId: string, documentId: string) {
  return invoke<SearchResult[]>('document_backlinks', { workspaceId, documentId });
}

export function resolveMediaAsset(documentId: string, target: string) {
  return invoke<AssetResult>('resolve_media_asset', { documentId, target });
}

export function revealAsset(documentId: string, target: string) {
  return invoke<void>('reveal_asset', { documentId, target });
}

export function fetchRemoteAsset(url: string) {
  return invoke<AssetResult>('fetch_remote_asset', { url });
}

export function fetchRemoteMedia(url: string) {
  return invoke<AssetResult>('fetch_remote_media', { url });
}

export function saveRecovery(
  documentId: string,
  source: string,
  baseRevision: string,
) {
  return invoke<void>('save_recovery', { documentId, source, baseRevision });
}

export function clearRecovery(documentId: string) {
  return invoke<void>('clear_recovery', { documentId });
}

export function listRecovery() {
  return invoke<RecoveryInfo[]>('list_recovery');
}

export function readRecovery(documentId: string) {
  return invoke<RecoverySnapshot>('read_recovery', { documentId });
}

export function restoreRecovery(documentId: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('restore_recovery', { documentId, profile, compatibilityTarget }).then(openedFrom);
}

export function discardRecovery(documentId: string) {
  return invoke<void>('discard_recovery', { documentId });
}

export function saveDocumentAs(documentId: string, pathGrant: string, source: string, profile = 'github', compatibilityTarget: CompatibilityTarget = 'githubReadme') {
  return invoke<ArrayBuffer | OpenedDocument>('save_document_as', { documentId, pathGrant, source, profile, compatibilityTarget }).then(openedFrom);
}

export function closeDocument(documentId: string) {
  return invoke<void>('close_document', { documentId });
}

export function inspectDocument(documentId: string) {
  return invoke<ConflictResult>('inspect_document', { documentId });
}

export function adoptDiskRevision(documentId: string) {
  return invoke<SaveResult>('adopt_disk_revision', { documentId });
}

/**
 * Upload a pasted image. The bytes travel as the raw IPC request body (not a
 * JSON number array); the small text arguments are percent-encoded headers.
 */
export function saveClipboardImage(documentId: string, bytes: number[] | Uint8Array, extension: string, assetFolder: string) {
  const body = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return invoke<StagedAssetResult>('save_clipboard_image', body, {
    headers: {
      documentId: encodeURIComponent(documentId),
      extension: encodeURIComponent(extension),
      assetFolder: encodeURIComponent(assetFolder),
    },
  });
}

export function copyDroppedImage(documentId: string, grantToken: string, assetFolder: string) {
  return invoke<StagedAssetResult>('copy_dropped_image', { documentId, grantToken, assetFolder: assetFolder });
}

export function copySelectedImage(documentId: string, grantToken: string, assetFolder: string) {
  return invoke<StagedAssetResult>('copy_selected_image', { documentId, grantToken, assetFolder: assetFolder });
}

export function commitStagedAsset(documentId: string, cleanupToken: string) {
  return invoke<void>('commit_staged_asset', { documentId, cleanupToken });
}

export function discardStagedAsset(documentId: string, cleanupToken: string) {
  return invoke<void>('discard_staged_asset', { documentId, cleanupToken });
}

export function inspectDroppedImage(documentId: string, grantToken: string, assetFolder: string) {
  return invoke<DroppedImageInfo>('inspect_dropped_image', { documentId, grantToken, assetFolder });
}

export function linkDroppedImage(documentId: string, grantToken: string, assetFolder: string) {
  return invoke<string>('link_dropped_image', { documentId, grantToken, assetFolder });
}

export function discardDroppedImage(grantToken: string) {
  return invoke<void>('discard_dropped_image', { grantToken });
}

export function consolidateReferencedImages(
  documentId: string,
  source: string,
  profile = 'github',
  assetFolder = 'assets',
) {
  return invoke<ConsolidateAssetsResult>('consolidate_referenced_images', {
    documentId,
    source,
    profile,
    assetFolder,
  });
}

export function startupPaths() {
  return invoke<PathGrant[]>('startup_paths');
}

export function acceptanceContext() {
  return invoke<{ enabled: boolean; outputPath?: string; latencyBudgetMs?: number }>('acceptance_context');
}

export function writeAcceptanceResult(outputPath: string, payload: string) {
  return invoke<void>('write_acceptance_result', { outputPath, payload });
}

export function requestDefaultMarkdownApp(confirmed: boolean) {
  return invoke<{ message: string; platform: string; appliedLocally: boolean }>(
    'request_default_markdown_app',
    { confirmed },
  );
}

export function discoverOllama(
  endpoint: string,
  allowPrivateNetwork: boolean,
  expectedResolvedAddress?: string,
) {
  return invoke<OllamaDiscovery>('assistant_ollama_discover', {
    request: { endpoint, allowPrivateNetwork, expectedResolvedAddress },
  });
}

export function testOllamaModel(
  endpoint: string,
  model: string,
  allowPrivateNetwork: boolean,
  expectedResolvedAddress?: string,
) {
  return invoke<OllamaModelTest>('assistant_ollama_test_model', {
    request: { endpoint, model, allowPrivateNetwork, expectedResolvedAddress },
  });
}

export function requestOllamaFeedback(
  endpoint: string,
  model: string,
  prompt: string,
  context: string,
  allowPrivateNetwork: boolean,
  expectedResolvedAddress?: string,
  options: OllamaGenerationOptions = {},
  think?: boolean,
) {
  return invoke<OllamaFeedback>('assistant_ollama_feedback', {
    request: {
      endpoint,
      model,
      prompt,
      context,
      allowPrivateNetwork,
      expectedResolvedAddress,
      options,
      think,
    },
  });
}

/** Read an imported file as raw bytes (binary IPC response, not a JSON array). */
export async function readImportGrant(token: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer | number[]>('read_import_grant', { token });
  return buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : Uint8Array.from(buffer);
}

/** Read one validated application setting from the native settings store. */
export function getAppSetting<T = unknown>(key: string) {
  return invoke<T | null>('get_app_setting', { key });
}

/** Write one application setting; native code validates the key, schema, and size. */
export function setAppSetting(key: string, value: unknown) {
  return invoke<void>('set_app_setting', { key, value });
}

/** Recent documents are owned by native code; this returns display paths. */
/** What the home screen shows of a recent document. `modified` is in seconds; 0 when unknown. */
export interface DocumentPreview { path: string; title: string; excerpt: string; modified: number; missing: boolean }

export function getRecentPreviews() {
  return invoke<DocumentPreview[]>('get_recent_previews');
}

export function getRecentDocuments() {
  return invoke<string[]>('get_recent_documents');
}

/** Reorder or remove recent documents. Native code ignores paths it did not record. */
export function setRecentDocuments(paths: readonly string[]) {
  return invoke<string[]>('set_recent_documents', { paths: [...paths] });
}

export function onAppEvent<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => undefined);
  return listen<T>(name, (event) => handler(event.payload));
}

let lastWindowTitle: string | undefined;

/**
 * Show `title` in the native window title bar and taskbar (desktop only; the capability is
 * `core:window:allow-set-title` in capabilities/default.json). Unchanged titles are skipped, the
 * page title follows for browsers and previews, and a failure never disturbs the document.
 */
export async function setWindowTitle(title: string): Promise<void> {
  if (title === lastWindowTitle) return;
  lastWindowTitle = title;
  document.title = title;
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTitle(title);
  } catch {
    // The title is a courtesy; a window API that is unavailable (mobile) must not surface as an error.
  }
}

/** The phone's own documents; null on a computer. */
export function openLibrary(asked: boolean) {
  return invoke<WorkspaceInfo | null>('open_library', { asked });
}

/** Reserve a new file in the phone's documents for an export command to write. */
export function libraryTarget(fileName: string) {
  return invoke<{ token: string; relativePath: string }>('library_target', { fileName });
}

/** Reserve a file for an export command to write, then hand it to the share sheet. */
export function beginShare(fileName: string) {
  return invoke<PathGrant>('begin_share', { fileName });
}

export function shareExported() {
  return invoke<void>('share_exported');
}

/** The system print dialog, for webviews without `window.print` (phones). */
export function printPage(title: string) {
  return invoke<void>('print_page', { title });
}
